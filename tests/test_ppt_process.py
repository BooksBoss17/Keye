"""Conversion, commit and recovery tests using real native import subprocesses."""
from contextlib import contextmanager
import hashlib
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from import_queue import ImportJob, ImportStore
import portable
import ppt_worker
import ppt_native
import save_as
import studio
from store import Store
from test_ppt_native import xml_sample
from test_ppt_schedule import Fixed


class NativeBatch(unittest.TestCase):
    def setUp(self):
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.base = Path(t.name).resolve()
        self.input = self.base / "source.pptx"
        xml_sample(self.input)
        self.initial = self.input.read_bytes()
        self.dest = self.base / "output"
        self.dest.mkdir()
        self.db = Store(self.base / "studio.sqlite")
        save_as.configure_conversion_folder(self.db, self.dest)
        self.server = studio.WorkspaceHTTPServer(("127.0.0.1", 0), studio.HTTP)
        self.addCleanup(self.server.server_close)
        self.server.store = self.db
        self.q = self.server.imports
        self.q.governor.meter = Fixed()

    def job(self, name, mode="open"):
        path = self.base / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(self.initial)
        return ImportJob(self.q, path, mode)

    def convert(self, jobs, expected=None):
        self.q.submit(jobs)
        worker = self.q.worker
        if worker:
            worker.join(25)
            self.assertFalse(worker.is_alive(), str(self.q.snapshot()))
        states = [j.state for j in jobs]
        self.assertEqual(states, expected or ["done"] * len(jobs), str(self.q.snapshot()))
        self.assertEqual(self.input.read_bytes(), self.initial)
        self.assertFalse(any(p.suffix != ".htmlppt" for p in self.dest.iterdir()))
        with self.db.db() as db:
            self.assertEqual(db.execute("PRAGMA quick_check").fetchone()[0], "ok")
            self.assertEqual(db.execute("SELECT count(*) FROM generated_outputs").fetchone()[0],
                             len(list(self.dest.glob("*.htmlppt"))))

    def test_file_output_names_and_reuse(self):
        jobs = [self.job(n, "convert") for n in ["x.pptx", "2/x.pptx", "x (2).pptx",
                                                "z.pptx", "u.pptx", "s.pptx", "d.pptx"]]
        used = []
        send = ppt_worker.NativeLane.prepare

        def track(lane, *a):
            result = send(lane, *a)
            self.assertIsNotNone(lane.child)
            used.append(lane.child)
            return result

        with patch.object(ppt_worker.NativeLane, "prepare", track):
            self.convert(jobs)
        self.assertEqual([Path(j.result["file"]).name for j in jobs[:3]],
                         ["x.htmlppt", "x (2).htmlppt", "x (2) (2).htmlppt"])
        self.assertEqual(Path(jobs[0].result["file"]).read_bytes(), Path(jobs[1].result["file"]).read_bytes())
        self.assertLess(len(set(used)), len(jobs))
        self.assertTrue(all(proc.poll() is not None for proc in used))
        self.assertFalse(self.db.library())

    def test_duplicate_sources_and_cache_do_not_launch_a_reader(self):
        a, b, c = (self.job(name) for name in ["one.pptx", "copy/one.pptx", "two.pptx"])
        self.convert([a, b, c])
        self.assertEqual(a.result, b.result)
        self.assertNotEqual(a.result["deck"], c.result["deck"])
        self.assertEqual(len(self.db.library()), 2)
        with patch.object(ppt_worker.NativeLane, "_start", side_effect=AssertionError("cache was ignored")), \
             patch.object(ppt_native, "assemble", side_effect=AssertionError("cache was ignored")):
            later = [self.job("one.pptx"), self.job("two.pptx")]
            self.convert(later)
        self.assertEqual(later[0].result, a.result)
        self.assertEqual(later[1].result, c.result)

    def test_damaged_file_does_not_poison_next(self):
        a, b, c = (self.job(name) for name in ["broken.pptx", "first.pptx", "second.pptx"])
        a.source.write_bytes(b"not a presentation")
        self.convert([a, b, c], ["failed", "done", "done"])
        self.assertEqual(len(self.db.library()), 2)

    def test_unavailable_process_falls_back_before_any_dispatch(self):
        jobs = [self.job(name) for name in ["a.ppt", "d.ppt", "e.ppt", "f.pptx"]]
        with patch.object(ppt_worker.NativeLane, "_start", side_effect=OSError("simulated process limit")):
            self.convert(jobs)
        self.assertFalse(self.q.processes)
        self.assertEqual(len(self.db.library()), len(jobs))

    def test_damaged_handoff_rejected_before_publishing(self):
        real = ppt_worker._restore
        def tamper(materials, digest):
            if materials.progress.source.name == "bad.ppt":
                (materials.root / "result.json").write_bytes(b"{}")
            return real(materials, digest)
        with patch.object(ppt_worker, "_restore", tamper):
            self.convert([self.job("bad.ppt"), self.job("other.ppt")], ["failed", "done"])
        self.assertEqual(len(self.db.library()), 1)
        self.assertFalse((self.dest / "bad.htmlppt").exists())

    def test_killed_process_is_contained_and_next_file_recovers(self):
        jobs = [self.job(n, "convert") for n in ["a.ppt", "b.ppt", "c.ppt"]]
        start = ppt_worker.NativeLane._start
        procs = []

        def stop_first(lane, job, root):
            start(lane, job, root)
            procs.append(lane.child)
            if job is jobs[0]:
                lane.child.kill()
                lane.child.wait(3)

        with patch.object(ppt_worker.NativeLane, "_start", stop_first):
            self.convert(jobs, ["failed", "done", "done"])
        self.assertTrue(all(child.poll() is not None for child in procs))
        self.assertFalse((self.dest / "a.htmlppt").exists())

    def test_cancel_while_waiting_for_commit(self):
        jobs = [self.job("a.ppt"), self.job("b.ppt")]
        self.q.writer.acquire()
        try:
            self.q.submit(jobs)
            until = time.monotonic() + 10
            while time.monotonic() < until and not all("等待保存" in j.detail for j in jobs):
                time.sleep(.03)
            self.assertTrue(all("等待保存" in j.detail for j in jobs), self.q.snapshot())
            self.q.change("cancel", [j.id for j in jobs])
            self.q.close()
        finally:
            self.q.writer.release()
        self.assertTrue(all(j.state == "cancelled" for j in jobs))
        self.assertFalse(self.db.library())
        self.assertFalse(list(self.dest.iterdir()))

    def test_upload_cannot_enable_directory_media(self):
        self.db.home_preferences({"pptLocalVideo": True})
        jobs = []
        for mode in ("open", "convert"):
            tmp = tempfile.TemporaryDirectory(dir=self.q.spool)
            path = Path(tmp.name) / (mode + ".pptx")
            path.write_bytes(self.initial)
            jobs.append(ImportJob(self.q, path, mode, upload=tmp, save_file=False))
        seen = []
        native = ppt_native.convert
        def record(*args, **kwargs):
            seen.append(kwargs["media_dir"])
            return native(*args, **kwargs)
        with patch.object(ppt_native, "convert", record):
            self.convert(jobs)
        self.assertEqual(seen, [None, None])
        self.assertTrue(all(not j.source.exists() for j in jobs))
        self.assertTrue(jobs[1].result["download"])

    def test_rollback_after_publication_has_no_orphans(self):
        job = self.job("transaction.pptx")
        with patch.object(ImportStore, "remember_source", side_effect=sqlite3.OperationalError("forced rollback")):
            self.convert([job], ["failed"])
        self.assertFalse(self.db.library())
        self.assertFalse(list(self.dest.iterdir()))

    def test_failed_database_commit_in_convert_only(self):
        job = self.job("rollback.pptx", "convert")
        real = self.db.db

        @contextmanager
        def fail():
            with real() as db:
                yield db
                if db.in_transaction and db.total_changes:
                    raise sqlite3.OperationalError("forced commit failure")

        with patch.object(self.db, "db", fail):
            self.convert([job], ["failed"])
        self.assertFalse(list(self.dest.iterdir()))

    def test_rollback_does_not_delete_modified_or_replaced_file(self):
        for kind in ("edited", "replaced", "collision"):
            with self.subTest(kind=kind), tempfile.TemporaryDirectory() as d:
                tmp = Path(d) / "new"
                path = Path(d) / "out.htmlppt"
                tmp.write_bytes(b"fresh")
                digest = hashlib.sha256(b"fresh").hexdigest()
                if kind == "collision":
                    path.write_bytes(b"owned")
                    with self.assertRaises(FileExistsError), save_as.ConversionOutput() as gate:
                        gate.publish(tmp, path, digest)
                    self.assertEqual(path.read_bytes(), b"owned")
                    continue
                with self.assertRaisesRegex(ValueError, "保留"), save_as.ConversionOutput() as gate:
                    gate.publish(tmp, path, digest)
                    stat = path.stat()
                    if kind == "edited":
                        path.write_bytes(b"saved")
                    else:
                        other = Path(d) / "other"
                        other.write_bytes(b"fresh")
                        os.replace(other, path)
                    os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns))
                    raise sqlite3.OperationalError("after rename")
                self.assertEqual(path.read_bytes(), b"saved" if kind == "edited" else b"fresh")

    def test_source_update_while_copying_is_rejected(self):
        src = self.base / "unstable.pptx"
        src.write_bytes(self.initial)
        class Changed:
            def __call__(self, percent, detail):
                pass
            def check(self):
                with src.open("ab") as f:
                    f.write(b"change")
        with self.assertRaisesRegex(ValueError, "发生变化"):
            portable.import_ppt(self.db, src, progress=Changed(), reopen=True)
        self.assertFalse(self.db.library())

    def test_cancellation_during_copy_never_starts_the_reader(self):
        from concurrent.futures import CancelledError
        class Cancel:
            def __call__(self, percent, detail):
                pass
            def check(self):
                raise CancelledError()
        with patch.object(ppt_native, "assemble") as reader, self.assertRaises(CancelledError):
            portable.import_ppt(self.db, self.input, progress=Cancel(), reopen=True)
        reader.assert_not_called()
        self.assertFalse(self.db.library())

    def test_parallel_save_output_matches_the_normal_native_writer(self):
        self.db.home_preferences({"pptMode": "parallel"})
        job = self.job("mixed.pptx")
        self.convert([job])
        target = Path(job.result["file"])
        key = job.result["deck"]
        from htmlppt import read_htmlppt, stream_htmlppt
        with target.open("rb") as f:
            self.assertEqual(read_htmlppt(f), self.db.portable(key))
        with self.db.db() as db:
            expected = stream_htmlppt(None, db, self.db.state(key)["deck"], key)
        self.assertEqual(hashlib.sha256(target.read_bytes()).hexdigest(), expected)

    def test_cancel_when_another_client_holds_the_library_write_lock(self):
        for mode in ("open", "convert"):
            with self.subTest(mode=mode):
                job = self.job(mode + "-blocked.pptx", mode)
                with self.db.db() as owner:
                    owner.execute("BEGIN IMMEDIATE")
                    self.q.submit([job])
                    end = time.monotonic() + 8
                    while time.monotonic() < end and job.percent < 93:
                        time.sleep(.03)
                    self.assertGreaterEqual(job.percent, 93, str(job.snapshot()))
                    time.sleep(.3)
                    self.q.change("cancel", [job.id])
                    worker = self.q.worker
                    if worker:
                        worker.join(1.8)
                    state_while_locked = job.state
                if worker:
                    worker.join(5)
                self.assertEqual(job.state, "cancelled")
                self.assertEqual(state_while_locked, "cancelled")
                self.assertFalse(self.db.library())
                self.assertFalse(list(self.dest.iterdir()))


    def test_external_writer_can_finish_without_losing_the_queued_job(self):
        for mode in ("open", "convert"):
            with self.subTest(mode=mode):
                job = self.job(mode + "-resume.pptx", mode)
                with self.db.db() as owner:
                    owner.execute("BEGIN IMMEDIATE")
                    self.q.submit([job])
                    end = time.monotonic() + 8
                    while time.monotonic() < end and "幻灯片库正忙" not in job.detail:
                        time.sleep(.03)
                    self.assertEqual(job.state, "running")
                    self.assertIn("幻灯片库正忙", job.detail)
                worker = self.q.worker
                if worker:
                    worker.join(8)
                self.assertEqual(job.state, "done", str(job.snapshot()))
                self.assertTrue(Path(job.result["file"]).is_file())
        self.assertEqual(len(self.db.library()), 1)
        self.assertEqual(len(list(self.dest.glob("*.htmlppt"))), 2)

    def test_auto_multi_file_cannot_use_one_process_forever(self):
        jobs = [self.job(str(i) + ".pptx", "open") for i in range(6)]
        procs = []
        prepare = ppt_worker.NativeLane.prepare
        def track(lane, *args):
            document = prepare(lane, *args)
            procs.append(lane.child)
            return document
        with patch.object(ppt_worker, "MAX_DOCUMENTS", 2), patch.object(ppt_worker.NativeLane, "prepare", track):
            self.convert(jobs)
        self.assertGreaterEqual(len(set(procs)), 3)
        self.assertLessEqual(max(procs.count(p) for p in procs), 2)
        self.assertTrue(all(p is not None and p.poll() is not None for p in procs))
