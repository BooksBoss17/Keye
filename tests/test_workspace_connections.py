import json
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from deck import blank, uid
from session_link import disconnect, issue, pair
from store import Store
from workspace_connections import LEASE_SECONDS, overview, publish


class ConnectionOverviewTest(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.store = Store(Path(root.name) / "library.sqlite")
        self.peer = Store(self.store.path)
        self.a, self.b = (self.store.create(blank("同名演示")) for _ in range(2))
        for key in (self.a, self.b):
            path = Path(root.name) / key / "同名演示.htmlppt"
            path.parent.mkdir()
            path.touch()
            self.store.remember_disk_file(key, path, "导出文件")

    def test_agent_bindings_group_by_file_and_protect_credentials(self):
        room = uid()
        invite = issue(self.store, self.a, room)
        session = pair(self.peer, invite["code"], "Codex", "项目评审", "private-chat-id")
        waiting = issue(self.store, self.a, uid())
        publish(self.peer, "window-two", self.b, "本地模型")
        self.store.create(blank("未连接"))
        rows = {row["id"]: row for row in overview(self.peer)}
        self.assertEqual(set(rows), {self.a, self.b})
        self.assertEqual(rows[self.a]["title"], rows[self.b]["title"])
        self.assertNotEqual(rows[self.a]["path"], rows[self.b]["path"])
        self.assertEqual({item["state"] for item in rows[self.a]["connections"]}, {"bound", "pairing"})
        self.assertEqual(rows[self.b]["connections"], [dict(kind="api", state="enabled", host="API", label="本地模型")])
        public = json.dumps(rows)
        for private in (invite["code"], waiting["code"], session["credential"], "private-chat-id", room):
            self.assertNotIn(private, public)
        with patch("workspace_connections.time.time", return_value=waiting["expires"] + 1):
            self.assertEqual([link["state"] for link in overview(self.store)[0]["connections"]], ["bound"])
        disconnect(self.store, self.a, room, invite["link"])
        row = next(row for row in overview(self.peer) if row["id"] == self.a)
        self.assertEqual([link["state"] for link in row["connections"]], ["pairing"])

    def test_model_lifetimes_are_per_process(self):
        now = time.time()
        with patch("workspace_connections.time.time", return_value=now):
            publish(self.store, "window-one", self.a, "演示模型")
            publish(self.peer, "window-two", self.b, "另一个模型")
        with patch("workspace_connections.time.time", return_value=now + LEASE_SECONDS - 1):
            publish(self.peer, "window-two", self.b, "另一个模型", heartbeat=True)
        with patch("workspace_connections.time.time", return_value=now + LEASE_SECONDS):
            self.assertEqual([row["id"] for row in overview(self.store)], [self.b])
            publish(self.peer, "window-two", None, None)
            self.assertEqual(overview(self.store), [])
