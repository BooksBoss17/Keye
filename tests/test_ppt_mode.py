"""Library-scoped PPT preferences, queue semantics and real renderer launch parameters."""
import json
import os
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import portable
import studio
from deck import blank
from import_queue import ImportJob
from store import Store


class ImportModeTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name).resolve()
        self.store = Store(self.home / "studio.sqlite")
        self.source = self.home / "sample.PPT"
        self.source.write_bytes(b"source")

    def test_library_scope_default_existing_and_restore(self):
        with self.store.db() as db:
            db.execute("INSERT OR REPLACE INTO workspace_options VALUES ('home_list',1)")
        self.assertEqual(self.store.home_preferences(), {"list": True, "pptMode": "auto", "pptEngine": "native", "pptLocalVideo": False})
        self.store.home_preferences({"pptMode": "parallel"})
        other = Store(self.store.path)
        self.assertEqual(other.home_preferences({"list": False}), {"list": False, "pptMode": "parallel", "pptEngine": "native", "pptLocalVideo": False})
        self.assertEqual(Store(self.home / "another.sqlite").home_preferences()["pptMode"], "auto")
        other.home_preferences({"pptMode": "serial"})
        self.assertEqual(self.store.home_preferences(), {"list": False, "pptMode": "serial", "pptEngine": "native", "pptLocalVideo": False})
        self.assertNotIn("pptMode", self.store.workspace_options())
        with self.store.db() as db:
            db.execute("UPDATE workspace_options SET enabled=2 WHERE name='ppt_parallel'")
        self.assertEqual(self.store.home_preferences()["pptMode"], "serial")

        self.assertEqual(other.home_preferences({"pptMode": "auto"})["pptMode"], "auto")
        self.assertEqual(Store(self.store.path).home_preferences()["pptMode"], "auto")

    def test_reject_invalid_changes_atomically(self):
        self.store.home_preferences({"pptMode": "parallel"})
        for value in [None, False, 1, [], {}, "", "automatic", "Serial", "parallel "]:
            with self.subTest(value=value), self.assertRaises(ValueError):
                self.store.home_preferences({"list": True, "pptMode": value})
        with self.assertRaises(ValueError):
            self.store.home_preferences({"list": 0, "pptMode": "serial"})
        self.assertEqual(self.store.home_preferences(), {"list": False, "pptMode": "parallel", "pptEngine": "native", "pptLocalVideo": False})

    def test_no_changes_to_history_or_cached_deck(self):
        key = self.store.create(blank("原文稿"))
        before = self.store.state(key)
        self.store.home_preferences({"pptMode": "parallel"})
        self.assertEqual(self.store.state(key), before)
        self.assertNotIn("pptMode", json.dumps(self.store.portable(key)))
        self.store.home_preferences({"pptEngine":"wps"})
        with patch.object(portable, "_export_ppt") as render, patch.object(
            portable, "from_layers", side_effect=lambda store, *a, fingerprint, **kw:
                store.create(dict(blank("已导入"), pptImportVersion=2), fingerprint)
        ):
            first = portable.import_ppt(self.store, self.source, reopen=True)
            self.store.home_preferences({"pptMode": "serial"})
            self.assertEqual(portable.import_ppt(self.store, self.source, reopen=True), first)
        self.assertEqual(render.call_count, 1)
        self.assertEqual(render.call_args.args[-1], "parallel")

    def test_explicit_environment_is_per_file(self):
        with patch.dict(os.environ, ST_PPT_MODE="untrusted"), patch.object(
            portable, "_wps_host", return_value=Path("powershell.exe")
        ), patch.object(portable, "_run_wps") as launch:
            for mode in ("parallel", "serial"):
                portable._export_ppt(self.source, self.home, None, mode)
                self.assertEqual(launch.call_args.kwargs["env"]["ST_PPT_MODE"], mode)
                self.assertEqual(os.environ["ST_PPT_MODE"], "untrusted")

    def test_queue_resolves_each_job_and_convert_only_has_its_own_library(self):
        self.store.home_preferences({"pptEngine":"wps"})
        server = studio.WorkspaceHTTPServer(("127.0.0.1", 0), studio.HTTP)
        self.addCleanup(server.server_close)
        server.store = self.store
        queue = server.imports
        first = ImportJob(queue, self.source, "open")
        second = ImportJob(queue, self.source, "convert")
        seen = []
        started, resume = threading.Event(), threading.Event()
        def render(path, folder, progress, option):
            seen.append(option)
            if len(seen) == 1:
                started.set()
                if not resume.wait(8):
                    raise RuntimeError("test timeout")
                seen.append(option)
        def assemble(store, *args, fingerprint, **kwargs):
            return store.create(dict(blank("测试"), pptImportVersion=2), fingerprint)
        with patch.object(portable, "_export_ppt", side_effect=render), patch.object(
            portable, "from_layers", side_effect=assemble
        ):
            queue.submit([first, second])
            worker = queue.worker
            try:
                self.assertTrue(started.wait(5))
                self.assertEqual(second.state, "queued")
                self.store.home_preferences({"pptMode": "parallel"})
            finally:
                resume.set()
                worker.join(10)
        self.assertFalse(worker.is_alive())
        self.assertEqual([j.state for j in (first,second)], ["done", "done"], queue.snapshot())
        self.assertEqual(seen, ["serial", "serial", "parallel"])
        self.assertEqual(len(self.store.library()), 1)
        self.assertNotEqual(first.result["file"], second.result["file"])
        self.assertEqual(self.source.read_bytes(), b"source")

    def test_reject_unknown_renderer_before_wps(self):
        with patch.object(portable, "_run_wps") as launch, self.assertRaises(ValueError):
            portable.import_ppt(self.store, self.source, ppt_mode="arbitrary")
        launch.assert_not_called()


if __name__ == "__main__":
    unittest.main()
