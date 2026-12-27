import concurrent.futures
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from deck import Conflict, blank, uid
from htmlppt import read_htmlppt
from portable import offline_pack, read_html
from save_as import refresh_working_file, save_working_file
from store import Store
from studio import import_path


class WorkingFileTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.store = Store(self.root / "library/studio.sqlite")
        self.path = self.root / "教学课件.htmlppt"
        self.deck = blank("教学课件")
        self.write_source("原文")

    def write_source(self, notes):
        self.deck["slides"]["p1"]["notes"] = notes
        html = offline_pack({"deck": self.deck, "assets": {}})
        self.path.write_bytes(html.encode("utf8"))

    def open(self):
        return import_path(self.store, self.path, reopen=True)

    def edit(self, key, revision, text):
        return self.store.transact(key, {"op": "edit", "base": revision, "actor": "测试", "request": uid(),
            "edits": [{"path": ["slides","p1","notes"], "value": text}]})["revision"]

    def test_fifty_saves_and_fifty_external_changes_reuse_one_file_and_deck(self):
        key = self.open()
        for n in range(50):
            rev = self.edit(key, 2*n, "编辑器 "+str(n))
            save_working_file(self.store,key,rev)
            self.assertEqual(self.open(),key)
            with self.path.open("rb") as f:
                self.assertEqual(read_htmlppt(f)["deck"]["slides"]["p1"]["notes"], "编辑器 "+str(n))
            self.write_source("外部 "+str(n))
            self.assertEqual(self.open(),key)
            state = self.store.state(key, opened=True)
            self.assertEqual(state["deck"]["slides"]["p1"]["notes"],"外部 "+str(n))
        self.assertEqual(state["revision"],100)
        self.assertEqual([x["id"] for x in self.store.home_items()],[key])
        self.assertEqual(list(self.root.glob("*.htmlppt")),[self.path])
        with self.store.db() as db:
            self.assertEqual(self.store.version(db,key,99)["slides"]["p1"]["notes"],"编辑器 49")

    def test_external_changes_and_local_edits_protected(self):
        key = self.open()
        self.edit(key,0,"库内修改")
        self.assertEqual(self.open(),key)
        self.write_source("外部修改")
        with self.assertRaises(Conflict): self.open()
        self.assertTrue(refresh_working_file(self.store,key))
        with self.assertRaises(Conflict): save_working_file(self.store,key,1)
        self.assertEqual(self.store.state(key)["deck"]["slides"]["p1"]["notes"],"库内修改")
        copy = save_working_file(self.store,key,1,self.root/"独立副本.htmlppt")["id"]
        self.assertNotEqual(key,copy)
        self.assertEqual(len(self.store.library()),2)

    def test_legacy_import_and_concurrent_opens(self):
        key = read_html(self.store,self.path.read_text("utf8"),self.path.name,reopen=True)
        self.store.remember_source(key,self.path)
        self.write_source("更新")
        with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool:
            self.assertEqual(set(pool.map(lambda _: self.open(),range(10))),{key})
        self.assertEqual(self.store.state(key)["revision"],1)
        second = self.root/"另一个目录"/self.path.name
        second.parent.mkdir()
        second.write_bytes(self.path.read_bytes())
        different = import_path(self.store,second,reopen=True)
        self.assertNotEqual(key,different)
        self.edit(key,1,"只保存第一份")
        save_working_file(self.store,key,2)
        self.assertNotEqual(self.path.read_bytes(),second.read_bytes())
        self.assertEqual(import_path(self.store,second,reopen=True),different)
        self.assertNotEqual(import_path(self.store,self.path),key)

    def test_legacy_path_alias_matches_without_rebinding_to_another_file(self):
        folder = self.root / "另一个目录"
        folder.mkdir()
        alias = folder / ".." / self.path.name
        original = read_html(self.store,self.path.read_text("utf8"),self.path.name,reopen=True)
        self.store.remember_source(original,alias)
        self.write_source("来自原文件的新版本")
        self.assertEqual(self.open(),original)
        self.store.remember_source(original,alias)
        other = folder / self.path.name
        other.write_bytes(self.path.read_bytes())
        self.store.remember_source(original,other)
        self.assertEqual(self.store.file_location(original)["path"],str(alias))
        self.assertNotEqual(import_path(self.store,other,reopen=True),original)

    def test_recent_card_follows_disk_and_plain_webpage_is_preserved(self):
        key = self.open()
        self.write_source("新版本")
        self.assertIsNone(refresh_working_file(self.store,key))
        self.assertEqual(self.store.state(key)["deck"]["slides"]["p1"]["notes"],"新版本")
        page = self.root/"网页.html"
        html = "<h1>外部网页</h1>"
        page.write_text(html,"utf8")
        imported = import_path(self.store,page,reopen=True)
        self.assertIsNone(save_working_file(self.store,imported,0)["file"])
        self.assertEqual(html,page.read_text("utf8"))
