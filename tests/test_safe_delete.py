"""Deletion uses server-side output provenance, never filename or client claims alone."""
import hashlib
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import call, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from deck import blank, uid, Conflict
from portable import offline, source_fingerprint
from recycle import recycle_file, verify_source
from save_as import save_working_file, save_ppt_conversion, configure_conversion_folder
from store import Store
from studio import import_path, convert_presentation


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


class SafeDeleteTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.store = Store(self.root/"db.sqlite")
        configure_conversion_folder(self.store,self.root)
        self.library = self.store.create(blank("库内测试"))

    def original(self, name):
        path = self.root / name
        path.write_bytes(b"original bytes")
        fingerprint = source_fingerprint(name, [digest(path)])
        key = self.store.create(blank(path.stem), fingerprint)
        self.store.remember_source(key, path)
        return key, path, fingerprint

    def generated(self, name):
        path = self.root / name
        return save_working_file(self.store, self.library, 0, path)["id"], path

    def info(self, key):
        row = next(x for x in self.store.home_items() if x["id"] == key)
        return dict(id=key,base=row["revision"],source_path=row["source_path"],
                    recycle_digest=row["recycle_digest"])

    def edit_and_save(self,key):
        result = self.store.transact(key, dict(op="edit",base=0,request=uid(),actor="回归",
            edits=[dict(path=["title"],value="已编辑")]))
        save_working_file(self.store,key,result["revision"])

    def test_legacy_ppt_is_removed_only_from_library_even_with_matching_hash(self):
        items = []
        for name in ("旧文稿.PPT","原文件.PpTx"):
            key, path, fp = self.original(name)
            verify_source(path,{fp})  # Locating an original is still allowed.
            item = self.info(key)
            self.assertIsNone(item["recycle_digest"])
            items.append(item)
        with patch("recycle.recycle_file") as recycle, patch.object(Path,"lstat",side_effect=AssertionError):
            self.assertEqual(self.store.manage_items("delete",items),dict(removed=2,recycled=0))
            recycle.assert_not_called()
        for item in items:
            self.assertEqual(Path(item["source_path"]).read_bytes(),b"original bytes")
        self.assertEqual([r["id"] for r in self.store.library()],[self.library])

    def test_whitelist_even_if_wrongly_marked_and_direct_shell_call(self):
        key, path, _ = self.original("不可回收.pptx")
        with self.store.db() as db:
            db.execute("INSERT INTO working_files VALUES(?,?,?)",(key,str(path),digest(path)))
            db.execute("INSERT INTO generated_outputs VALUES(?,?)",(str(path),digest(path)))
        item = self.info(key)
        self.assertIsNone(item["recycle_digest"])
        with patch("recycle.recycle_file") as recycle:
            self.store.delete_files([item])
            recycle.assert_not_called()
        with self.assertRaisesRegex(ValueError,"HTMLPPT"):
            recycle_file(path)
        self.assertEqual(path.read_bytes(),b"original bytes")

    def test_mixed_batch_removes_only_generated_outputs(self):
        ppt, original, _ = self.original("同名.ppt")
        key_a,a = self.generated("同名.HTMLPPT")
        key_b,b = self.generated("另存为.HtMl")
        external = self.root / "外来的副本.htmlppt"
        external.write_bytes(a.read_bytes())
        imported = import_path(self.store,external,reopen=True)
        web = self.root / "现有网页.html"
        web.write_text("<html><title>网页</title></html>",encoding="utf8")
        webpage = import_path(self.store,web,reopen=True)
        before = {p:digest(p) for p in (web,original,external)}
        self.edit_and_save(key_b)
        entries = [self.info(k) for k in (ppt,key_a,key_b,imported,webpage,self.library)]
        self.assertEqual([bool(i["recycle_digest"]) for i in entries],[False,True,True,False,False,False])
        with patch("recycle.recycle_file") as recycle:
            self.assertEqual(self.store.manage_items("delete",entries),dict(removed=6,recycled=2))
            self.assertEqual(recycle.call_args_list,[call(a),call(b)])
        self.assertEqual(self.store.library(),[])
        self.assertEqual(before, {p:digest(p) for p in before})
        with self.store.db() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM generated_outputs").fetchone()[0],0)

    def test_saving_imported_file_in_place_does_not_authorize_removal(self):
        original = self.root/"用户自己的.html"
        original.write_bytes(offline(self.store,self.library).encode())
        key = import_path(self.store, original, reopen=True)
        self.edit_and_save(key)
        self.assertIsNone(self.info(key)["recycle_digest"])
        with patch("recycle.recycle_file") as recycle:
            self.store.delete_files([self.info(key)])
            recycle.assert_not_called()
        self.assertTrue(original.exists())

    def test_modified_output_and_stale_confirmation_abort_entire_batch(self):
        source,_,_ = self.original("a.PPT")
        key,output = self.generated("a.htmlppt")
        pending = [self.info(source),self.info(key)]
        self.edit_and_save(key)
        pending[1]["base"] = self.info(key)["base"]
        with patch("recycle.recycle_file") as recycle:
            with self.assertRaises(Conflict):
                self.store.delete_files(pending)
            with self.assertRaises(Conflict):
                self.store.delete_files([dict(self.info(source),source_path=str(output))])
            with self.assertRaises(Conflict):
                self.store.delete_files([dict(self.info(source),recycle_digest=digest(output))])
            output.write_bytes(b"changed by another application")
            with self.assertRaisesRegex(ValueError,"生成文件已变化"):
                self.store.delete_files([self.info(source),self.info(key)])
            recycle.assert_not_called()
        self.assertEqual(len(self.store.library()),3)

    def test_new_external_document_at_old_path_is_protected_after_reopen(self):
        key,path = self.generated("旧位置.htmlppt")
        path.write_bytes(offline(self.store,self.library).encode("utf8"))
        self.assertEqual(import_path(self.store,path,reopen=True),key)
        self.assertIsNone(self.info(key)["recycle_digest"])
        with patch("recycle.recycle_file") as recycle:
            self.store.delete_files([self.info(key)])
            recycle.assert_not_called()

    def test_upgrade_recognises_existing_conversions_without_claiming_imports(self):
        key,src,fp = self.original("升级.PPTX")
        dest = Path(save_ppt_conversion(self.store,key,src.name,fp))
        saved,html = self.generated("旧版另存为.html")
        external = self.root/"外部.htmlppt"
        external.write_bytes(dest.read_bytes())
        imported = import_path(self.store,external,reopen=True)
        with self.store.db() as db:
            db.execute("DROP TABLE generated_outputs")
        self.store = Store(self.store.path)
        with patch("recycle.recycle_file") as recycle:
            self.store.delete_files([self.info(k) for k in [key,saved,imported]])
            self.assertEqual(recycle.call_args_list,[call(dest),call(html)])
        self.assertEqual(src.read_bytes(),b"original bytes")
        self.assertTrue(external.exists())

    def test_convert_only_then_open(self):
        source=self.root/"仅转换.pptx"
        source.write_bytes(b"file")
        target=source.with_suffix(".htmlppt")
        with patch("studio.import_ppt",side_effect=lambda db,*args,**kw:db.create(blank("测试"))):
            convert_presentation(source,target,output_store=self.store)
        key=import_path(self.store,target,reopen=True)
        with patch("recycle.recycle_file") as recycle:
            self.store.delete_files([self.info(key)])
            recycle.assert_called_once_with(target)
        self.assertTrue(source.exists())

    def test_upgrade_does_not_adopt_replaced_and_reopened_legacy_output(self):
        key,src,fp = self.original("旧版替换.ppt")
        old = Path(save_ppt_conversion(self.store,key,src.name,fp))
        old.write_bytes(offline(self.store,self.library).encode("utf8"))
        self.assertEqual(import_path(self.store,old,reopen=True),key)
        with self.store.db() as db:
            db.execute("DROP TABLE generated_outputs")
        self.store = Store(self.store.path)
        self.assertIsNone(self.info(key)["recycle_digest"])
        with patch("recycle.recycle_file") as recycle:
            self.store.delete_files([self.info(key)])
            recycle.assert_not_called()
        self.assertTrue(old.exists() and src.exists())

    def test_missing_output_and_independent_export(self):
        key,file = self.generated("已移走.htmlppt")
        exported = self.root/"另一份导出.html"
        file.rename(exported)
        self.store.remember_disk_file(key,exported,"导出文件")
        with patch("recycle.recycle_file") as recycle:
            self.assertEqual(self.store.delete_files([self.info(key)]),dict(removed=1,recycled=0))
            recycle.assert_not_called()
        self.assertTrue(exported.exists())
