import hashlib
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from deck import Conflict, blank, element, uid, validate
from store import Store
from studio import import_path, save_presentation_ink
from portable import offline


class PresentationBoards(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.store = Store(self.root / "library.sqlite")
        self.key = self.store.create(blank("讲解"))
        self.server = SimpleNamespace(store=self.store, presentation_file=None)
        self.stroke = element("ink", name="笔迹", text="", x=10, y=15, w=80, h=52, size=4,
                              ink=dict(view=[10,15,80,52],points=[dict(x=12,y=17),dict(x=88,y=65)],masks=[]))
        self.boards = [dict(order=["ink1"],elements={"ink1":self.stroke}),dict(order=[],elements={})]

    def command(self, revision=0):
        return dict(base=revision,request=uid(),edits=[dict(path=["boards"],value=self.boards)])

    def read_fresh(self, path):
        library = Store(self.root / (uid()+".sqlite"))
        return library.state(import_path(library,path,reopen=True))["deck"]

    def test_linked_file_roundtrip_and_retry(self):
        path = self.root / "讲解.htmlppt"
        path.write_text(offline(self.store,self.key),"utf8")
        key = import_path(self.store,path,reopen=True)
        cmd = self.command()
        cmd["edits"] += [dict(path=["slides","p1","elements","note"],value=self.stroke),
                         dict(path=["slides","p1","order"],value=["note"])]
        result = save_presentation_ink(self.server,key,cmd)
        self.assertEqual(save_presentation_ink(self.server,key,cmd),result)
        self.assertEqual(import_path(self.store,path,reopen=True),key)
        doc = self.read_fresh(path)
        self.assertEqual(doc["boards"],self.boards)
        self.assertEqual(doc["slides"]["p1"]["elements"]["note"],self.stroke)
        self.assertEqual(doc["order"],["p1"])
        self.assertFalse(self.store.state(key)["unsaved"])
        self.assertEqual(list(self.root.glob("*.htmlppt")),[path])

    def test_imported_ppt_saves_once_without_touching_original_or_neighbour(self):
        source = self.root / "示例.pptx"
        source.write_bytes(b"source")
        self.store.remember_source(self.key,source)
        neighbour = source.with_suffix(".htmlppt")
        neighbour.write_bytes(b"unrelated")
        save_presentation_ink(self.server,self.key,self.command())
        target=Path(self.store.file_location(self.key)["path"])
        self.assertEqual(target,self.root.resolve()/"示例 (2).htmlppt")
        self.boards.pop()
        save_presentation_ink(self.server,self.key,self.command(1))
        self.assertEqual(len(list(self.root.glob("*.htmlppt"))),2)
        self.assertEqual(self.read_fresh(target)["boards"],self.boards)
        self.assertEqual(source.read_bytes(),b"source")
        self.assertEqual(neighbour.read_bytes(),b"unrelated")
        self.assertEqual(len(self.store.library()),1)

    def test_board_saves_resolve_parent_alias_once(self):
        folder = self.root / "Long presentation folder"
        folder.mkdir()
        source = folder / ".." / folder.name / "演示.pptx"
        source.write_bytes(b"source")
        self.store.remember_source(self.key, source)
        save_presentation_ink(self.server, self.key, self.command())
        self.boards.pop()
        save_presentation_ink(self.server, self.key, self.command(1))
        target = Path(self.store.file_location(self.key)["path"])
        self.assertEqual(target, folder.resolve() / "演示.htmlppt")
        self.assertEqual(self.read_fresh(target)["boards"], self.boards)
        self.assertEqual(list(folder.glob("*.htmlppt")), [folder / "演示.htmlppt"])
        self.assertEqual(source.read_bytes(), b"source")

    def test_failed_write_and_conflict_preserve_file_and_revision(self):
        save_presentation_ink(self.server,self.key,self.command())
        target=Path(self.store.file_location(self.key)["path"])
        original=target.read_bytes()
        self.boards.pop()
        cmd=self.command(1)
        with patch("save_as.os.replace",side_effect=PermissionError("locked")), self.assertRaises(PermissionError):
            save_presentation_ink(self.server,self.key,cmd)
        self.assertEqual(target.read_bytes(),original)
        target.write_bytes(b"outside")
        with self.assertRaises(Conflict):
            save_presentation_ink(self.server,self.key,cmd)
        self.assertEqual(target.read_bytes(),b"outside")
        self.assertEqual(self.store.state(self.key)["revision"],1)
        target.write_bytes(original)
        save_presentation_ink(self.server,self.key,cmd)
        self.assertEqual(self.read_fresh(target)["boards"],self.boards)

    def test_direct_presentation_file(self):
        path=self.root/"演示.htmlppt"
        path.write_text(offline(self.store,self.key),"utf8")
        self.server.presentation_file=path
        self.server.presentation_key=self.key
        self.server.presentation_digest=hashlib.sha256(path.read_bytes()).digest()
        save_presentation_ink(self.server,self.key,self.command())
        self.assertEqual(self.read_fresh(path)["boards"],self.boards)

    def test_board_data_accepts_only_valid_ink(self):
        for bad in [None,{},[{"order":["missing"],"elements":{}}],
                    [dict(order=["s"],elements={"s":element("text")})],
                    [dict(order=["s"],elements={"s":dict(self.stroke,ink={})})]]:
            with self.assertRaises(ValueError):
                validate(dict(blank("检查"),boards=bad))
        validate(blank("兼容"))
        validate(dict(blank("检查"),boards=self.boards))
