"""First-use guide, independent library copy, and homepage pinning."""
import hashlib
import os
import subprocess
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

SOURCE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SOURCE))

from deck import Conflict, blank, uid
from example import GUIDE, GUIDE_SHA256, guide_package
from store import Store


class HomeGuideTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.home = Path(directory.name)
        self.path = self.home / "studio.sqlite"

    def install(self):
        subprocess.run([sys.executable, "-B", "-X", "utf8", str(SOURCE / "studio.py"),
                        "--home", str(self.home), "init-home"], check=True, timeout=30)

    def test_guide_matches_current_connection_flow(self):
        deck = guide_package()["deck"]
        pages = deck["slides"]
        self.assertNotIn("只读问答", pages["p4"]["notes"])
        self.assertIn("识图",pages["p4"]["notes"])
        self.assertNotRegex(pages["p4"]["notes"],"BeMarkdown|允许发送图片|OCR")
        for n in (2, 3, 4, 5, 6, 7, 9, 10, 11):
            page = pages["p" + str(n)]
            scene = page["elements"]["scene"]
            self.assertEqual([step["action"] for step in page["steps"]], scene["actions"])
            self.assertEqual(len(scene["parameters"]), len(scene["actions"]) + 1)
            for label in scene["actions"]:
                self.assertIn(label, scene["html"])
        for n, words in ((2, ["仅在可页内对话", "开启专用会话"]),
                         (3, ["复制连接提示词", "核对编号", "去写留言"]),
                         (4, ["可页内置 Agent", "保存并测试", "自定义模型 API"]),
                         (5, ["自动通知", "保存并复制"]), (7, ["文本框"])):
            page = pages["p" + str(n)]
            text = page["elements"]["scene"]["html"] + page["elements"]["tip"]["text"]
            for word in words:
                self.assertIn(word, text)
        self.assertNotIn("登记并复制配对提示词", pages["p3"]["elements"]["scene"]["html"])

    def test_installer_and_editable_copy(self):
        self.install()
        self.assertTrue(self.path.is_file())
        self.install()
        db = Store(self.path)
        [row] = db.home_items()
        key = row["id"]
        self.assertEqual((row["title"], row["pages"], row["revision"]), ("可页上手指南", 12, 0))
        self.assertIsNone(row["source_path"])
        self.assertIsNone(row["opened_ms"])
        self.assertTrue(row["unread_guide"])
        self.assertEqual(db.portable(key), guide_package())
        self.assertFalse(db.file_location(key)["imported"])
        self.assertTrue(db.cover(key)['page']['elements']['scene']['poster'])
        db.state(key, opened=True)
        self.assertFalse(db.home_items()[0]["unread_guide"])
        db.transact(key, dict(op="edit", request=uid(), actor="测试", base=0,
                              edits=[{"path":["title"], "value":"自己的教程"}]))
        self.install()
        db=Store(self.path)
        db.initialize_home(self.fail)
        [row]=db.home_items()
        self.assertEqual((row["id"],row["title"],row["revision"]),(key,"自己的教程",1))
        self.assertEqual(hashlib.sha256(GUIDE.read_bytes()).hexdigest(),GUIDE_SHA256)
        db.delete_files([dict(id=key,base=1,source_path=None)])
        self.install()
        db.initialize_home(self.fail)
        self.assertEqual(db.library(),[])
        self.assertEqual(hashlib.sha256(GUIDE.read_bytes()).hexdigest(),GUIDE_SHA256)

    def test_old_library_and_previously_emptied_library(self):
        db=Store(self.path)
        key=db.create(blank("自带文稿"))
        before=self.path.read_bytes()
        self.install()
        self.assertEqual(self.path.read_bytes(),before)
        db.initialize_home(self.fail)
        self.assertEqual([x["id"] for x in db.library()],[key])
        db.delete(key,0)
        with db.db() as conn:
            conn.execute("DELETE FROM workspace_options WHERE name='home_initialized'")
        db.initialize_home(self.fail)
        self.assertEqual(db.library(),[])

    def test_setup_does_not_open_or_modify_an_existing_database(self):
        self.path.write_bytes(b"legacy-sentinel")
        self.install()
        self.assertEqual(self.path.read_bytes(),b"legacy-sentinel")

    def test_concurrent_first_launch_inserts_once(self):
        db = Store(self.path)
        calls = []
        def once():
            calls.append(True)
            return guide_package()
        with ThreadPoolExecutor(5) as pool:
            list(pool.map(lambda _:db.initialize_home(once), range(10)))
        self.assertEqual(len(calls),1)
        self.assertEqual(len(db.library()),1)
        self.assertEqual(len(db.portable(db.library()[0]["id"])["assets"]),13)

    def test_corrupt_guide_does_not_leave_partial_assets_or_block_retry(self):
        db=Store(self.path)
        tampered=self.home/"guide.htmlppt"
        tampered.write_text("<p>not the shipped document</p>",encoding="utf8")
        with patch("example.GUIDE",tampered),self.assertRaisesRegex(ValueError,"校验失败"):
            db.initialize_home(guide_package)
        pack=guide_package()
        last=list(pack['assets'])[-1]
        pack["assets"][last]="data:image/png;base64,YQ=="
        with self.assertRaisesRegex(ValueError,"素材校验失败"):
            db.initialize_home(lambda:pack)
        with db.db() as conn:
            for name in ("assets","decks","workspace_options","versions"):
                self.assertEqual(conn.execute(f"SELECT COUNT(*) FROM {name}").fetchone()[0],0)
        db.initialize_home(guide_package)
        self.assertEqual(len(db.library()),1)

    def test_pins_survive_changes_hide_and_restart_but_not_deletion_or_copy(self):
        db=Store(self.path)
        a,b,c=[db.create(blank(x)) for x in ("甲","乙","丙")]
        initial=db.portable(a)
        db.manage_items("pin",[{"id":b}])
        db.manage_items("pin",[{"id":a}])
        db.manage_items("pin",[{"id":b}])
        db.state(c,opened=True)
        items=Store(self.path).home_items()
        self.assertEqual([x["id"] for x in items],[a,b,c])
        self.assertGreater(items[0]["pin_order"],items[1]["pin_order"])
        self.assertEqual(items[2]["pin_order"],0)
        self.assertIsNone(items[0]["opened_ms"])
        self.assertEqual(db.portable(a), initial)
        self.assertEqual(db.state(a)["revision"],0)
        first=items[0]["pin_order"]
        db.manage_items("hide",[{"id":a}])
        self.assertTrue(db.home_items()[0]["hidden"])
        db.manage_items("show",[{"id":a}])
        self.assertEqual(db.home_items()[0]["pin_order"],first)
        self.assertFalse(db.home_items()[0]["hidden"])
        copy=db.duplicate(a,uid())["id"]
        self.assertFalse(next(x["pin_order"] for x in db.home_items() if x["id"]==copy))
        db.manage_items("unpin",[{"id":a}])
        self.assertEqual(db.home_items()[0]["id"],b)
        self.assertEqual(db.home_items()[1]["id"],c)
        db.delete(b,0)
        with db.db() as conn:
            self.assertIsNone(conn.execute("SELECT 1 FROM pinned_decks").fetchone())
        with self.assertRaises(Conflict):
            db.manage_items("pin",[{"id":c},{"id":b}])
        self.assertTrue(all(not item["pin_order"] for item in db.home_items()))

    def test_old_schema_without_pin_table_is_upgraded_without_data_loss(self):
        db=Store(self.path)
        key=db.create(blank("旧库"))
        with db.db() as conn:
            conn.executescript("DROP TRIGGER remove_deck_pin; DROP TABLE pinned_decks;")
        upgraded=Store(self.path)
        self.assertFalse(upgraded.home_items()[0]["pin_order"])
        upgraded.manage_items("pin",[dict(id=key)])
        self.assertTrue(upgraded.home_items()[0]["pin_order"])
        self.assertEqual(upgraded.home_items()[0]["title"],"旧库")

