import hashlib
import json
import struct
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from deck import blank, uid
from portable import import_ppt, source_fingerprint
from store import Store
import document_history
import session_link


class PptCacheUpgrade(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        folder = Path(temp.name)
        self.db = Store(folder/"library.sqlite")
        self.db.home_preferences({"pptEngine":"wps"})
        self.source = folder/"slides.pptx"
        self.source.write_bytes(b"test-deck")
        self.fp = source_fingerprint(self.source.name, [hashlib.sha256(self.source.read_bytes()).hexdigest()])
        self.old = self.document(1920)
        self.key = self.db.create(self.old, self.fp)

    @staticmethod
    def header(width):
        return b"\x89PNG\r\n\x1a\n" + struct.pack(">I4sII",13,b"IHDR",width,width*9//16)

    def document(self,width):
        doc=blank("旧版")
        doc["importReport"]=[]
        doc["slides"]["p1"]["reference"]=self.db.asset("image/png",self.header(width))
        return doc

    def export(self, copy, folder, progress, ppt_mode):
        (folder/"ref.png").write_bytes(self.header(3840))
        page = dict(page=1, reference="ref.png", background="ref.png", transition=0, elements=[], sequence=[])
        (folder/"deck.json").write_text(json.dumps(dict(width=960,height=540,slides=[page])), "utf8")

    def reopen(self):
        return import_ppt(self.db,self.source,reopen=True)

    def edit(self):
        self.db.transact(self.key,dict(op="edit",base=0,request=uid(),
                        edits=[dict(path=["title"],value="保留我的修改")]))

    def test_once_only_and_undo(self):
        with self.db.db() as db:
            document_history.baseline(db,self.key,0)
        with patch("portable._export_ppt",side_effect=self.export) as render, patch("pptx_media.attach",return_value=[]):
            self.assertEqual(self.reopen(),self.key)
            self.assertEqual(self.reopen(),self.key)
        self.assertEqual(render.call_count,1)
        self.assertEqual(len(self.db.library()),1)
        state=self.db.state(self.key)
        self.assertEqual(state["deck"]["pptImportVersion"],2)
        with self.db.db() as db:
            self.assertFalse(document_history.status(db,self.key,state["revision"]))
        result=document_history.action(self.db,self.key,"leave",base=1,savedRevision=1)
        self.assertEqual(result["versions"],[])
        self.db.transact(self.key,dict(op="undo",base=1,request=uid()))
        self.assertEqual(self.db.state(self.key)["deck"],self.old)
        self.assertFalse(self.db.needs_ppt_refresh(self.key,self.fp))

    def test_editor_and_pending_pairing_protected(self):
        client=uid()
        room=session_link.editor_room(self.db,self.key,client)["room"]
        self.assertFalse(self.db.needs_ppt_refresh(self.key,self.fp))
        session_link.room_lease(self.db,self.key,room,client,release=True)
        self.assertTrue(self.db.needs_ppt_refresh(self.key,self.fp))
        invitation=session_link.issue(self.db,self.key,room)
        self.assertFalse(self.db.needs_ppt_refresh(self.key,self.fp))
        session_link.pair(self.db,invitation["code"],"Codex")
        self.assertFalse(self.db.needs_ppt_refresh(self.key,self.fp))

    def test_saved_and_edited_protected(self):
        with self.db.db() as db:
            document_history.saved(db,self.key,0)
        with patch("portable._export_ppt",side_effect=AssertionError("should reuse")):
            self.assertEqual(self.reopen(),self.key)
            self.edit()
            self.assertEqual(self.reopen(),self.key)
        self.assertEqual(self.db.state(self.key)["deck"]["title"],"保留我的修改")

    def test_edit_during_conversion_wins(self):
        def concurrent(*args):
            self.edit()
            self.export(*args)
        with patch("portable._export_ppt",side_effect=concurrent), patch("pptx_media.attach",return_value=[]):
            self.assertEqual(self.reopen(),self.key)
        self.assertEqual(self.db.state(self.key)["deck"]["title"],"保留我的修改")
        self.assertEqual(len(self.db.library()),1)

    def test_failed_upgrade_preserves_cache_and_fresh_export_errors(self):
        with patch("portable._export_ppt",side_effect=ValueError("WPS 不可用")):
            self.assertEqual(self.reopen(),self.key)
            self.assertEqual(self.db.state(self.key)["deck"],self.old)
            self.assertEqual(self.db.file_changes()[0]["action"],"PPT 更新未完成")
            with self.assertRaisesRegex(ValueError,"WPS 不可用"):
                import_ppt(self.db,self.source)

    def test_current_or_high_resolution_imports_are_reused(self):
        for n,(version,width) in enumerate([(2,1920),(None,3840)]):
            doc=self.document(width)
            if version:doc["pptImportVersion"]=version
            fp="source"+str(n)
            key=self.db.create(doc,fp)
            self.assertFalse(self.db.needs_ppt_refresh(key,fp))

    def test_second_refresh_never_overwrites_the_first(self):
        doc=self.document(3840)
        self.db.refresh_ppt_import(self.key,self.fp,doc)
        doc["title"]="迟到的另一份结果"
        self.db.refresh_ppt_import(self.key,self.fp,doc)
        self.assertEqual(self.db.state(self.key)["revision"],1)
        self.assertNotEqual(self.db.state(self.key)["deck"]["title"],doc["title"])
