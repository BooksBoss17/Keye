"""Real library transactions, lossless HTML, independent packages and old rows."""
import base64
import json
from pathlib import Path
import random
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import deck
import document_history as history
import revision_content as content
from portable import offline, read_html
from store import Store, dump


def source(seed=42):
    binary=random.Random(seed).randbytes(100003)
    audio=base64.b64encode(binary).decode("ascii")
    return '<title>示范😀</title><audio src="data:audio/ogg;base64,'+audio+'"></audio><script>/* 甲 */</script>'


def doc(html):
    value=deck.blank("交互课件")
    deck.add_element(value["slides"]["p1"],deck.element("component",html=html),"film")
    return value


class ContentTests(unittest.TestCase):
    def setUp(self):
        root=tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.root=Path(root.name)
        self.store=Store(self.root/"source.sqlite")
        self.html=source()

    def get(self,key,version=None):
        with self.store.db() as db:
            doc=self.store.version(db,key,version) if version is not None else self.store.state(key)["deck"]
        return doc["slides"]["p1"]["elements"]["film"]["html"]

    def edit(self,key,rev,edits,request=None):
        return self.store.transact(key,dict(op="edit",base=rev,edits=edits,request=request or deck.uid()))

    def test_limit_is_by_character_and_rejects_invalid_source(self):
        with self.assertRaisesRegex(ValueError,"需要 HTML 源码"):
            deck.validate(doc({"keye.local.component.v1":"fake"}))
        deck.validate(doc("文"*deck.MAX_HTML_CHARS))
        with self.assertRaisesRegex(ValueError,r"16,000,001.*16,000,000"):
            deck.validate(doc("x"*(deck.MAX_HTML_CHARS+1)))

    def test_small_sources_do_not_require_new_tables(self):
        html="<b>课件</b>"
        key=self.store.create(doc(html))
        self.assertEqual(self.get(key),html)
        with self.store.db() as db:
            self.assertIsNone(db.execute("SELECT 1 FROM sqlite_master WHERE name='component_parts'").fetchone())

    def test_inline_media_survives_changes_and_restore_without_growth(self):
        original=doc(self.html)
        key=self.store.create(original)
        self.store.state(key,opened=True)
        for i in range(10):
            self.edit(key,i,[dict(path=["title"],value="标题"+str(i))])
        self.assertEqual(original,doc(self.html))
        changed=self.html.replace("甲","乙")
        req=deck.uid()
        edits=[dict(path=["slides","p1","elements","film","html"],value=changed)]
        first=self.edit(key,10,edits,req)
        self.assertEqual(first,self.edit(key,10,edits,req))
        with self.assertRaisesRegex(ValueError,"请求 ID"):
            self.edit(key,10,[dict(edits[0],value=self.html)],req)
        with self.store.db() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM component_parts WHERE codec='base64'").fetchone()[0],1)
            self.assertLess(db.execute("SELECT sum(length(body)) FROM versions").fetchone()[0],20000)
            self.assertLess(db.execute("SELECT length(payload) FROM requests WHERE id=?",(req,)).fetchone()[0],800)
            history.saved(db,key,11)
        self.assertEqual(self.get(key),changed)
        self.assertEqual(self.get(key,10),self.html)
        self.assertEqual(self.store.edit_history(key)["position"],11)
        history.action(self.store,key,"restore",base=11,savedRevision=11,target=0)
        self.assertEqual(self.get(key),self.html)
        self.assertEqual(self.get(key,11),changed)

    def test_undo_redo_duplicate_cover_and_collect_only_when_unreferenced(self):
        key=self.store.create(doc(self.html))
        new=source(20)
        self.edit(key,0,[dict(path=["slides","p1","elements","film","html"],value=new)])
        self.store.transact(key,dict(op="undo",request=deck.uid(),base=1))
        self.assertEqual(self.get(key),self.html)
        self.store.transact(key,dict(op="redo",request=deck.uid(),base=2))
        self.assertEqual(self.get(key),new)
        clone=self.store.duplicate(key,deck.uid())["id"]
        self.assertNotIn("html",self.store.cover(clone)["page"]["elements"]["film"])
        self.store.delete(key,3)
        self.assertEqual(self.get(clone),new)
        with self.store.db() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM component_parts WHERE codec='base64'").fetchone()[0],1)
        self.store.delete(clone,0)
        with self.store.db() as db:
            for table in ("component_parts","component_links"):
                self.assertEqual(db.execute("SELECT count(*) FROM "+table).fetchone()[0],0)

    def test_export_and_import_are_independent_of_source_db(self):
        key=self.store.create(doc(self.html))
        page=offline(self.store,key)
        if isinstance(page,bytes):page=page.decode("utf8")
        self.assertNotIn("keye.local.component.v1",page)
        self.store.delete(key,0)
        target=Store(self.root/"second.sqlite")
        new=read_html(target,page,"课件.htmlppt")
        self.assertEqual(target.state(new)["deck"]["slides"]["p1"]["elements"]["film"]["html"],self.html)

    def test_legacy_inline_rows_stay_intact_and_compare_equal_after_undo(self):
        self.html+="<!--key name: keye.local.component.v1-->"
        original=doc(self.html)
        key=self.store.create(deck.blank("旧课件"))
        with self.store.db() as db:
            db.execute("UPDATE versions SET body=? WHERE deck=?",(dump(original),key))
        self.store.state(key,opened=True)
        self.edit(key,0,[dict(path=["title"],value="新标题")])
        self.store.transact(key,dict(op="undo",request=deck.uid(),base=1))
        with self.store.db() as db:
            self.assertTrue(history.same(db,key,0,2))
            self.assertEqual(db.execute("SELECT body FROM versions WHERE revision=0 AND deck=?",(key,)).fetchone()[0],dump(original))
        self.assertEqual(self.get(key),self.html)
        self.assertFalse(self.store.state(key)["unsaved"])

    def test_legacy_request_replay(self):
        key=self.store.create(doc(self.html))
        cmd=dict(op="edit",request=deck.uid(),base=0,edits=[dict(path=["slides","p1","elements","film","html"],value=source(5))])
        reply=self.store.transact(key,cmd)
        with self.store.db() as db:
            db.execute("UPDATE requests SET payload=? WHERE deck=? AND id=?",
                       (json.dumps(cmd,sort_keys=True,ensure_ascii=False),key,cmd["request"]))
        self.assertEqual(reply,self.store.transact(key,cmd))

    def test_transaction_aborts_on_failures_no_partial_data(self):
        key=self.store.create(doc(self.html))
        with self.store.db() as db:
            before=list(map(tuple,db.execute("SELECT part FROM component_links ORDER BY part")))
            db.execute("""CREATE TRIGGER fail_test BEFORE INSERT ON versions BEGIN
                       SELECT RAISE(ABORT,'controlled rollback'); END""")
        with self.assertRaisesRegex(Exception,"controlled rollback"):
            self.edit(key,0,[dict(path=["slides","p1","elements","film","html"],value=source(86))])
        with self.store.db() as db:
            self.assertEqual(before,list(map(tuple,db.execute("SELECT part FROM component_links ORDER BY part"))))
            self.assertEqual(len(before),db.execute("SELECT count(*) FROM component_parts").fetchone()[0])
        self.assertEqual(self.get(key),self.html)

    def test_broken_media_never_publishes_a_damaged_restore(self):
        key=self.store.create(doc(self.html))
        self.store.state(key,opened=True)
        other=source(56)
        self.edit(key,0,[dict(path=["slides","p1","elements","film","html"],value=other)])
        with self.store.db() as db:
            history.saved(db,key,1)
            ref=json.loads(db.execute("SELECT body FROM versions WHERE revision=0").fetchone()[0])
            part=ref["slides"]["p1"]["elements"]["film"]["html"]["parts"][1]
            db.execute("UPDATE component_parts SET content=zeroblob(length(content)) WHERE id=?",(part,))
        with self.assertRaisesRegex(ValueError,"损坏"):
            history.action(self.store,key,"restore",base=1,savedRevision=1,target=0)
        self.assertEqual(self.get(key),other)
        self.assertEqual(self.store.state(key)["revision"],1)

    def test_new_owner_with_verified_original_repairs_damaged_shared_part(self):
        first=self.store.create(doc(self.html))
        with self.store.db() as db:
            db.execute("UPDATE component_parts SET content=zeroblob(length(content)) WHERE codec='base64'")
        with self.assertRaisesRegex(ValueError,"损坏"):
            self.get(first)
        second=self.store.create(doc(self.html))
        self.assertEqual(self.get(second),self.html)
        self.assertEqual(self.get(first),self.html)

    def test_mixed_base64_whitespace_multibyte_and_unicode(self):
        raw=self.html+self.html.replace("data:audio/ogg","DATA:VIDEO/WEBM")
        raw+="<script>/*"+("ü"*43000)+"*/</script>"
        key=self.store.create(doc(raw))
        self.assertEqual(self.get(key),raw)
        with self.store.db() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM component_parts WHERE codec='base64'").fetchone()[0],1)
        # Unpadded or wrapped data URIs must also round trip byte for byte.
        for i,html in enumerate([raw.replace("==",""),raw.replace(";base64,",";base64,\n")]):
            self.edit(key,i,[dict(path=["slides","p1","elements","film","html"],value=html)])
            self.assertEqual(self.get(key),html)

    def test_cross_document_reference_not_accepted(self):
        key=self.store.create(doc(self.html))
        other=self.store.create(doc(source(99)))
        with self.store.db() as db:
            row=db.execute("SELECT body FROM versions WHERE deck=?",(key,)).fetchone()
            bad=json.loads(row[0])
            with self.assertRaises(ValueError):
                self.store.create(bad)
            with self.assertRaisesRegex(ValueError,"损坏"):
                content.hydrate(db,other,bad)

    def test_invalid_compressed_data_rejected(self):
        key=self.store.create(doc("<p>"+("甲"*80000)+"</p>"))
        with self.store.db() as db:
            db.execute("UPDATE component_parts SET content=? WHERE codec='deflate'",(b"x",))
        with self.assertRaisesRegex(ValueError,"损坏"):
            self.get(key)
