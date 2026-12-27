"""Deterministic import lifecycle tests. Only WPS rendering is substituted."""
import hashlib
import hmac
import io
import json
from pathlib import Path
import struct
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import save_as
import studio
from import_queue import ImportJob, ImportQueue, MAX_SIZE
from store import Store


class ImportTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.server = studio.WorkspaceHTTPServer(("127.0.0.1", 0), studio.HTTP)
        self.addCleanup(self.server.server_close)
        self.store = self.server.store = Store(self.root/"db.sqlite")
        self.queue = self.server.imports
        self.dest = self.root/"出口"
        self.dest.mkdir()
        save_as.configure_conversion_folder(self.store, self.dest)
        self.source = self.root/"练习.PPT"
        self.source.write_bytes(b"legacy")
        self.store.home_preferences({"pptEngine":"wps"})
        renderer = patch("portable._export_ppt", side_effect=self.layers)
        self.render = renderer.start()
        self.addCleanup(renderer.stop)

    def layers(self, copy, folder, progress, ppt_mode):
        progress(17, "第 1 / 1 页 · 渲染对象 1 / 1")
        png = b"\x89PNG\r\n\x1a\n" + struct.pack(">I4sII", 13, b"IHDR", 3840, 2160)
        (folder/"ref.png").write_bytes(png)
        page = dict(page=1, reference="ref.png", background="ref.png", transition=0,
                    elements=[], sequence=[])
        (folder/"deck.json").write_text(json.dumps(dict(width=960,height=540,slides=[page])), "utf8")

    def job(self, mode="open", source=None):
        return ImportJob(self.queue, source or self.source, mode)

    def wait(self):
        worker = self.queue.worker
        if worker:
            worker.join(10)
            self.assertFalse(worker.is_alive())
        return self.queue.snapshot()

    def assert_clean(self):
        self.assertEqual(list(self.dest.iterdir()), [])
        self.assertEqual(self.store.library(), [])
        with self.store.db() as db:
            for table in ("assets","opened_sources","file_changes","working_files","versions"):
                self.assertEqual(db.execute("SELECT count(*) FROM "+table).fetchone()[0],0,table)
        self.assertEqual(self.source.read_bytes(),b"legacy")

    def test_running_queued_and_newly_added_jobs(self):
        entered, resume = threading.Event(), threading.Event()
        def pause(copy, folder, progress, ppt_mode):
            self.layers(copy,folder,progress,ppt_mode)
            entered.set()
            resume.wait(4)
        self.render.side_effect = pause
        a,b,c = self.job(), self.job(), self.job()
        self.queue.submit([a,b])
        try:
            self.assertTrue(entered.wait(3))
            self.queue.submit([c])
            self.assertEqual([j["state"] for j in self.queue.snapshot()],["running","queued","queued"])
            self.assertEqual(a.percent,17)
            # An independent editor can write while WPS is working.
            self.store.workspace_options({"grid":False})
            self.queue.change("cancel",[b.id,a.id,b.id])
            self.queue.change("clear",[a.id,c.id])
            self.assertEqual((a.state,b.state,c.state),("cancelling","cancelled","queued"))
        finally:
            resume.set()
        self.assertEqual([j["state"] for j in self.wait()],["cancelled","cancelled","done"])
        self.assertEqual(self.render.call_count,2)
        self.assertEqual(len(self.store.library()),1)

    def test_cancel_at_99_rolls_back_database_assets_and_staged_file(self):
        publish = save_as.stream_htmlppt
        job = self.job()
        def race(*args, **kwargs):
            payload = publish(*args, **kwargs)
            self.assertEqual(job.percent,99)
            self.queue.change("cancel",[job.id])
            return payload
        with patch("save_as.stream_htmlppt", side_effect=race):
            self.queue.submit([job])
            self.wait()
        self.assertEqual(job.state,"cancelled",job.detail)
        self.assert_clean()

    def test_cancel_at_99_in_convert_only(self):
        job = self.job("convert")
        publish = studio.stream_htmlppt
        def race(*args, **kwargs):
            digest = publish(*args, **kwargs)
            self.queue.change("cancel",[job.id])
            return digest
        with patch("studio.stream_htmlppt",side_effect=race):
            self.queue.submit([job])
            self.wait()
        self.assertEqual(job.state,"cancelled",job.detail)
        self.assert_clean()

    def test_output_error_rolls_back_then_retries(self):
        job = self.job()
        with patch("save_as._publish",side_effect=OSError("disk")):
            self.queue.submit([job])
            self.wait()
        self.assertEqual(job.state,"failed")
        self.assert_clean()
        self.queue.submit([self.job(),self.job()])
        done = self.wait()[1:]
        self.assertEqual([j["state"] for j in done],["done","done"])
        self.assertEqual(done[0]["result"]["deck"], done[1]["result"]["deck"])
        self.assertEqual(len(list(self.dest.iterdir())),1)

    def test_completed_file_is_immutable_to_late_cancellation_and_clear(self):
        job = self.job()
        done = self.job("convert")
        self.queue.submit([job,done])
        self.wait()
        self.assertEqual((job.state,done.state),("done","done"))
        self.queue.change("cancel",[job.id,done.id])
        self.queue.change("clear",[job.id,done.id])
        self.assertFalse(self.queue.snapshot())
        self.assertEqual(len(self.store.library()),1)
        self.assertNotEqual(job.result["file"], done.result["file"])
        self.assertTrue(all(Path(j.result["file"]).is_file() for j in (job,done)))

    def send(self, files, body=b"", mode="open", secret=None, desktop=False):
        line = json.dumps(dict(mode=mode,files=files,desktop=desktop)).encode()+b"\n"
        return self.queue.receive(io.BytesIO(line+body),len(line)+len(body),secret)

    def test_authority_for_each_native_file(self):
        secret = "fixture"
        path = str(self.source)
        grant = hmac.new(secret.encode(), ("open-file\0"+path).encode(),hashlib.sha256).hexdigest()
        signed = dict(path=path,name=self.source.name,grant=grant)
        for malformed in [dict(signed,grant="no"),dict(signed,path=str(self.dest/self.source.name)),
                          dict(signed,name="different.ppt")]:
            with self.assertRaises(ValueError):
                self.send([signed,malformed],secret=secret)
            self.assertFalse(self.queue.snapshot())
        with self.assertRaises(ValueError):
            self.send([signed])
        self.send([signed],secret=secret)
        self.assertEqual(self.wait()[0]["state"],"done")

    def test_browser_upload_isolated_and_cleaned(self):
        html=b"<html><body>one</body></html>"
        files=[dict(name="a.html",size=len(html)),dict(name="b.PPT",size=6)]
        self.send(files,html+b"legacy",desktop=True)
        jobs=self.wait()
        self.assertEqual([j["state"] for j in jobs],["done","done"])
        self.assertEqual(len(self.store.library()),2)
        self.assertEqual(list(self.queue.spool.iterdir()),[])
        self.assertEqual(list(self.dest.iterdir()),[])
        self.send(files[1:],b"legacy",mode="convert")
        j=self.wait()[-1]
        self.assertTrue(j["result"]["download"])
        self.assertTrue((self.queue.spool/(j["id"]+".htmlppt")).exists())
        self.queue.change("clear",[j["id"]])
        self.assertEqual(list(self.queue.spool.iterdir()),[])

    def test_rejects_bad_names_oversize_incomplete_or_extra_bytes_without_enqueue(self):
        good = dict(name="1.ppt",size=1)
        for bad in [dict(name="../x.ppt",size=1),dict(name="x.txt",size=1),
                    dict(good,size=MAX_SIZE+1),dict(good,size=-1),dict(good,size=0)]:
            with self.assertRaises(ValueError):
                self.send([good,bad],b"12")
        with self.assertRaises(ValueError):
            self.send([good])
        self.assertEqual(list(self.queue.spool.iterdir()),[])
        self.assertFalse(self.queue.snapshot())

    def test_shutdown_cancels_and_does_not_run_waiting_files(self):
        entered = threading.Event()
        def wait_for_cancel(job):
            entered.set()
            for _ in range(80):
                job.check()
                threading.Event().wait(.01)
            raise TimeoutError
        queue=ImportQueue(wait_for_cancel,self.root)
        jobs=[ImportJob(queue,self.source,"open") for _ in range(3)]
        queue.submit(jobs)
        self.assertTrue(entered.wait(2))
        queue.close()
        self.assertFalse(queue.worker)
        self.assertTrue(all(j.state=="cancelled" for j in jobs))
        with self.assertRaises(ValueError):
            queue.submit([ImportJob(queue,self.source,"open")])
