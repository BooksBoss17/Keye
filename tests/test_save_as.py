import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0,str((Path(__file__).resolve().parents[1])))
from deck import blank, Conflict
from portable import PackageReader
from save_as import save_working_file
from store import Store
from studio import import_path


class SaveAsTests(unittest.TestCase):
    def test_copy_reopens_and_only_copy_receives_saves(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder)/"不同名称.htmlppt"
            store = Store(path.parent/"studio.sqlite")
            source = store.create(blank("原稿"))
            copy = save_working_file(store,source,0,path)["id"]
            self.assertNotEqual(source,copy)
            self.assertEqual(import_path(store,path,reopen=True),copy)
            self.assertEqual(store.state(copy)["deck"]["title"],path.stem)
            store.transact(copy,{"op":"edit","actor":"测试","request":"1","base":0,
                "edits":[{"path":["slides","p1","notes"],"value":"仅副本"}]})
            save_working_file(store,copy,1)
            self.assertEqual(import_path(store,path,reopen=True),copy)
            self.assertEqual(store.state(source)["deck"]["slides"]["p1"]["notes"],"")
            parser=PackageReader()
            parser.feed(path.read_text(encoding="utf8"))
            self.assertEqual(json.loads("".join(parser.text))["deck"],store.state(copy)["deck"])
            with self.assertRaises(ValueError): save_working_file(store,copy,1,path)
            path.write_text("外部修改",encoding="utf8")
            with self.assertRaises(Conflict): save_working_file(store,copy,1)
            self.assertEqual(path.read_text(encoding="utf8"),"外部修改")

    def test_write_failure_rolls_back_copy(self):
        with tempfile.TemporaryDirectory() as folder:
            path=Path(folder)/"existing.htmlppt"
            path.write_bytes(b"existing")
            store=Store(path.parent/"studio.sqlite")
            source=store.create(blank("原稿"))
            with patch("save_as.os.replace",side_effect=PermissionError("locked")), self.assertRaises(PermissionError):
                save_working_file(store,source,0,path)
            self.assertEqual(path.read_bytes(),b"existing")
            self.assertEqual([entry["id"] for entry in store.library()],[source])
