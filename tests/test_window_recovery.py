"""Simulate only the WorkBuddy window. SQLite, client receipt and queue are real."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import io
import sys
import tempfile
import time
import unittest
from unittest.mock import patch, Mock

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from deck import blank,uid
from store import Store
import chat_delivery as delivery
import codex_notify as notify
import session_link as sl


class WindowRecovery(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.store=Store(Path(tmp.name)/"studio.sqlite")
        self.deck=self.store.create(blank("窗口接收"))
        self.room=uid()
        invite=sl.issue(self.store,self.deck,self.room,notify_host="workbuddy",target="WorkBuddy")
        pair=sl.pair(self.store,invite["code"],"WorkBuddy","当前聊天")
        self.link=pair["link"]
        self.token=pair["credential"]
        self.code=invite["code"]
        self.assertIn(delivery.window_marker(self.link),pair["next"])
        self.expire()

    def expire(self):
        with self.store.db() as db:
            db.execute("UPDATE chat_delivery SET deadline=0")
            db.execute("UPDATE session_messages SET retry_at=0")
            db.execute("UPDATE chat_notices SET updated=0")

    def send(self):
        return sl.send(self.store,self.deck,self.room,self.link,uid(),"测试",0,
                       dict(slide="p1",selection=[]))["id"]

    def status(self):
        return sl.status(self.store,self.deck,self.room)

    def history(self,task):
        with self.store.db() as db:
            return [r[0] for r in db.execute(
                "SELECT stage FROM chat_notice_attempts WHERE task=? ORDER BY seq",(task,))]

    def receive(self,task,timeout=0):
        m=sl.receive(self.store,self.token,timeout)
        self.assertEqual(m["feedbackId"],task)
        self.assertFalse(m["redelivery"])
        sl.ack(self.store,self.token,task)
        self.assertIn("timeout=45",sl.reply(self.store,self.token,task,"收到")["next"])

    def test_minimized_then_covered_resumes_same_task_and_refreshes_only_once(self):
        first,second=self.send(),self.send()
        with patch.object(notify,"workbuddy",return_value="window_minimized") as fn:
            def attempt(outcome):
                fn.return_value=outcome
                self.expire()
                notify.dispatch_one(self.store)
                signal=self.status()["link"]["delivery"]
                self.assertEqual((signal["stage"],signal["task"]),(outcome,first))
                return fn.call_args.args[0]
            for _ in range(7):
                self.assertEqual(attempt("window_minimized"),"notify")
            with self.store.db() as db:
                db.execute("UPDATE chat_notice_attempts SET started=started-180")
            self.assertEqual(attempt("proof_missing"),"notify")
            self.assertEqual(attempt("proof_missing"),"refresh")
            for _ in range(26):
                self.assertEqual(attempt("window_minimized"),"notify")
            self.assertEqual(attempt("proof_missing"),"notify")
            self.assertEqual(attempt("sent"),"notify")
            self.assertEqual(sum(c.args[0]=="refresh" for c in fn.call_args_list),1)
            self.assertTrue(all(c.args[2]==first for c in fn.call_args_list))
        self.receive(first)
        with self.store.db() as db:
            self.assertIsNone(db.execute("SELECT task FROM chat_notice_refresh").fetchone())
        self.receive(second)

    def test_minimized_during_receipt_check_does_not_resend(self):
        task=self.send()
        with patch.object(notify,"workbuddy",side_effect=["sent","window_minimized","sent"]) as fn:
            for expected in ["sent","checking_receipt","followup_sent"]:
                self.expire()
                notify.dispatch_one(self.store)
                self.assertEqual(self.status()["link"]["delivery"]["stage"],expected)
            self.expire()
            notify.dispatch_one(self.store)
            self.assertEqual(fn.call_count,3)
            for c in fn.call_args_list[1:]:
                self.assertEqual(c.args[:3],("notify",sl.digest(task),task))
        self.receive(task)

    def test_two_bursts_then_resume_without_manual_reset(self):
        self.assertEqual(sl.receive(self.store,self.token,1)["status"],"timeout")
        first,second=self.send(),self.send()
        failures=["locked","proof_missing","launch_failed","window_missing"]*2
        with patch.object(notify,"workbuddy",side_effect=failures+["sent"]) as fn:
            for i in range(8):
                self.expire()
                notify.dispatch_one(self.store)
                signal=self.status()["link"]["delivery"]
                self.assertEqual(signal["task"],first)
                self.assertEqual(signal["stage"],failures[i])
                self.assertEqual(signal.get("autoRetry",False),i>=3)
                notify.dispatch_one(self.store)
                self.assertEqual(fn.call_count,i+1)
            self.expire()
            with ThreadPoolExecutor(max_workers=3) as pool:
                list(pool.map(notify.dispatch_one,[self.store]*3))
            self.assertEqual([c.args[2] for c in fn.call_args_list],[first]*9)
            self.assertEqual(self.history(first),failures+["sent"])
            self.receive(first)
            notify.dispatch_one(self.store)
            self.receive(second,2)
            self.assertEqual(fn.call_count,9)
            self.assertEqual(self.history(second),[])
            self.assertEqual([r['state'] for r in self.status()["messages"]],["resolved"]*2)

    def test_manual_retry_keeps_evidence_and_stops_on_uncertain(self):
        task=self.send()
        with patch.object(notify,"workbuddy",side_effect=["controls_missing"]*4+["uncertain"]) as fn:
            for i in range(4):
                self.expire()
                notify.dispatch_one(self.store)
            notify.retry_notice(self.store,self.deck,self.room,self.link,task)
            for i in range(4):
                self.expire()
                notify.dispatch_one(self.store)
            self.assertEqual(fn.call_count,5)
            self.assertEqual(self.history(task),["controls_missing"]*4+["manual_retry","uncertain"])
            self.assertNotIn("autoRetry",self.status()["link"]["delivery"])
            self.receive(task)

    def test_disconnect_during_window_lookup_cancels_input(self):
        task=self.send()
        def window(mode,proof,mid,label,grant):
            self.assertTrue(grant())
            self.assertEqual(mid,task)
            self.assertIn(sl.digest(delivery.window_marker(self.link)),proof.split(","))
            self.assertNotIn(self.code,proof)
            sl.disconnect(self.store,self.deck,self.room,self.link)
            self.assertFalse(grant())
            return "busy"
        with patch.object(notify,"workbuddy",side_effect=window) as fn:
            notify.dispatch_one(self.store)
            self.expire()
            notify.dispatch_one(self.store)
            fn.assert_called_once()

    def test_claim_during_window_lookup_cancels_input(self):
        task=self.send()
        def window(mode,proof,mid,label,grant):
            self.receive(task)
            self.assertFalse(grant())
            return "busy"
        with patch.object(notify,"workbuddy",side_effect=window):
            notify.dispatch_one(self.store)
        self.assertEqual(self.status()["messages"][0]["state"],"resolved")

    def test_history_bounded_and_no_untrusted_diagnostics(self):
        task=self.send()
        with patch.object(notify,"workbuddy",side_effect=["locked"]*25+["private response"]):
            for i in range(26):
                self.expire()
                notify.dispatch_one(self.store)
        self.assertEqual(self.history(task),["locked"]*23+["uncertain"])
        with self.store.db() as db:
            db.execute("DELETE FROM session_messages WHERE id=?",(task,))
        self.assertFalse(self.history(task))

    def test_no_input_until_confirm_and_no_retry_on_lost_reply(self):
        for output,allow,stage,expected in [
            ("",True,"preflight_failed","prepare\n"),
            ("proof_missing\n",True,"proof_missing","prepare\n"),
            ("confirm\n",False,"busy","prepare\n"),
            ("confirm\n",True,"uncertain","prepare\ndeliver\n"),
            ("confirm\nsent\n",True,"sent","prepare\ndeliver\n")
        ]:
            child=Mock(stdin=io.StringIO(),stdout=io.StringIO(output))
            self.assertEqual(notify._prepared_delivery(child,lambda:allow),stage)
            self.assertEqual(child.stdin.getvalue(),expected)


    def age(self):
        with self.store.db() as db:
            db.execute("UPDATE session_messages SET retry_at=0")
            db.execute("UPDATE chat_notices SET updated=updated-90")

    def test_unclaimed_invoke_checks_exact_notice_only_once(self):
        task=self.send()
        with patch.object(notify,"workbuddy",side_effect=["sent","busy","sent"]) as helper:
            notify.dispatch_one(self.store)
            with self.store.db() as db:
                db.execute("UPDATE session_messages SET retry_at=0")
            notify.dispatch_one(self.store)
            self.assertEqual(helper.call_count,1)
            self.age()
            self.assertEqual(self.status()["link"]["delivery"]["reason"],"checking_receipt")
            notify.dispatch_one(self.store)
            self.assertEqual(helper.call_args.args[:4],("notify",sl.digest(task),task,""))
            self.assertEqual(self.status()["link"]["delivery"]["reason"],"checking_receipt")
            for _ in range(4):
                self.age()
                notify.dispatch_one(self.store)
            self.assertEqual(helper.call_count,3)
            self.assertEqual(self.history(task),["sent","followup_busy","followup_sent"])
            self.receive(task)
            self.assertEqual(len(self.status()["messages"]),1)

    def test_late_claim_cancels_window_recovery(self):
        task=self.send()
        with patch.object(notify,"workbuddy",return_value="sent"):
            notify.dispatch_one(self.store)
        self.age()
        def take(mode,proof,mid,label,confirm):
            self.receive(task)
            self.assertFalse(confirm())
            return "busy"
        with patch.object(notify,"workbuddy",side_effect=take)as helper:
            notify.dispatch_one(self.store)
            self.age()
            notify.dispatch_one(self.store)
            helper.assert_called_once()
        self.assertEqual(self.status()["messages"][0]["state"],"resolved")

    def test_uncertain_followup_is_never_replayed(self):
        self.send()
        with patch.object(notify,"workbuddy",side_effect=["sent","uncertain"]) as helper:
            for _ in range(6):
                self.age()
                notify.dispatch_one(self.store)
            self.assertEqual(helper.call_count,2)
            self.assertEqual(self.status()["link"]["delivery"]["reason"],"uncertain")

    def test_idle_probe_scope_and_grant(self):
        probe=notify.WindowProbe()
        try:
            command=["notify","proof","id","label"]
            child=Mock(stdin=io.StringIO(),stdout=io.StringIO("busy_wait\nconfirm\nsent\n"))
            child.poll.return_value=None
            self.assertEqual(notify._prepared_delivery(child,lambda:False,True),"busy_wait")
            probe.keep(command,child)
            self.assertIs(probe.take(command),child)
            self.assertEqual(notify._prepared_delivery(child,lambda:True,True),"sent")
            self.assertEqual(child.stdin.getvalue(),"probe\nprobe\ndeliver\n")
        finally:
            probe.close()

if __name__=="__main__":
    unittest.main()
