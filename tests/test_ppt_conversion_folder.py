"""PPT working copies, folder settings and protection for existing user files."""
import hashlib
import json
import subprocess
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import portable
from deck import blank, uid, Conflict
from document_history import action
from portable import import_ppt, PackageReader, source_fingerprint, _run_wps
from save_as import (configure_conversion_folder, conversion_folder, conversion_settings,
                     save_ppt_conversion, save_working_file)
from store import Store
from studio import import_path, convert_presentation


class ConversionFolderTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.store = Store(self.root/"state"/"studio.sqlite")
        self.default = self.root/"可页"/"转换文件"
        self.default.parent.mkdir()
        patched = patch("save_as.default_conversion_folder",return_value=self.default)
        patched.start()
        self.addCleanup(patched.stop)
        self.custom = self.root/"演示 文件"
        self.custom.mkdir()
        self.source = self.root/"季度汇报.PpTx"
        self.source.write_bytes(b"fixture")
        self.digest = hashlib.sha256(self.source.read_bytes()).hexdigest()
        self.fp = source_fingerprint(self.source.name,[self.digest])
        self.doc = blank("季度汇报")
        self.doc["pptImportVersion"] = 2
        self.key = self.store.create(self.doc,self.fp)

    def open_cached(self):
        return import_path(self.store, self.source, reopen=True, save_converted=True)

    def open(self):
        with patch("portable._export_ppt", side_effect=AssertionError("should use cache")):
            return self.open_cached()

    def edit(self, key, rev, text):
        return self.store.transact(key,dict(op="edit", actor="test", base=rev, request=uid(),
            edits=[dict(path=["slides","p1","notes"], value=text)]))["revision"]

    def parse(self, path):
        reader = PackageReader()
        reader.feed(path.read_text("utf8"))
        reader.close()
        return json.loads("".join(reader.text))["deck"]

    def test_drag_save_reopen_either_file_reuses_edited_deck(self):
        key = self.open()
        dest = self.default/"季度汇报.htmlppt"
        self.assertEqual(key,self.key)
        self.assertEqual(self.store.file_location(key)["path"], str(dest))
        self.assertEqual(self.parse(dest), self.doc)
        self.assertFalse(self.store.state(key,opened=True)["unsaved"])
        self.assertEqual(action(self.store,key,"list")["versions"],[])
        for n in range(5):
            rev = self.edit(key,n,"修改 %d" % n)
            self.assertEqual(save_working_file(self.store,key,rev)["file"],str(dest))
            self.assertEqual(self.open(),key)
            self.assertEqual(import_path(self.store,dest,reopen=True),key)
        self.assertEqual(self.parse(dest)["slides"]["p1"]["notes"],"修改 4")
        self.assertEqual(len(self.store.library()),1)
        self.assertEqual(list(self.default.iterdir()),[dest])
        self.assertEqual(self.source.read_bytes(),b"fixture")
        with self.store.db() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM opened_sources WHERE deck=?",(key,)).fetchone()[0],3)

    def test_preexisting_unsaved_edit_is_not_silently_committed(self):
        self.store.state(self.key,opened=True)
        self.edit(self.key,0,"未保存")
        self.open()
        dest=self.default/"季度汇报.htmlppt"
        self.assertEqual(self.parse(dest)["slides"]["p1"]["notes"],"")
        state=self.store.state(self.key,opened=True)
        self.assertEqual(state["deck"]["slides"]["p1"]["notes"],"未保存")
        self.assertTrue(state["unsaved"])
        save_working_file(self.store,self.key,1)
        self.assertEqual(self.parse(dest)["slides"]["p1"]["notes"],"未保存")

    def test_custom_persists_across_restart_reset_is_prospective(self):
        self.assertEqual(conversion_folder(self.store), self.default)
        configure_conversion_folder(self.store, self.custom)
        self.store = Store(self.store.path)
        self.assertEqual(conversion_settings(self.store),dict(path=str(self.custom),isDefault=False))
        self.open()
        original = self.custom/"季度汇报.htmlppt"
        first = original.read_bytes()
        self.assertTrue(configure_conversion_folder(self.store,None)["isDefault"])
        self.assertEqual(self.open(),self.key)
        self.assertFalse(list(self.default.iterdir()))
        self.assertEqual(original.read_bytes(),first)
        other = self.root/"文稿.ppt"
        other.write_bytes(b"old")
        fp = source_fingerprint(other.name,[hashlib.sha256(b"old").hexdigest()])
        k = self.store.create(blank("旧版"),fp)
        self.assertEqual(import_path(self.store,other,reopen=True,save_converted=True),k)
        self.assertTrue((self.default/"文稿.htmlppt").is_file())

    def test_collision_and_concurrent_open(self):
        configure_conversion_folder(self.store,self.custom)
        protected=self.custom/"季度汇报.htmlppt"
        protected.write_bytes(b"other")
        # The mock is module-wide. Restore it only once, after every worker has finished.
        renderer = portable._export_ppt
        with patch("portable._export_ppt", side_effect=AssertionError("should use cache")) as render:
            with ThreadPoolExecutor(4) as executor:
                self.assertEqual(list(executor.map(lambda _:self.open_cached(), range(5))), [self.key]*5)
            render.assert_not_called()
        self.assertIs(portable._export_ppt, renderer)
        target=self.custom/"季度汇报 (2).htmlppt"
        self.assertEqual(self.parse(target),self.doc)
        self.assertEqual(protected.read_bytes(),b"other")
        self.assertEqual(len(list(self.custom.iterdir())),2)
        self.assertEqual(self.store.source_deck(self.fp),self.key)

    def test_changed_and_equally_named_ppt_never_overwrites(self):
        self.open()
        target=self.default/"季度汇报.htmlppt"
        previous=target.read_bytes()
        self.source.write_bytes(b"new ppt")
        fp=source_fingerprint(self.source.name,[hashlib.sha256(b"new ppt").hexdigest()])
        other=self.store.create(blank("修订稿"),fp)
        self.assertEqual(self.open(),other)
        self.assertEqual(target.read_bytes(),previous)
        self.assertEqual(self.parse(self.default/"季度汇报 (2).htmlppt")["title"],"修订稿")
        self.assertEqual(self.source.read_bytes(),b"new ppt")

    def test_removed_custom_directory_and_invalid_preferences(self):
        configure_conversion_folder(self.store,self.custom)
        for wrong in ("relative",self.source,self.root/"missing"):
            with self.assertRaises(ValueError):
                configure_conversion_folder(self.store,wrong)
        self.assertEqual(conversion_folder(self.store),self.custom)
        self.custom.rmdir()
        with self.assertRaisesRegex(ValueError,"主页设置"):
            self.open()
        self.assertFalse(self.custom.exists())
        configure_conversion_folder(self.store,None)
        self.assertEqual(self.open(),self.key)

    def test_write_failure_rolls_back_binding_and_allows_retry(self):
        configure_conversion_folder(self.store,self.custom)
        with patch("save_as.tempfile.NamedTemporaryFile",side_effect=PermissionError("read only")):
            with self.assertRaisesRegex(ValueError,"无法保存转换文件"):
                save_ppt_conversion(self.store,self.key,self.source.name,self.fp)
        self.assertEqual(self.store.source_deck(self.fp),self.key)
        with self.store.db() as db:
            for table in ("ppt_origins","working_files","working_file_sync"):
                self.assertEqual(db.execute("SELECT count(*) FROM "+table).fetchone()[0],0)
        self.assertFalse(list(self.custom.iterdir()))
        self.assertEqual(self.open(),self.key)
        self.assertEqual(len(list(self.custom.iterdir())),1)

    def test_no_write_access_reports_before_starting_wps(self):
        fresh = self.root / "另一份文稿.pptx"
        fresh.write_bytes(b"new fixture")
        with patch("portable._export_ppt") as export, patch("save_as.tempfile.NamedTemporaryFile", side_effect=PermissionError):
            with self.assertRaisesRegex(ValueError, "主页设置"):
                import_path(self.store, fresh, reopen=True, save_converted=True)
            export.assert_not_called()
        self.assertEqual(len(self.store.library()),1)
        self.assertFalse(list(self.default.iterdir()))

    def test_configuration_is_local_to_each_library(self):
        configure_conversion_folder(self.store, self.custom)
        other = Store(self.root / "other" / "studio.sqlite")
        self.assertEqual(conversion_folder(self.store), self.custom)
        self.assertTrue(conversion_settings(other)["isDefault"])
        self.assertEqual(conversion_folder(other), self.default)

    def test_external_changes_and_unsaved_work_are_not_overwritten(self):
        self.open()
        self.edit(self.key,0,"我的修改")
        dest=self.default/"季度汇报.htmlppt"
        dest.write_bytes(b"external file")
        self.assertEqual(self.open(),self.key)
        with self.assertRaises(Conflict):
            save_working_file(self.store,self.key,1)
        self.assertEqual(dest.read_bytes(),b"external file")
        self.assertEqual(self.source.read_bytes(),b"fixture")

    def test_removal_cleans_up_ppt_alias_not_original(self):
        self.open()
        self.assertEqual(self.store.source_deck(self.fp),self.key)
        dest=self.default/"季度汇报.htmlppt"
        row=self.store.home_items()[0]
        self.assertEqual(row["source_path"],str(dest))
        with patch("recycle.recycle_file") as recycle:
            self.store.delete_files([dict(id=self.key,base=0,source_path=str(dest))])
        recycle.assert_called_once_with(dest)
        self.assertEqual(self.source.read_bytes(),b"fixture")
        self.assertIsNone(self.store.source_deck(self.fp))
        with self.store.db() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM ppt_origins").fetchone()[0],0)

    def test_programmatic_import_keeps_its_own_output_policy(self):
        self.assertEqual(import_ppt(self.store,self.source,reopen=True),self.key)
        self.assertFalse(self.default.exists())
        with self.assertRaises(ValueError):
            import_ppt(self.store,self.source,save_converted=True)
        def native_import(store,source,progress,ppt_mode,ppt_engine,local_video):
            self.assertFalse(local_video)
            self.assertEqual((ppt_mode,ppt_engine),("serial","native"))
            return store.create(blank("命令行"))
        with patch("studio.import_ppt",side_effect=native_import):
            dest=self.root/"显式导出.htmlppt"
            convert_presentation(self.source,dest)
            self.assertTrue(dest.is_file())
            self.assertFalse(self.default.exists())

    def test_wps_does_not_inherit_the_desktop_lifetime_pipe(self):
        with patch.object(subprocess, "CREATE_NO_WINDOW", 0, create=True), patch("portable.subprocess.Popen") as spawn:
            child = spawn.return_value.__enter__.return_value
            child.stdout = [b"KEYE page 1 1 0 1\n"]
            child.wait.return_value = 0
            records = []
            _run_wps(["wps"], {}, lambda n, label: records.append((n,label)))
        self.assertEqual(spawn.call_args.kwargs["stdin"], subprocess.DEVNULL)
        self.assertEqual(spawn.call_args.kwargs["stdout"], subprocess.PIPE)
        self.assertEqual(records, [(5,"第 1 / 1 页 · 读取页面")])

    def test_short_read_lock_recovers_but_external_changes_win(self):
        import os
        original_replace = os.replace
        self.open()
        revision = self.edit(self.key, 0, "临时读取")
        path = self.default/"季度汇报.htmlppt"
        locked = PermissionError("busy")
        locked.winerror = 5
        calls = []
        def transient(src, target):
            calls.append(target)
            if len(calls) == 1:
                raise locked
            original_replace(src, target)
        with patch("save_as.os.replace", side_effect=transient):
            save_working_file(self.store, self.key, revision)
        self.assertEqual(calls, [path, path])
        self.assertEqual(self.parse(path)["slides"]["p1"]["notes"],"临时读取")
        revision = self.edit(self.key, revision, "后续修改")
        with patch("save_as.os.replace", side_effect=locked) as rename, \
                patch("save_as.time.sleep", side_effect=lambda _: path.write_bytes(b"external changes")):
            with self.assertRaises(Conflict):
                save_working_file(self.store, self.key, revision)
            self.assertEqual(rename.call_count,1)
        self.assertEqual(path.read_bytes(), b"external changes")
        self.assertTrue(self.store.state(self.key)["unsaved"])

    def test_persistent_read_lock_preserves_edits_and_original(self):
        self.open()
        revision = self.edit(self.key, 0, "未保存")
        path = self.default/"季度汇报.htmlppt"
        old = path.read_bytes()
        locked = PermissionError("busy")
        locked.winerror = 32
        with patch("save_as.os.replace", side_effect=locked) as rename, patch("save_as.time.sleep"):
            with self.assertRaisesRegex(ValueError,"占用"):
                save_working_file(self.store, self.key, revision)
            self.assertEqual(rename.call_count,5)
        self.assertEqual(path.read_bytes(), old)
        self.assertFalse(list(self.default.glob(".keye-*")))
        self.assertTrue(self.store.state(self.key)["unsaved"])
        save_working_file(self.store, self.key, revision)
        self.assertEqual(self.parse(path)["slides"]["p1"]["notes"],"未保存")
