import base64
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, HTTPServer

sys.path.insert(0, str((Path(__file__).resolve().parents[1])))
from deck import Conflict, uid
from example import example
from agent_worker import process_one
from portable import offline, read_html, filename
from store import Store


class BrowserPortTests(unittest.TestCase):
    def test_skip_blocked_ephemeral_ports(self):
        import studio
        from unittest.mock import Mock, patch
        rejected = [Mock(server_port=n) for n in (6665, 6666, 6667, 6668, 6669, 10080)]
        usable = Mock(server_port=51234)
        with patch.object(studio, "WorkspaceHTTPServer", side_effect=[*rejected, usable]) as bind:
            self.assertIs(studio.open_workspace_server(0), usable)
            self.assertEqual(bind.call_count, len(rejected)+1)
            for call in bind.call_args_list:
                self.assertEqual(call.args[0], ("127.0.0.1", 0))
        for server in rejected:
            server.server_close.assert_called_once_with()
        usable.server_close.assert_not_called()

    def test_explicit_port_is_never_silently_changed(self):
        import studio
        from unittest.mock import patch
        with patch.object(studio, "WorkspaceHTTPServer") as bind:
            with self.assertRaisesRegex(ValueError, "6667"):
                studio.open_workspace_server(6667)
            bind.assert_not_called()
            studio.open_workspace_server(8081)
            bind.assert_called_once_with(("127.0.0.1", 8081), studio.HTTP)

    def test_blocked_port_retry_is_bounded(self):
        import studio
        from unittest.mock import Mock, patch
        blocked = Mock(server_port=6667)
        with patch.object(studio, "WorkspaceHTTPServer", return_value=blocked) as bind:
            with self.assertRaises(OSError):
                studio.open_workspace_server(0)
            self.assertEqual(bind.call_count, 16)
            self.assertEqual(blocked.server_close.call_count, bind.call_count)


class StoreTests(unittest.TestCase):
    def test_history_jumps_recovery_and_branching(self):
        key = self.key
        initial = self.db.state(key)["deck"]["title"]
        for i,title in enumerate(("一","二","三")):
            self.put(self.cmd(base=i,edits=[{"path":["title"],"value":title}]))
        self.db.duplicate(key,"plain-text-copy-receipt")
        before = self.db.edit_history(key)
        self.assertEqual(before["steps"],["本次起点", "重命名幻灯片","重命名幻灯片","重命名幻灯片"])
        jump = self.cmd("history",3,position=1)
        result = self.put(jump)
        self.assertEqual(self.put(jump),result)
        self.assertEqual(self.db.state(key)["deck"]["title"],"一")
        self.assertEqual(Store(self.db.path).edit_history(key)["position"],1)
        self.put(self.cmd("redo",4))
        self.assertEqual(self.db.state(key)["deck"]["title"],"二")
        self.put(self.cmd("history",5,position=3))
        self.assertEqual(self.db.state(key)["deck"]["title"],"三")
        self.put(self.cmd("history",6,position=0))
        self.assertEqual(self.db.state(key)["deck"]["title"],initial)
        self.put(self.cmd(base=7,edits=[{"path":["title"],"value":"新分支"}]))
        with self.assertRaises(Conflict):
            self.put(self.cmd("history",7,position=1))
        self.assertEqual(self.db.edit_history(key)["steps"],["本次起点","重命名幻灯片"])
        with self.assertRaises(ValueError):
            self.put(self.cmd("redo",8))
        self.put(self.cmd("undo",8))
        self.assertEqual(self.db.state(key)["deck"]["title"],initial)

    def test_window_history_cannot_cross_its_open_revision(self):
        key=self.key
        self.put(self.cmd(base=0,edits=[{"path":["title"],"value":"打开前"}]))
        self.put(self.cmd(base=1,edits=[{"path":["title"],"value":"打开前的另一步"}]))
        self.put(self.cmd("undo",2))
        since=self.db.state(key)["revision"]
        self.assertEqual(self.db.edit_history(key,since)["steps"],["本次起点"])
        for op in ("undo","redo"):
            with self.assertRaises(ValueError):
                self.put(self.cmd(op,since,since=since))
        self.assertFalse(self.db.state(key,since=since)["canUndo"])
        self.assertFalse(self.db.state(key,since=since)["canRedo"])
        self.assertTrue(self.db.state(key,since=0)["canUndo"])
        self.put(self.cmd(base=3,edits=[{"path":["title"],"value":"本次修改"}]))
        self.put(self.cmd("history",4,since=since,position=0))
        state=self.db.state(key,since=since)
        self.assertEqual(state["deck"]["title"],"打开前")
        self.assertFalse(state["canUndo"])
        self.assertTrue(state["canRedo"])
        self.assertEqual(self.db.edit_history(key,since)["steps"],["本次起点","重命名幻灯片"])
        self.assertFalse(self.db.state(key,since=5)["canRedo"])
        self.put(self.cmd("history",5,since=since,position=1))
        self.assertEqual(self.db.state(key)["deck"]["title"],"本次修改")

    def test_file_change_history_records_committed_actions(self):
        from deck import blank
        key = self.db.create(blank("测试稿"),actor="新建")
        self.db.state(key,opened=True)
        self.db.manage_items("hide",[{"id":key}])
        self.db.manage_items("hide",[{"id":key}])
        self.db.manage_items("show",[{"id":key}])
        cmd=self.cmd(edits=[{"path":["title"],"value":"终稿"}])
        self.db.transact(key,cmd)
        self.db.transact(key,cmd)
        with self.assertRaises(Conflict):
            self.db.delete(key,0)
        self.db.delete(key,1)
        entries=[r for r in Store(self.db.path).file_changes() if r["title"] in ("测试稿","终稿")]
        self.assertEqual([r["action"] for r in entries],["从库中删除","重命名","恢复显示","隐藏","新建"])
        self.assertEqual(entries[1]["detail"],"测试稿")
    def test_listing_metadata_from_old_database_and_external_writers(self):
        import sqlite3
        from contextlib import closing
        dbpath = Path(self.tmp.name) / "legacy.sqlite"
        with closing(sqlite3.connect(dbpath)) as db:
            db.executescript("""CREATE TABLE decks(id TEXT PRIMARY KEY,revision INTEGER,undo TEXT,redo TEXT);
                CREATE TABLE versions(deck TEXT,revision INTEGER,body TEXT,actor TEXT,PRIMARY KEY(deck,revision));
                INSERT INTO decks VALUES('old',0,'[]','[]');
                INSERT INTO versions VALUES('old',0,'{"title":"旧文档","order":[]}', '导入');""")
        store = Store(dbpath)
        old = store.home_items()[0]
        self.assertIsNone(old["created_ms"])
        key = store.create(example())
        store.manage_items("hide", [{"id":"old"}, {"id":key}])
        store.home_sort("modified")
        with closing(sqlite3.connect(dbpath)) as db:
            db.executescript("""INSERT INTO versions SELECT deck,1,body,'writer' FROM versions WHERE deck='old';
                                UPDATE decks SET revision=1 WHERE id='old';""")
        rows = {item["id"]:item for item in Store(dbpath).home_items()}
        self.assertGreater(rows["old"]["modified_ms"],0)
        self.assertGreater(rows[key]["created_ms"],0)
        self.assertGreater(rows["old"]["modified_order"],rows[key]["modified_order"])
        self.assertTrue(all(row["hidden"] for row in rows.values()))
        store.manage_items("show", [{"id":"old"}])
        self.assertEqual(Store(dbpath).home_sort(), {"sort":"modified"})
        self.assertFalse(next(r for r in store.home_items() if r["id"]=="old")["hidden"])

    def test_batch_delete_checks_every_source_before_recycling(self):
        from unittest.mock import patch
        from save_as import save_working_file
        from shutil import move
        entries, paths = [], []
        for name in ["a.htmlppt","b.htmlppt"]:
            path = Path(self.tmp.name) / name
            key = save_working_file(self.db,self.key,0,path)["id"]
            # Submit the same confirmed fields as the home page. TEMP can be
            # an 8.3 alias even when the saved file has a long canonical path.
            row = next(item for item in self.db.home_items() if item["id"] == key)
            self.assertEqual(Path(row["source_path"]), path.resolve(strict=True))
            self.assertTrue(row["recycle_digest"])
            entries.append({"id":key, "base":row["revision"], "source_path":row["source_path"],
                            "recycle_digest":row["recycle_digest"]})
            paths.append(Path(row["source_path"]))
        original = paths[1].read_bytes()
        paths[1].write_text("changed",encoding="utf8")
        with patch("recycle.recycle_file") as recycle:
            with self.assertRaisesRegex(ValueError, "生成文件已变化"):
                self.db.manage_items("delete",entries)
            recycle.assert_not_called()
        paths[1].write_bytes(original)
        def recycle_one(path):
            if path == paths[1]:
                raise OSError("测试占用")
            move(path,path.with_suffix(".recycled"))
        with patch("recycle.recycle_file", side_effect=recycle_one):
            with self.assertRaisesRegex(ValueError,"已处理 1"):
                self.db.manage_items("delete",entries)
        self.assertEqual({row["id"] for row in self.db.library()}, {self.key,entries[1]["id"]})
        self.assertTrue(paths[1].is_file())

    def test_home_copy_delete_and_file_location(self):
        path = Path(self.tmp.name) / "imports" / "lesson.htmlppt"
        path.parent.mkdir()
        path.write_text(offline(self.db, self.key), encoding="utf-8")
        key = read_html(self.db, path.read_text(encoding="utf-8"), path.name, reopen=True)
        self.db.remember_source(key, path)
        self.assertEqual(self.db.file_location(key), {"path":str(path),"label":"原文件"})
        request = uid()
        first = self.db.duplicate(key, request)
        self.assertEqual(first, self.db.duplicate(key, request))
        second = self.db.duplicate(key, uid())
        self.assertNotEqual(first["title"], second["title"])
        self.assertEqual(self.db.file_location(first["id"]), {"path":None,"missing":None,"imported":False})
        original = self.db.portable(key)
        original["deck"]["title"] = first["title"]
        self.assertEqual(original, self.db.portable(first["id"]))
        self.db.transact(key, self.cmd(edits=[{"path": ["title"], "value": "新名称"}]))
        with self.assertRaises(Conflict):
            self.db.delete(key, 0)
        self.db.delete(key, 1)
        self.assertEqual(original, self.db.portable(first["id"]))
        reopened = read_html(self.db, path.read_text(encoding="utf-8"), path.name, reopen=True)
        self.assertNotEqual(reopened, key)
        self.db.remember_source(reopened, path)
        path.unlink()
        self.assertEqual(self.db.file_location(reopened), {"path":None,"missing":str(path),"imported":True})
        self.db.initialize_home(example)
        for item in self.db.library():
            self.db.delete(item["id"], item["revision"])
        self.db.initialize_home(example)
        self.assertEqual(self.db.library(), [])

    def test_location_remembers_verified_or_exported_file_without_changing_deletion(self):
        path = Path(self.tmp.name)/"lecture.htmlppt"
        path.write_text(offline(self.db,self.key),encoding="utf8")
        key = read_html(self.db,path.read_text(encoding="utf8"),path.name,reopen=True)
        self.assertEqual(self.db.file_location(key),{"path":None,"missing":None,"imported":True})
        self.db.relink_file(key,path)
        self.assertEqual(self.db.file_location(key)["path"],str(path))
        other = path.with_name("different.htmlppt")
        other.write_text("different",encoding="utf8")
        with self.assertRaises(ValueError): self.db.relink_file(key,other)
        self.db.remember_disk_file(self.key,path,"导出文件")
        self.assertIsNone(next(r for r in self.db.home_items() if r["id"]==self.key)["source_path"])
        self.assertEqual(Store(self.db.path).file_location(self.key)["path"],str(path))

    def test_ink_geometry_and_masks_roundtrip_and_validate(self):
        from deck import element, validate
        deck = example()
        obj = element("ink", name="红笔", color="#ff5555", size=4)
        obj["ink"] = dict(view=[0, 0, 20, 10], points=[{"x": 4, "y": 5}],
                          masks=[dict(width=8, points=[{"x": 6, "y": 5}], matrix=[1, 0, 0, 1, 0, 0])])
        page = deck["slides"][deck["order"][0]]
        page["order"].append("ink1")
        page["elements"]["ink1"] = obj
        key = self.db.create(deck)
        loaded = read_html(self.db, offline(self.db, key), "测试.htmlppt")
        self.assertEqual(self.db.portable(key), self.db.portable(loaded))
        obj["ink"]["masks"][0]["matrix"] = [1, 0]
        with self.assertRaises(ValueError):
            validate(deck)

    def test_both_presentation_extensions_roundtrip_the_same_deck(self):
        from studio import import_path
        document = offline(self.db, self.key)
        for suffix in (".html", ".htmlppt", ".HTMLPPT"):
            with self.subTest(suffix=suffix):
                path = Path(self.tmp.name) / filename("课堂 讲义", suffix)
                path.write_text(document, encoding="utf8")
                imported = import_path(self.db, path)
                self.assertEqual(self.db.portable(imported), self.db.portable(self.key))

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.db = Store(Path(self.tmp.name) / "deck.db")
        self.key = self.db.create(example())

    def cmd(self, op="edit", base=0, **fields):
        return dict(op=op, base=base, request=uid(), actor="test", **fields)

    def put(self, cmd):
        return self.db.transact(self.key, cmd)

    def test_recent_documents_only_count_editor_opens(self):
        other = self.db.create(example())
        self.db.state(self.key)
        self.db.cover(other)
        self.assertTrue(all(item["opened_ms"] is None for item in self.db.home_items()))
        for key in [self.key, other, self.key]:
            self.db.state(key, opened=True)
        fresh = Store(self.db.path)
        self.assertEqual([item["id"] for item in fresh.home_items()], [self.key, other])
        self.assertEqual(fresh.state(self.key)["revision"], 0)
        with self.assertRaises(ValueError):
            fresh.state("missing", opened=True)
        self.assertEqual(len(fresh.home_items()), 2)

    def test_opening_same_file_reuses_edited_copy_across_connections(self):
        html = offline(self.db, self.key)
        def open_copy(_):
            return read_html(Store(self.db.path), html, "lesson.html", reopen=True)
        with ThreadPoolExecutor(max_workers=2) as pool:
            first, second = pool.map(open_copy, range(2))
        self.assertEqual(first, second)
        self.db.transact(first, self.cmd("edit", edits=[dict(path=["title"], value="修改后")]))
        self.assertEqual(self.db.state(open_copy(0))["deck"]["title"], "修改后")
        self.assertNotEqual(read_html(self.db, html, "lesson.html"), first)

    def test_workspace_options_are_shared_and_independent_of_deck_history(self):
        other = Store(self.db.path)
        defaults = {"grid": True, "autoSnap": True, "darkToolbar": False, "compact": False, "liveComponents": True,
                    "sendSelection": True, "holdEnterToCancel": True, "resetScopeOnPageChange": True,
                    "showAgentEdits": True, "allowAgentInterrupt": True, "followAgentEdits": False}
        self.assertEqual(other.workspace_options(), defaults)
        self.db.workspace_options({"resetScopeOnPageChange": False})
        self.assertEqual(other.workspace_options(), dict(defaults, resetScopeOnPageChange=False))
        with self.assertRaises(ValueError):
            other.workspace_options({"resetScopeOnPageChange": 1})
        self.assertEqual(other.workspace_options({"resetScopeOnPageChange": True}), defaults)
        self.db.workspace_options({"compact": True})
        self.assertEqual(other.workspace_options({"grid": False}), dict(defaults, grid=False, compact=True))
        # A legacy right-hand dock preference must not affect new windows.
        with self.db.db() as db:
            db.execute("INSERT OR REPLACE INTO workspace_options VALUES ('toolbarRight', 1)")
        self.assertNotIn("toolbarRight", other.workspace_options())
        self.assertFalse(other.workspace_options()["darkToolbar"])
        self.db.workspace_options({"darkToolbar": True})
        self.assertTrue(other.workspace_options()["darkToolbar"])
        with self.assertRaises(ValueError):
            other.workspace_options({"darkToolbar": "black"})
        self.assertFalse(other.workspace_options({"darkToolbar": False})["darkToolbar"])
        with self.assertRaises(ValueError):
            other.workspace_options({"toolbarRight": True})
        self.db.workspace_options({"autoSnap": False})
        self.assertFalse(other.workspace_options()["autoSnap"])
        with self.assertRaises(ValueError):
            self.db.workspace_options({"autoSnap": 1})
        self.assertFalse(self.db.workspace_options()["autoSnap"])
        self.assertTrue(other.workspace_options({"autoSnap": True})["autoSnap"])
        self.db.workspace_options({"holdEnterToCancel": False})
        with other.db() as db:
            self.assertFalse(other.workspace_options(connection=db)["holdEnterToCancel"])
        self.assertTrue(other.workspace_options()["sendSelection"])
        self.db.workspace_options({"sendSelection": False})
        self.assertFalse(other.workspace_options()["sendSelection"])
        self.assertFalse(other.workspace_options({"liveComponents": False})["liveComponents"])
        self.assertFalse(self.db.workspace_options()["liveComponents"])
        with self.assertRaises(ValueError):
            self.db.workspace_options({"grid": True, "compact": 1})
        self.assertFalse(self.db.workspace_options()["grid"])
        self.assertEqual(self.db.state(self.key)["revision"], 0)

    def test_concurrent_merge_and_conflict(self):
        def edit(field, value):
            return self.put(
                self.cmd(
                    edits=[
                        dict(
                            path=["slides", "p1", "elements", "title", field],
                            value=value,
                        )
                    ]
                )
            )

        with ThreadPoolExecutor(max_workers=2) as pool:
            jobs = [pool.submit(edit, "x", 100), pool.submit(edit, "color", "#056622")]
            self.assertEqual({j.result()["revision"] for j in jobs}, {1, 2})
        with self.assertRaises(Conflict):
            edit("x", 200)
        state = self.db.state(self.key)["deck"]["slides"]["p1"]["elements"]["title"]
        self.assertEqual((state["x"], state["color"]), (100, "#056622"))

    def test_atomic_request_and_history(self):
        first = self.cmd(edits=[dict(path=["title"], value="new name")])
        self.assertEqual(self.put(first), self.put(first))
        with self.assertRaises(ValueError):
            self.put({**first, "actor": "other"})
        with self.assertRaises(ValueError):
            self.put(
                self.cmd(
                    base=1,
                    edits=[
                        dict(path=["title"], value="discard"),
                        dict(path=["order"], value=[]),
                    ],
                )
            )
        self.assertEqual(self.db.state(self.key)["revision"], 1)
        self.put(self.cmd("undo", 1))
        self.assertEqual(self.db.state(self.key)["deck"]["title"], "从提纲到演示")
        self.put(self.cmd("redo", 2))
        self.assertEqual(
            Store(self.db.path).state(self.key)["deck"]["title"], "new name"
        )

    def test_deletion_keeps_animation_targets_valid(self):
        path = ["slides", "p1"]
        target = "incoming"
        self.put(
            self.cmd(
                edits=[
                    dict(
                        path=path + ["steps"],
                        value=[
                            dict(
                                target=target,
                                effect="fade",
                                trigger="click",
                                duration=1,
                                delay=0,
                            )
                        ],
                    )
                ]
            )
        )
        page = self.db.state(self.key)["deck"]["slides"]["p1"]
        with self.assertRaises(ValueError):
            self.put(
                self.cmd(
                    base=1,
                    edits=[
                        dict(path=path + ["elements", target], remove=True),
                        dict(
                            path=path + ["order"],
                            value=[k for k in page["order"] if k != target],
                        ),
                    ],
                )
            )

    def test_export_escape_and_reopen(self):
        text = "</script><strong>& 中文"
        self.put(self.cmd(edits=[dict(path=["slides", "p1", "notes"], value=text)]))
        html = offline(self.db, self.key)
        self.assertNotIn(text, html)
        new = read_html(self.db, html, "lesson.html")
        self.assertEqual(self.db.state(new)["deck"], self.db.state(self.key)["deck"])
        self.assertEqual(filename("a/b:课件"), "a_b_课件.html")

    def test_real_worker_transport_transaction(self):
        fid = self.put(
            self.cmd(
                "comment",
                context=dict(slide="p1", selection=["title"], step=1),
                message="改标题颜色",
            )
        )["feedbackId"]
        edit = dict(
            path=["slides", "p1", "elements", "title", "color"], value="#aabbcc"
        )

        class Provider(BaseHTTPRequestHandler):
            def log_message(self, *_):
                pass

            def do_POST(me):
                payload = json.loads(me.rfile.read(int(me.headers["Content-Length"])))
                self.assertEqual(payload["model"], "test-model")
                data = json.loads(payload["messages"][1]["content"])
                self.assertEqual(data["context"]["selection"], ["title"])
                answer = json.dumps(dict(edits=[edit], reply="已修改标题颜色"))
                body = json.dumps(
                    dict(choices=[dict(message=dict(content=answer))])
                ).encode()
                me.send_response(200)
                me.end_headers()
                me.wfile.write(body)

        srv = HTTPServer(("127.0.0.1", 0), Provider)
        t = threading.Thread(target=srv.handle_request, daemon=True)
        t.start()
        try:
            process_one(
                self.db,
                self.key,
                self.db.state(self.key)["feedback"][0],
                "http://127.0.0.1:" + str(srv.server_port) + "/v1",
                "test-model",
                None,
            )
        finally:
            t.join(3)
            srv.server_close()
        state = self.db.state(self.key)
        self.assertEqual(state["feedback"][0]["state"], "resolved")
        self.assertEqual(
            state["deck"]["slides"]["p1"]["elements"]["title"]["color"], "#aabbcc"
        )
        with self.assertRaises(Conflict):
            self.put(self.cmd("reply", base=2, feedbackId=fid, reply="duplicate"))

    def test_failed_feedback_stays_recoverable(self):
        fid = self.put(
            self.cmd(
                "comment",
                context=dict(slide="p1", selection=[], step=0),
                message="请调整",
            )
        )["feedbackId"]
        self.put(self.cmd("retry_note", 1, feedbackId=fid, reply="连接中断，稍后重试"))
        self.assertEqual(self.db.state(self.key)["feedback"][0]["state"], "pending")
        self.put(self.cmd("clarify", 2, feedbackId=fid, reply="需要调整哪个对象？"))
        self.assertEqual(self.db.state(self.key)["feedback"][0]["state"], "needs_input")

    def test_legacy_and_asset_validation(self):
        with self.assertRaises(ValueError):
            read_html(self.db, "<h1>x</h1>", "unstructured.htmlppt")
        import struct

        data = b"\x89PNG\r\n\x1a\n" + b"0" * 8 + struct.pack(">II", 1600, 900)
        legacy = read_html(
            self.db,
            "<article><h2>物理</h2><pre>v=gt</pre></article>",
            "课件.html",
            {"001.png": data},
        )
        doc = self.db.state(legacy)["deck"]
        self.assertEqual(doc["height"], 540)
        self.assertEqual(doc["slides"]["p1"]["notes"], "v=gt")
        key = doc["slides"]["p1"]["reference"]
        with self.assertRaises(ValueError):
            read_html(
                self.db,
                offline(self.db, legacy).replace(
                    base64.b64encode(data).decode(), "YQ=="
                ),
                "new.html",
            )
        self.assertEqual(key, hashlib.sha256(data).hexdigest())

    def test_web_page_stays_one_slide_and_roundtrips_whole_source(self):
        html = "<!doctype html><title>演示</title><article><h2>一</h2></article><button>下一步</button>"
        key = read_html(self.db,html,"演示.html",reopen=True)
        self.assertEqual(key,read_html(self.db,html,"演示.html",reopen=True))
        pack = self.db.portable(key)
        deck = pack["deck"]
        self.assertEqual(deck["order"],["p1"])
        page = deck["slides"]["p1"]
        self.assertEqual(page["elements"],{})
        self.assertEqual(page["title"],"演示")
        self.assertEqual(base64.b64decode(pack["assets"][page["webPage"]].split(",",1)[1]).decode(),html)
        self.assertEqual(self.db.cover(key)["page"]["webPage"],page["webPage"])
        restored = read_html(self.db,offline(self.db,key),"网页副本.htmlppt")
        self.assertEqual(self.db.portable(restored),pack)
        # A neighbouring numbered image does not turn an ordinary article into a slide package.
        images = Path(self.tmp.name)/"images"
        images.mkdir()
        (images/"001.png").write_bytes(b"unrelated")
        article = "<article><h2>title</h2><pre>code</pre></article>"
        ordinary = read_html(self.db,article,"article.html",images)
        self.assertIn("webPage",self.db.state(ordinary)["deck"]["slides"]["p1"])
        with self.assertRaises(ValueError):
            read_html(self.db,"<script id='classpage-data'>broken</script>","damaged.html")


if __name__ == "__main__":
    unittest.main()
