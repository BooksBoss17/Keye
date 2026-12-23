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
        for n in (2, 3, 4, 5, 6, 7, 8, 12, 13, 14):
            page = pages["p" + str(n)]
            scene = page["elements"]["scene"]
            self.assertEqual([step["action"] for step in page["steps"]], scene["actions"])
            self.assertEqual(len(scene["parameters"]), len(scene["actions"]) + 1)
            for label in scene["actions"]:
                self.assertIn(label, scene["html"])
        for n, words in ((2, ["仅在可页内对话", "开启专用会话"]),
                         (3, ["复制连接提示词", "核对编号", "去写留言"]),
                         (4, ["可页内置 Agent", "保存并测试", "自定义模型 API"]),
                         (5, ["去写留言", "已领取", "不用再发配对提示词", "提醒待确认"])):
            page = pages["p" + str(n)]
            text = page["elements"]["scene"]["html"] + page["elements"]["tip"]["text"]
            for word in words:
                self.assertIn(word, text)
        self.assertNotIn("登记并复制配对提示词", pages["p3"]["elements"]["scene"]["html"])
        self.assertIn("创建桌面快捷方式", pages["p1"]["notes"])
        self.assertIn("虚线框", pages["p3"]["elements"]["scene"]["html"])
        self.assertIn("WorkBuddy", pages["p3"]["elements"]["scene"]["html"])
        self.assertIn("自动复制", pages["p3"]["elements"]["scene"]["html"])
        self.assertNotIn("保存并复制", pages["p5"]["elements"]["tip"]["text"])
        for fallback in ("自动通知", "保存并复制", "重试提醒"):
            self.assertIn(fallback, pages["p5"]["notes"])

    def test_canvas_edit_exercises(self):
        pages = guide_package()["deck"]["slides"]
        cases = [(6, ("点一下", "300 万元", "320 万元")),
                 (7, ("Ctrl", "Shift", "核对多选结果", "两个数字")),
                 (8, ("Alt", "矩形标记", "Ctrl+D", "初速度"))]
        for number, words in cases:
            page = pages["p" + str(number)]
            scene = page["elements"]["scene"]
            self.assertNotRegex(str(page), "从空白处框选|划区识别")
            self.assertNotRegex(str(page), "图层|文本框|插入公式")
            for word in (*words, "再练一次", "studioSaveState"):
                self.assertTrue(word in scene["html"], (number, word))
            self.assertEqual(scene["playbackMode"], "hybrid")
            self.assertEqual(len(page["steps"]), 3)

    def test_teaching_edit_leads_into_live_lab(self):
        deck = guide_package()["deck"]
        pages = deck["slides"]
        cover = pages["p1"]
        self.assertEqual(cover["steps"], [])
        self.assertEqual({key: obj["entryMotion"] for key, obj in cover["elements"].items()
                          if "entryMotion" in obj}, {"teaching": "stackBack", "sales": "stackFront"})
        self.assertFalse(any("entryMotion" in obj for page in pages.values() if page is not cover
                             for obj in page["elements"].values()))
        self.assertEqual(cover["order"][:3], ["scene", "teaching", "sales"])
        self.assertTrue(all(e["type"] in ("image", "text") for e in cover["elements"].values()))
        self.assertNotIn("点播放", cover["elements"]["how"]["text"])
        teaching, sales = (cover["elements"][k] for k in ("teaching", "sales"))
        self.assertIn("传送带", teaching["name"])
        self.assertIn("销售额", sales["name"])
        self.assertNotEqual(teaching["asset"], sales["asset"])
        self.assertLess(teaching["y"], sales["y"])
        self.assertGreater(teaching["y"] + teaching["h"], sales["y"])
        lesson = pages["p8"]["elements"]["scene"]
        lab = pages["p9"]["elements"]["experiment"]
        self.assertEqual(deck["order"][7:10], ["p8", "p9", "p10"])
        for word in ("仅当前页", "2 改成 3 m/s", "折返时间从 1 秒变为 1.5 秒", lab["name"]):
            self.assertIn(word, lesson["html"])
        self.assertIn('"mode": "opposite"', lab["html"])
        self.assertIn('"values": {"u": 3, "b": 4}', lab["html"])
        self.assertIn("第 11 页", pages["p5"]["elements"]["scene"]["html"])

    def test_guide_office_charts(self):
        deck = guide_package()["deck"]
        pages = deck["slides"]
        self.assertNotRegex(str(pages), "电池|渡船|音乐厅|票价|日落之后")
        for page, terms in [("p11", ("季度目标", "预算项目", "点选月份")),
                            ("p15", ("月增长率", "销售预测", "进取"))]:
            obj = pages[page]["elements"]["scene"]
            self.assertEqual(obj["playbackMode"], "hybrid")
            self.assertEqual([s["action"] for s in pages[page]["steps"]], obj["actions"])
            for label in (*obj["actions"], *terms, "studioSaveState", "studioTakeControl"):
                self.assertIn(label, obj["html"])

    def test_two_interactive_labs_before_charts(self):
        pack = guide_package()
        deck = pack["deck"]
        self.assertEqual(deck["order"], ["p" + str(i) for i in range(1, 16)])
        for key, controls in [("p9", ("反向滑入", "显示划痕", "function sideView()", "The MIT License")),
                              ("p10", ("动态平衡", "力三角形", "变化图", "试一试"))]:
            scene = deck["slides"][key]["elements"]["experiment"]
            self.assertEqual(scene["playbackMode"], "interactive")
            self.assertEqual((scene["w"], scene["h"]), (deck["width"], deck["height"]))
            self.assertIn(scene["poster"], pack["assets"])
            for word in controls:
                self.assertIn(word, scene["html"])
            self.assertNotRegex(scene["html"], "第 4 题|原卷|校本练习|水平恒力")

    def test_shortcut_default_is_separate_from_agent_opt_ins(self):
        iss = (SOURCE / "desktop/setup/studio.iss").read_text("utf-8-sig")
        entries = iss.split("[Tasks]", 1)[1].split("[", 1)[0].splitlines()
        choices = {row.split(";", 1)[0].split(": ", 1)[1]: row
                   for row in entries if row.startswith("Name: ")}
        self.assertNotIn("unchecked", choices["desktopicon"])
        for host in ("workbuddy", "dsh", "codex", "claude"):
            self.assertIn("unchecked", choices[host])
        self.assertIn("UsePreviousTasks=no", iss)
        self.assertIn(r'Name: "{userdesktop}\可页"; Filename: "{app}\Keye.exe"; Tasks: desktopicon', iss)

    def test_installer_and_editable_copy(self):
        self.install()
        self.assertTrue(self.path.is_file())
        self.install()
        db = Store(self.path)
        [row] = db.home_items()
        key = row["id"]
        self.assertEqual((row["title"], row["pages"], row["revision"]), ("可页上手指南", 15, 0))
        self.assertIsNone(row["source_path"])
        self.assertIsNone(row["opened_ms"])
        self.assertTrue(row["unread_guide"])
        self.assertEqual(db.portable(key), guide_package())
        self.assertFalse(db.file_location(key)["imported"])
        for layer in ("scene", "teaching", "sales"):
            image = db.cover(key)["page"]["elements"][layer]
            self.assertEqual(image["type"], "image")
            self.assertIn(image["asset"], guide_package()["assets"])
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

    def test_first_launch_after_update_delivers_to_a_previously_emptied_library(self):
        db = Store(self.path)
        db.initialize_home(guide_package)
        db.delete(db.library()[0]["id"], 0)
        with db.db() as conn:
            conn.execute("DROP TABLE guide_deliveries")  # 1.25 library, old boolean marker only
        before = self.path.read_bytes()
        self.install()
        self.assertEqual(self.path.read_bytes(), before)

        def launch():
            command = [sys.executable, "-B", "-X", "utf8", str(SOURCE / "studio.py"),
                       "--home", str(self.home), "--desktop", "serve"]
            result = subprocess.run(command, input=b"", capture_output=True, timeout=35)
            self.assertEqual(result.returncode, 0, result.stderr[-350:])
            self.assertIn(b'"url"', result.stdout)

        launch()
        [item] = db.home_items()
        self.assertTrue(item["updated_guide"])
        self.assertEqual(db.portable(item["id"]), guide_package())
        db.delete(item["id"], 0)
        launch()
        self.assertEqual(db.home_items(), [])

    def test_upgrade_keeps_personal_edits_and_delivers_even_after_deletion(self):
        db = Store(self.path)
        # Legacy installations only wrote the boolean marker.
        db.initialize_home(guide_package)
        first = db.library()[0]["id"]
        db.transact(first, dict(op="edit", request=uid(), actor="练习", base=0,
                               edits=[{"path":["title"], "value":"练习用"}]))
        personal = db.portable(first)
        other = db.create(blank("可页上手指南"))
        db.initialize_home(guide_package, guide_digest="a" * 64)
        newest, = [row for row in db.home_items() if row["updated_guide"]]
        self.assertTrue(newest["unread_guide"])
        self.assertFalse(newest["hidden"])
        self.assertEqual(db.portable(newest["id"]), guide_package())
        self.assertEqual(db.portable(first), personal)
        self.assertEqual({r["id"] for r in db.home_items() if not r["hidden"]}, {newest["id"], first, other})
        db.state(newest["id"], opened=True)
        self.assertFalse(any(x["updated_guide"] for x in db.home_items()))
        db.delete(newest["id"], 0)
        db.initialize_home(self.fail, guide_digest="a" * 64)
        self.assertEqual(len(db.library()), 2)
        db.initialize_home(guide_package, guide_digest=GUIDE_SHA256)
        latest, = [r for r in db.home_items() if r["updated_guide"]]
        self.assertNotEqual(latest["id"], newest["id"])
        self.assertEqual(db.portable(first), personal)
        self.assertEqual(len(db.library()), 3)
        db.initialize_home(self.fail, guide_digest="a" * 64)

    def test_guide_delivery_archives_only_untouched_originals(self):
        db = Store(self.path)
        db.initialize_home(guide_package)
        first = db.library()[0]["id"]
        db.state(first, opened=True)
        previous = db.portable(first)
        db.initialize_home(guide_package, guide_digest="a" * 64)
        second = next(x["id"] for x in db.home_items() if x["updated_guide"])
        db.manage_items("pin", [{"id":second}])
        db.initialize_home(guide_package, guide_digest=GUIDE_SHA256)
        rows = {r["id"]:r for r in db.home_items()}
        self.assertEqual(len(rows), 3)
        self.assertTrue(rows[first]["hidden"])
        self.assertEqual(db.portable(first), previous)
        self.assertTrue(rows[second]["pin_order"])
        self.assertFalse(rows[second]["hidden"])
        self.assertEqual(sum(r["updated_guide"] for r in rows.values()), 1)

    def test_empty_legacy_library_gets_new_guide_once_after_concurrent_launch(self):
        db = Store(self.path)
        db.initialize_home(guide_package)
        db.delete(db.library()[0]["id"], 0)
        with db.db() as conn:
            conn.execute("DROP TABLE guide_deliveries")
        db = Store(self.path)
        with ThreadPoolExecutor(5) as pool:
            list(pool.map(lambda _:db.initialize_home(guide_package, guide_digest=GUIDE_SHA256), range(10)))
        [row] = db.home_items()
        self.assertTrue(row["updated_guide"])
        self.assertIsNone(row["source_path"])
        self.assertEqual(db.portable(row["id"]),guide_package())
        db.delete(row["id"], 0)
        db.initialize_home(self.fail, guide_digest=GUIDE_SHA256)
        self.assertEqual(db.library(), [])

    def test_upgrade_guide_failure_is_atomic_and_retryable(self):
        db = Store(self.path)
        db.initialize_home(guide_package)
        rows = db.home_items()
        invalid = guide_package()
        invalid["assets"][list(invalid["assets"])[-1]] = "data:image/png;base64,YQ=="
        with self.assertRaises(ValueError):
            db.initialize_home(lambda: invalid, guide_digest=GUIDE_SHA256)
        self.assertEqual(rows, db.home_items())
        db.initialize_home(guide_package, guide_digest=GUIDE_SHA256)
        self.assertEqual(len(db.library()), 2)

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
        self.assertEqual(len(db.portable(db.library()[0]["id"])["assets"]),18)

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
