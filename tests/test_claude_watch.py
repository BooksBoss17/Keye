"""Lease, routing and recovery tests for the existing-chat Claude Monitor."""
import concurrent.futures
import io
import json
from pathlib import Path
import shlex
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from deck import blank, uid
from store import Store
import chat_delivery as delivery
import claude_watch as watcher
import session_link as sl


class WatchTest(unittest.TestCase):
    def setUp(self):
        home = tempfile.TemporaryDirectory()
        self.addCleanup(home.cleanup)
        self.db = Store(Path(home.name)/"中文 test ' $x"/"studio.sqlite")
        self.deck = self.db.create(blank("通知"))
        self.room = uid()
        ticket = sl.issue(self.db, self.deck, self.room, target="Claude Code")
        self.pair = sl.pair(self.db, ticket["code"], "Claude Code")
        self.link = self.pair["link"]
        self.token = self.pair["credential"]
        self.key = shlex.split(self.pair["monitor"]["command"])[-1]

    def send(self, text):
        return sl.send(self.db, self.deck, self.room, self.link, uid(), text, 0,
                       dict(slide="p1", selection=[]))["id"]

    def status(self):
        return sl.status(self.db, self.deck, self.room)["link"]["delivery"]

    def test_ticket_is_not_a_credential_and_cannot_watch_other_rooms(self):
        command = self.pair["monitor"]["command"]
        self.assertIn("-I", shlex.split(command))
        self.assertEqual(shlex.split(command)[-3], self.db.path.resolve().as_posix())
        self.assertNotIn(self.token, command)
        self.assertNotIn(self.key, json.dumps(sl.status(self.db,self.deck,self.room)))
        with self.assertRaises(ValueError):
            sl.receive(self.db,self.key,0)
        second = sl.pair(self.db,sl.issue(self.db,self.deck,uid())["code"],"Claude Code")
        with self.db.db() as db:
            self.assertFalse(watcher.attach(db,second["link"],self.key,uid()))
            self.assertFalse(watcher.attach(db,self.link,"x",uid()))
            self.assertTrue(watcher.attach(db,self.link,self.key,"first"))
            self.assertFalse(watcher.attach(db,self.link,self.key,"another"))
        self.assertEqual(self.status()["mode"],"monitor")

    def test_old_pair_and_queued_message_recover_without_repairing(self):
        first = self.send("one")
        m = sl.receive(self.db,self.token,0)
        self.assertEqual(m["feedbackId"],first)
        self.assertEqual(m["monitor"],self.pair["monitor"])
        self.assertIn("KEYE_MESSAGE",m["monitorHelp"])
        with self.db.db() as db:
            self.assertTrue(watcher.attach(db,self.link,self.key,"first"))
            self.assertIsNone(watcher.head(db,self.link))
        sl.ack(self.db,self.token,first)
        self.assertIn("Monitor",sl.reply(self.db,self.token,first,"ok")["next"])
        self.assertNotIn("monitor",sl.receive(self.db,self.token,0))

    def test_dead_source_and_late_cleanup_never_replace_new_lease(self):
        with self.db.db() as db:
            watcher.attach(db,self.link,self.key,"old")
            db.execute("UPDATE chat_delivery SET refreshed=0 WHERE link=?",(self.link,))
        self.assertEqual(self.status()["mode"],"manual")
        with self.db.db() as db:
            self.assertTrue(watcher.attach(db,self.link,self.key,"new"))
            watcher.detach(db,self.link,"old")
        self.assertEqual(self.status()["mode"],"monitor")
        delivery.set_policy(self.db,self.deck,self.room,self.link,False)
        self.assertEqual(self.status()["reason"],"paused")
        with self.db.db() as db:
            self.assertFalse(watcher.attach(db,self.link,self.key,"old"))
        delivery.set_policy(self.db,self.deck,self.room,self.link,True)
        self.assertIn("monitor",sl.receive(self.db,self.token,0))

    def test_single_notice_per_queued_head_and_disconnect(self):
        lines = []
        def listen():
            with self.db.db() as db:
                watcher.watch(db,self.link,self.key)
        def until(f):
            for _ in range(200):
                if f():return
                time.sleep(.01)
            self.fail(str(lines))
        with patch.object(watcher,"CHECK",.01),patch.object(watcher,"BEAT",.05),\
              patch.object(watcher,"NOTICE_GRACE",.1),\
              patch.object(watcher,"print",lambda text,**kw:lines.append(text),create=True),\
              concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
            running = pool.submit(listen)
            try:
                until(lambda:self.status()["mode"]=="monitor")
                one = self.send("one")
                two = self.send("two")
                until(lambda:self.status().get("reason")=="delayed")
                self.assertEqual(lines,["KEYE_MESSAGE #"+self.link[:6].upper()])
                self.assertEqual(sl.receive(self.db,self.token,0)["feedbackId"],one)
                sl.ack(self.db,self.token,one)
                time.sleep(.12)
                self.assertEqual(len(lines),1)
                sl.reply(self.db,self.token,one,"first")
                until(lambda:len(lines)==2)
                self.assertEqual(sl.receive(self.db,self.token,0)["feedbackId"],two)
                sl.ack(self.db,self.token,two)
                sl.reply(self.db,self.token,two,"second")
                until(lambda:self.status()["mode"]=="monitor")
            finally:
                sl.disconnect(self.db,self.deck,self.room,self.link)
            running.result(2)
        self.assertEqual(lines,["KEYE_MESSAGE #"+self.link[:6].upper()]*2)

    def test_renewal_releases_lease_but_user_stop_cannot_rearm_it(self):
        with self.db.db() as db:
            with patch.object(watcher,"RENEW",0),patch.object(watcher,"BEAT",0),\
                 patch.object(watcher,"print",create=True) as output:
                watcher.watch(db,self.link,self.key)
                output.assert_called_once_with("KEYE_RENEW #"+self.link[:6].upper(),flush=True)
            self.assertTrue(watcher.attach(db,self.link,self.key,"renewed"))
        sl.disconnect(self.db,self.deck,self.room,self.link)
        with self.db.db() as db:
            self.assertFalse(watcher.attach(db,self.link,self.key,"stale"))

    def test_missing_monitor_has_bounded_fallback(self):
        self.assertEqual(self.status()["mode"],"manual")
        first=self.send("hello")
        self.assertEqual(sl.receive(self.db,self.token,1)["feedbackId"], first)
        sl.ack(self.db,self.token,first)
        self.assertIn("timeout=45",sl.reply(self.db,self.token,first,"answer")["next"])
        self.assertEqual(sl.receive(self.db,self.token,1)["status"],"timeout")
        self.assertEqual(self.status()["mode"],"manual")

    def test_monitor_startup_can_claim_queued_message_before_first_event(self):
        self.assertEqual(self.status()["reason"],"awaiting_monitor")
        first=self.send("queued while waiting for authorization")
        with self.db.db() as db:
            self.assertTrue(watcher.attach(db,self.link,self.key,"authorised"))
            self.assertEqual(watcher.head(db,self.link),first)
        self.assertEqual(self.status()["mode"],"monitor")
        self.assertEqual(sl.receive(self.db,self.token,0)["feedbackId"],first)
        sl.ack(self.db,self.token,first)
        sl.reply(self.db,self.token,first,"ok")
        with self.db.db()as db:
            self.assertIsNone(watcher.head(db,self.link))

    def test_one_extra_signal_for_dropped_notification_never_for_claimed_head(self):
        events=[]
        task=self.send("late")
        def listen():
            with self.db.db() as db:
                watcher.watch(db,self.link,self.key)
        with patch.object(watcher,"CHECK",.01),patch.object(watcher,"BEAT",.02),\
             patch.object(watcher,"RECHECK",.11),patch.object(watcher,"print",lambda s,**kw:events.append(s),create=True),\
             concurrent.futures.ThreadPoolExecutor(max_workers=1)as pool:
            work=pool.submit(listen)
            try:
                for _ in range(200):
                    if len(events)>=2:break
                    time.sleep(.01)
                time.sleep(.25)
                self.assertEqual(events,["KEYE_MESSAGE #"+self.link[:6].upper()]*2)
                self.assertEqual(sl.receive(self.db,self.token,0)["feedbackId"],task)
                sl.ack(self.db,self.token,task)
                time.sleep(.2)
                self.assertEqual(len(events),2)
            finally:
                sl.disconnect(self.db,self.deck,self.room,self.link)
            work.result(timeout=3)
