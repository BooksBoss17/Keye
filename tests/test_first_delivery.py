"""First message handoff, notification safety, user draft integrity. No real clients."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from types import SimpleNamespace
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch, Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from deck import Conflict, blank, uid
from store import Store
import agent_inbox
import chat_delivery
import codex_notify as notify
import session_link as sl


class FirstDelivery(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.store = Store(Path(tmp.name)/"studio.sqlite")
        self.deck = self.store.create(blank("首次投递"))
        self.room = uid()
        self.ctx = {"slide":"p1","step":0,"selection":[]}

    def pair(self, host="WorkBuddy", verified=False):
        grant = sl.issue(self.store,self.deck,self.room,target=host,automatic=host=="Codex",
                         notify_host="workbuddy" if host=="WorkBuddy" else "")
        self.code = grant["code"]
        with patch.object(notify,"invoke",return_value="verified" if verified else "unavailable"):
            p = sl.pair(self.store,self.code,host,"测试聊天",
                        thread="cbd012fd-584b-4fec-9756-98e7c0fc8615" if verified else "")
        self.link,self.token = p["link"],p["credential"]
        return p

    def send(self, text="请检查附件", **args):
        return agent_inbox.submit(self.store,dict(deck=self.deck,room=self.room,channel="session:"+self.link,
            request=uid(),message=text,context=self.ctx,base=0,**args))["id"]

    def status(self):
        return sl.status(self.store,self.deck,self.room)

    def signal(self):
        return self.status()["link"]["delivery"]

    def expire(self):
        with self.store.db() as db:
            db.execute("UPDATE chat_delivery SET deadline=0 WHERE link=?",(self.link,))
            db.execute("UPDATE session_messages SET retry_at=0 WHERE link=?",(self.link,))

    def complete(self, text, fid):
        result=sl.receive(self.store,self.token,0)
        self.assertEqual((result["message"],result["feedbackId"],result["redelivery"]),(text,fid,False))
        sl.ack(self.store,self.token,fid)
        return sl.reply(self.store,self.token,fid,"已检查")

    def test_targeted_workbuddy_claims_queued_first_and_followup_before_window(self):
        p=self.pair()
        self.assertEqual(p["waitSeconds"],45)
        self.assertIn("timeout=45",p["next"])
        with patch.object(notify,"workbuddy") as helper:
            for n in range(2):
                self.assertEqual(self.signal()["mode"],"starting")
                task=self.send(str(n))
                notify.dispatch_one(self.store)
                answer=sl.receive(self.store,self.token,5)
                self.assertEqual(answer["feedbackId"],task)
                self.assertEqual(answer["message"],str(n))
                sl.ack(self.store,self.token,task)
                result=sl.reply(self.store,self.token,task,"已收到")
                self.assertIn("timeout=45",result["next"])
                self.assertEqual(sl.reply(self.store,self.token,task,"已收到"),result)
            helper.assert_not_called()
            self.assertEqual(len(self.status()["messages"]),2)

    def test_pending_wait_owns_head_across_editor_windows(self):
        self.pair()
        with ThreadPoolExecutor(max_workers=2) as pool, patch.object(notify,"workbuddy") as helper:
            wait=pool.submit(sl.receive,self.store,self.token,4)
            for _ in range(100):
                if self.signal()["mode"]=="listening":break
                time.sleep(.02)
            self.assertEqual(self.signal()["mode"],"listening")
            with self.assertRaises(Conflict):sl.receive(self.store,self.token,1)
            task=self.send()
            notify.dispatch_one(self.store)
            self.assertEqual(wait.result(5)["feedbackId"],task)
            helper.assert_not_called()

    def test_existing_window_binding_upgrades_on_reply_without_new_ticket(self):
        self.pair()
        with self.store.db() as db:
            db.execute("DELETE FROM chat_delivery WHERE link=?",(self.link,))
        task=self.send("首条")
        with patch.object(notify,"workbuddy",return_value="uncertain") as helper:
            notify.dispatch_one(self.store)
            self.assertEqual(self.signal()["reason"],"uncertain")
            self.assertIn("timeout=45",self.complete("首条",task)["next"])
            second=self.send("下一条")
            notify.dispatch_one(self.store)
            helper.assert_called_once()
            self.assertEqual(sl.receive(self.store,self.token,3)["feedbackId"],second)
            self.assertEqual(self.status()["link"]["id"],self.link)

    def test_existing_wait_prevents_notification_and_rejects_wrong_room(self):
        self.pair()
        with self.store.db() as db:
            db.execute("DELETE FROM chat_delivery WHERE link=?",(self.link,))
        with ThreadPoolExecutor(max_workers=1) as pool, patch.object(notify,"workbuddy") as helper:
            wait=pool.submit(sl.receive,self.store,self.token,4)
            for _ in range(100):
                if self.signal()["mode"]=="listening":break
                time.sleep(.02)
            self.assertEqual(self.signal()["mode"],"listening")
            with self.assertRaises(Conflict):notify.retry_notice(self.store,self.deck,uid(),self.link,uid())
            first=self.send("旧聊天")
            notify.dispatch_one(self.store)
            self.assertEqual(wait.result(5)["feedbackId"],first)
            helper.assert_not_called()

    def test_missing_dsh_plugin_can_receive_in_pairing_turn(self):
        data=self.pair("DSH")
        self.assertIn("keye_enable_delivery",data["next"])
        self.assertIn("timeout=45",data["next"])
        self.assertEqual(self.signal()["mode"],"starting")
        fid=self.send()
        self.assertEqual(sl.receive(self.store,self.token,3)["feedbackId"],fid)
        sl.ack(self.store,self.token,fid)
        self.assertIn("timeout=45",sl.reply(self.store,self.token,fid,"已收到")["next"])
        self.expire()
        self.assertEqual(self.signal()["mode"],"manual")

    def test_codex_without_shared_identity_shows_bounded_setup(self):
        info=self.pair("Codex")
        self.assertEqual(info["delivery"],"receive")
        self.assertEqual(self.signal()["mode"],"starting")
        self.expire()
        self.assertEqual(self.signal()["mode"],"waiting")
        fid=self.send()
        self.assertEqual(sl.receive(self.store,self.token,3)["feedbackId"],fid)

    def test_workbuddy_renews_visible_proof_for_followups_and_timeout(self):
        paired=self.pair()
        marker="可页已配对 #"+chat_delivery.window_marker(self.link)
        self.assertIn(marker,paired["next"])
        for n in range(2):
            task=self.send("留言 "+str(n))
            self.assertEqual(sl.receive(self.store,self.token,0)["feedbackId"],task)
            sl.ack(self.store,self.token,task)
            result=sl.reply(self.store,self.token,task,"正常回复")
            self.assertIn(marker,result["next"])
            self.assertNotIn("若聊天里还没有",result["next"])
            self.assertNotIn(self.token,result["next"])
            self.assertNotIn(marker,self.status()["messages"][0]["reply"])
        ended=sl.receive(self.store,self.token,1)
        self.assertEqual(ended["status"],"timeout")
        self.assertIn(marker,ended["next"])
        self.assertNotIn(self.code,ended["next"])
        self.assertNotIn(self.token,ended["next"])
        self.assertNotIn("若聊天里还没有",ended["next"])

    def test_workbuddy_first_timeout_releases_window_without_repairing(self):
        self.pair()
        self.assertEqual(sl.receive(self.store,self.token,1)["status"],"timeout")
        self.assertEqual(self.signal()["mode"],"notify")
        task=self.send()
        with patch.object(notify,"workbuddy",return_value="sent") as fn:
            notify.dispatch_one(self.store)
            self.assertEqual(fn.call_args.args[2],task)
        self.assertEqual(self.signal()["reason"],"sent")

    def test_stale_wait_is_not_treated_as_receiver(self):
        self.pair()
        with self.store.db() as db:
            db.execute("UPDATE chat_delivery SET waiter=?,reason='waiting',deadline=?,refreshed=? WHERE link=?",
                       (uid(),time.time()+30,time.time()-20,self.link))
        self.assertEqual(self.signal()["mode"],"notify")
        self.send()
        with patch.object(notify,"workbuddy",return_value="busy") as fn:
            notify.dispatch_one(self.store)
            fn.assert_called_once()
        self.assertEqual(self.signal()["reason"],"busy")

    def test_occluded_workbuddy_refreshes_only_once_and_keeps_the_same_message(self):
        self.pair()
        task=self.send()
        with patch.object(notify,"workbuddy",return_value="proof_missing") as fn:
            for _ in range(4):
                self.expire()
                notify.dispatch_one(self.store)
            self.assertEqual([c.args[0] for c in fn.call_args_list],["notify","refresh","notify","notify"])
            self.assertTrue(all(c.args[2]==task for c in fn.call_args_list))
            self.assertTrue(self.signal()["autoRetry"])
        self.complete("请检查附件",task)

    def test_refresh_diagnostic_cannot_become_delivery_or_second_activation(self):
        self.pair()
        task=self.send()
        with patch.object(notify,"workbuddy",side_effect=["proof_missing","refresh_no_pane","proof_missing"]) as fn:
            for _ in range(3):
                self.expire()
                notify.dispatch_one(self.store)
            self.assertEqual([c.args[0] for c in fn.call_args_list],["notify","refresh","notify"])
            self.assertEqual(self.signal()["stage"],"proof_missing")
        with self.store.db() as db:
            stages=db.execute("SELECT stage FROM chat_notice_attempts WHERE task=? ORDER BY seq",(task,)).fetchall()
            self.assertEqual([r["stage"] for r in stages],["proof_missing","refresh_no_pane","proof_missing"])
        self.complete("请检查附件",task)

    def test_recovery_revalidates_before_launch_and_before_send(self):
        with patch.object(notify.subprocess,"Popen") as child:
            self.assertEqual(notify.workbuddy("refresh","proof","message",confirm=lambda:False),"busy")
            child.assert_not_called()
        import io
        for allowed in (False,True):
            pipe=Mock()
            pipe.stdin=io.StringIO()
            pipe.stdout=io.StringIO("confirm\nsent\n")
            result=notify._prepared_delivery(pipe,lambda:allowed,refresh=True)
            self.assertEqual(result,"sent" if allowed else "busy")
            self.assertEqual(pipe.stdin.getvalue(),"refresh\n"+("deliver\n" if allowed else ""))

    def test_refresh_is_not_for_legacy_or_delayed_or_ambiguous_delivery(self):
        for wake in ("sent","uncertain","ready"):
            item={"host":"WorkBuddy","policy":"bridge","wake":wake,"failures":1}
            self.assertFalse(notify._refresh_once(None,item))
        self.pair()
        self.send()
        self.expire()
        with patch.object(notify,"workbuddy",return_value="proof_missing") as fn:
            notify.dispatch_one(self.store)
            with self.store.db() as db:
                db.execute("UPDATE chat_notice_attempts SET started=started-60")
            self.expire()
            notify.dispatch_one(self.store)
            self.assertEqual([c.args[0] for c in fn.call_args_list],["notify","notify"])

    def test_sharing_violation_retry_keeps_task_identity(self):
        self.pair()
        task=self.send()
        self.expire()
        with patch.object(notify,"workbuddy",side_effect=["locked","sent"]) as fn:
            notify.dispatch_one(self.store)
            self.assertEqual(self.signal()["stage"],"locked")
            self.assertEqual(self.signal()["reason"],"retrying")
            notify.dispatch_one(self.store)
            self.assertEqual(fn.call_count,1)
            self.expire()
            notify.dispatch_one(self.store)
            self.expire()
            notify.dispatch_one(self.store)
            self.assertEqual([c.args[2] for c in fn.call_args_list],[task,task])
        self.assertEqual(len(self.status()["messages"]),1)
        self.complete("请检查附件",task)

    def test_manual_receive_and_revocation_stop_retries(self):
        self.pair()
        task=self.send()
        self.expire()
        with patch.object(notify,"workbuddy",return_value="locked") as fn:
            notify.dispatch_one(self.store)
            self.complete("请检查附件",task)
            self.expire()
            notify.dispatch_one(self.store)
            fn.assert_called_once()
            self.send("第二条")
            self.expire()
            notify.dispatch_one(self.store)
            sl.disconnect(self.store,self.deck,self.room,self.link)
            self.expire()
            notify.dispatch_one(self.store)
            self.assertEqual(fn.call_count,2)

    def test_max_failures_rearm_the_same_head_only(self):
        self.pair()
        task=self.send()
        with patch.object(notify,"workbuddy",return_value="window_missing") as fn:
            for _ in range(chat_delivery.NOTICE_LIMIT+2):
                self.expire()
                notify.dispatch_one(self.store)
            self.assertEqual(fn.call_count,chat_delivery.NOTICE_LIMIT)
            self.assertEqual(self.signal()["reason"],"unavailable")
            for room,t in [(uid(),task),(self.room,uid())]:
                with self.assertRaises((ValueError,Conflict)):
                    notify.retry_notice(self.store,self.deck,room,self.link,t)
            notify.retry_notice(self.store,self.deck,self.room,self.link,task)
            with self.assertRaises(ValueError):
                notify.retry_notice(self.store,self.deck,self.room,self.link,task)
            fn.return_value="sent"
            notify.dispatch_one(self.store)
            self.assertEqual(self.signal()["reason"],"sent")
            self.assertEqual({c.args[2] for c in fn.call_args_list},{task})
        self.assertEqual(len(self.status()["messages"]),1)

    def test_unknown_commit_never_promotes_or_replays(self):
        self.pair()
        task=self.send()
        other=self.send("第二条")
        with patch.object(notify,"workbuddy",return_value="uncertain") as fn:
            for _ in range(3):
                self.expire()
                notify.dispatch_one(self.store)
            fn.assert_called_once()
            self.assertEqual(self.signal()["reason"],"uncertain")
            with self.assertRaises(ValueError):
                notify.retry_notice(self.store,self.deck,self.room,self.link,task)
            self.complete("请检查附件",task)
            notify.dispatch_one(self.store)
            fn.assert_called_once()
            self.complete("第二条",other)

    def test_verified_codex_sent_but_unclaimed_offers_manual_recovery(self):
        self.pair("Codex",verified=True)
        fid=self.send()
        with patch.object(notify,"invoke",return_value="sent") as rpc:
            notify.dispatch_one(self.store)
            with self.store.db() as db:
                db.execute("UPDATE chat_notices SET updated=0.1 WHERE task=?",(fid,))
            self.assertEqual(self.signal()["reason"],"delayed")
            with self.assertRaises(ValueError):
                notify.retry_notice(self.store,self.deck,self.room,self.link,fid)
            self.expire()
            notify.dispatch_one(self.store)
            rpc.assert_called_once()
            self.complete("请检查附件",fid)

    def test_process_never_started_or_failed_after_start_are_distinct(self):
        exe=Mock()
        exe.return_value.with_name.return_value.is_file.return_value=True
        with patch.object(notify,"Path",exe),patch.object(notify,"os",SimpleNamespace(name="fixture")), \
                patch.object(subprocess,"Popen") as spawn:
            err=PermissionError(13,"fixture")
            err.winerror=32
            spawn.side_effect=err
            self.assertEqual(notify.workbuddy("notify","digest","fixture"),"locked")
            spawn.side_effect=None
            child=spawn.return_value.__enter__.return_value
            child.communicate.side_effect=subprocess.TimeoutExpired("fixture",10)
            self.assertEqual(notify.workbuddy("notify","digest","fixture"),"uncertain")
            self.assertEqual(child.communicate.call_count,1)

    def test_generated_control_content_cannot_submit_or_interrupt(self):
        self.pair()
        first=self.send("保留的原任务")
        pair=("只把这份幻灯片绑定到当前 WorkBuddy 聊天。studio_session_pair，code="+self.code+
              "，host=WorkBuddy，studio_session_receive studio_session_ack studio_session_reply")
        receive=("请在这个已绑定的原聊天中使用原 credential 调用 classpage 的 studio_session_receive"
                 " studio_session_ack studio_session_reply")
        for text in (pair,receive,"示例.pdf"+pair,"示例.pdf"+receive):
            with self.assertRaisesRegex(ValueError,"提示词"):
                self.send(text,interrupt=first)
        self.assertEqual([m["id"] for m in self.status()["messages"]],[first])
        self.complete("保留的原任务",first)
        normal="示例.pdf 帮我讲讲 studio_session_pair 和 studio_session_receive 有什么区别"
        fid=self.send(normal)
        self.complete(normal,fid)
