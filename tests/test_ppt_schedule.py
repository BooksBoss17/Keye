"""Deterministic automatic import scheduling. No system-wide load or WPS required."""
from dataclasses import replace
from pathlib import Path
import sys
import tempfile
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from zipfile import ZIP_DEFLATED, ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from import_queue import ImportJob, ImportQueue
import ppt_schedule as ps
from ppt_schedule import Cost, GIB, MIB, Governor, Pressure


FAST = Pressure(16, .2, 20 * GIB, 18 * GIB, False, 30 * GIB)
AUTO = {"pptMode": "auto", "pptEngine": "native", "pptLocalVideo": False}


class Fixed:
    def __init__(self):
        self.reading = FAST

    def sample(self, now, roots):
        return self.reading


class Policies(unittest.TestCase):
    def test_ramp_drop_and_hysteresis(self):
        g = Governor()
        limit = lambda p, t: g.capacity(p, "convert", t)[0]
        self.assertEqual([limit(FAST, t) for t in [1, 1.6, 2.3, 3.5]], [2, 2, 3, 4])
        self.assertEqual(limit(replace(FAST, busy=.95), 4), 1)
        self.assertEqual(limit(FAST, 4.9), 1)
        self.assertEqual(limit(FAST, 5.3), 2)
        self.assertEqual(limit(FAST, 8), 4)
        self.assertEqual(g.capacity(FAST, "open", 10)[0], 2)
        self.assertEqual(limit(FAST, 12), 2)

    def test_low_resource_signals(self):
        for option in [dict(processors=2), dict(busy=.9), dict(busy=None), dict(available=2*GIB),
                       dict(commit=2*GIB), dict(disk=GIB), dict(limited=True),
                       dict(disk=None), dict(available=None), dict(commit=None)]:
            with self.subTest(option):
                g = Governor()
                p = replace(FAST, **option)
                self.assertEqual(g.capacity(p, "open", 0)[0], 1)
                self.assertEqual(g.capacity(p, "convert", 60)[0], 1)

    def test_memory_reservations_single_and_large_files(self):
        e = Cost(size=400*MIB, media=450*MIB, largest=225*MIB, legacy=1)
        g = Governor(meter=Fixed())
        g.meter.reading = replace(FAST, commit=4*GIB)
        self.assertTrue(g.admit("open", e, [], ())[0])
        self.assertFalse(g.admit("open", e, [e], ())[0])
        self.assertTrue(g.admit("open", Cost(), [Cost()], ())[0])
        g.meter.reading = replace(FAST, commit=300*MIB)
        self.assertIn("内存不足", g.admit("open", e, [], ())[1])
        g.meter.reading = replace(FAST, disk=50*MIB)
        self.assertIn("磁盘空间不足", g.admit("open", e, [], ())[1])
        g.meter.reading = Pressure()
        self.assertTrue(g.admit("convert", e, [], ())[0])
        self.assertFalse(g.admit("convert", Cost(), [Cost()], ())[0])

    def test_names_and_priority(self):
        def job(name, amount=0, skips=0, clips=0):
            return SimpleNamespace(family=ps.family(Path(name)), cost=Cost(amount, legacy=clips), skips=skips)
        a, b, c = job("A.ppt"), job("a (2).PPTX", 50), job("B.ppt", 100)
        d, e, big = job("D.ppt"), job("E.ppt", clips=2), job("Big.pptx", 300)
        self.assertEqual(a.family, b.family)
        self.assertEqual(ps.candidates([a, b, c], []), [a])
        self.assertEqual(ps.candidates([a, b, c, e], [d]), [e, c, a])
        self.assertEqual(ps.candidates([a, b, c, big], [a]), [big, c])
        self.assertEqual(ps.candidates([job("other.ppt", clips=1), c], [e]), [c])
        a.skips = ps.MAX_SKIPS
        self.assertEqual(ps.candidates([a, b, c, big], [d]), [a])

    def test_bounded_archive_hint_with_no_link_following(self):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "mislabelled.ppt"
            with ZipFile(p, "w", ZIP_DEFLATED) as z:
                z.writestr("ppt/media/a.emf", b"0"*70000)
                z.writestr("ppt/media/m.MP4", b"0"*25000)
                z.writestr("ppt/embeddings/oleObject1.bin", b"abc")
                z.writestr("ppt/slides/_rels/slide.xml.rels", b'<Target="file:///not-real/clip.WMV">')
                z.writestr("ppt/slides/_rels/big.rels", b"x"*100000 + b'.avi"')
            edge = ps.estimate(p)
            self.assertEqual((edge.objects, edge.clips, edge.legacy, edge.largest), (2, 1, 0, 70000))
            self.assertEqual(ps.estimate(p, True).legacy, 1)
            p.write_bytes(b"PK\x03\x04incomplete")
            self.assertTrue(ps.estimate(p).binary)
            self.assertEqual(ps.estimate(Path(tmp)/"missing").size, 0)


class QueuePolicies(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.prefs = AUTO.copy()
        self.release = threading.Event()
        self.started = []
        self.running = set()
        self.high = 0
        self.meter = Fixed()
        self.queue = ImportQueue(self.run_job, self.folder, preferences=lambda: self.prefs.copy())
        self.queue.governor = Governor(self.meter)
        self.addCleanup(self.queue.close)
        self.addCleanup(self.release.set)

    def jobs(self, *names, mode="open"):
        return [ImportJob(self.queue, self.folder / name, mode) for name in names]

    def run_job(self, j):
        with self.queue.lock:
            self.started.append((j.source.name, j.preferences and j.preferences.copy()))
            self.running.add(j.id)
            self.high = max(self.high, len(self.running))
        try:
            while not self.release.wait(.02):
                j.check()
            j.check()
            return {"deck": j.id}
        finally:
            with self.queue.lock:
                self.running.remove(j.id)

    def wait_for(self, fn):
        end = time.monotonic() + 5
        while time.monotonic() < end:
            if fn():
                return
            time.sleep(.01)
        self.fail(str(self.queue.snapshot()))

    def finish(self):
        self.release.set()
        self.wait_for(lambda: self.queue.worker is None)

    def test_cancel_separately_and_keep_submission_order(self):
        a, b, c, d = self.jobs("X.ppt", "x (2).pptx", "y.ppt", "z.ppt")
        jobs = [a, b, c, d]
        ids = self.queue.submit(jobs)
        self.wait_for(lambda: len(self.started) == 2)
        self.assertEqual([j.state for j in jobs], ["running", "queued", "running", "queued"])
        self.queue.change("cancel", [a.id, d.id])
        self.wait_for(lambda: b.state == "running")
        self.finish()
        self.assertEqual([j.state for j in jobs], ["cancelled", "done", "done", "cancelled"])
        self.assertEqual([j['id'] for j in self.queue.snapshot()], ids)
        self.assertEqual(self.high, 2)

    def test_cancellable_resource_wait_recovery_and_timeout(self):
        a, b = self.jobs("A.ppt", "B.ppt")
        self.meter.reading = replace(FAST, commit=32*MIB)
        self.queue.submit([a, b])
        self.wait_for(lambda: "内存不足" in a.detail)
        self.assertEqual(a.state, "queued")
        self.queue.change("cancel", [a.id])
        self.wait_for(lambda: "内存不足" in b.detail)
        self.meter.reading = FAST
        self.queue.wake.set()
        self.finish()
        self.assertEqual((a.state, b.state), ("cancelled", "done"))
        c, = self.jobs("space.ppt")
        self.meter.reading = replace(FAST, disk=100)
        with patch.object(ps, "PRESSURE_TIMEOUT", .02):
            self.queue.submit([c])
            self.finish()
        self.assertEqual(c.state, "failed")
        self.assertIn("磁盘", c.detail)

    def test_running_preferences_survive_manual_barrier(self):
        jobs = self.jobs("a.ppt", "b.ppt", "c.ppt", "d.ppt")
        self.queue.submit(jobs)
        self.wait_for(lambda: len(self.started) == 2)
        self.prefs["pptMode"] = "parallel"
        self.finish()
        self.assertEqual([j.preferences["pptMode"] for j in jobs], ["auto", "auto", "parallel", "parallel"])
        self.assertTrue(all(j.state == "done" for j in jobs))

    def test_pressure_drops_do_not_interrupt_inflight(self):
        a, b, c = self.jobs("a.ppt", "b.ppt", "c.ppt")
        self.queue.submit([a, b, c])
        self.wait_for(lambda: len(self.started) == 2)
        self.meter.reading = replace(FAST, busy=.99)
        self.queue.change("cancel", [b.id])
        self.wait_for(lambda: b.state == "cancelled" and self.queue.governor.ceiling == 1)
        self.assertEqual((a.state, c.state), ("running", "queued"))
        self.finish()
        self.assertEqual((a.state, c.state), ("done", "done"))

    def test_wps_manual_and_html_barriers(self):
        for choices in [{"pptMode": "serial"}, {"pptMode": "parallel"}, {"pptEngine": "wps"}]:
            self.started.clear()
            self.release.clear()
            self.prefs = dict(AUTO, **choices)
            a, b = self.jobs("x.pptx", "y.ppt")
            self.queue.submit([a, b])
            self.wait_for(lambda: len(self.started) == 1)
            self.assertEqual(b.state, "queued")
            self.finish()
        self.assertEqual(self.high, 1)
        self.prefs = AUTO.copy()
        self.started.clear()
        self.release.clear()
        a, b, c = self.jobs("a.ppt", "b.htmlppt", "c.ppt")
        self.queue.submit([a, b, c])
        self.wait_for(lambda: len(self.started) == 1)
        self.assertEqual((b.state, c.state), ("queued", "queued"))
        self.finish()
        self.assertEqual([x[0] for x in self.started], ["a.ppt", "b.htmlppt", "c.ppt"])
        self.assertEqual(self.high, 1)
