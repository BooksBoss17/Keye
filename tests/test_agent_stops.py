"""Targeted client stops, stale delivery, loss of acknowledgements and durable handoff."""
import concurrent.futures
import json
from pathlib import Path
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch, Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import agent_activity as live
import agent_inbox as queue
import agent_stops as stops
import codex_notify as notify
from deck import Conflict, blank, element, add_element, uid
import session_link as link
from store import Store
import workbuddy_turn


class StopTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.db = Store(self.root / "studio.sqlite")
        doc = blank("中断验证")
        add_element(doc["slides"]["p1"],element(text="初始"),"title")
        self.deck = self.db.create(doc)
        self.room = uid()
        self.thread = "936ed20f-a4f1-423e-949f-c6b7fb82386b"
        self.ctx = dict(slide="p1",selection=["title"])

    def bind(self, host="WorkBuddy"):
        ticket = link.issue(self.db,self.deck,self.room,notify_host="workbuddy" if host=="WorkBuddy" else "")
        pair = link.pair(self.db,ticket["code"],host,thread=self.thread)
        self.key, self.token = pair["link"],pair["credential"]
        self.channel = "session:" + self.key
        return pair

    def command(self, **values):
        return dict(deck=self.deck, room=self.room, channel=self.channel, request=uid(), **values)

    def send(self, word, **extra):
        return queue.submit(self.db,self.command(message=word,context=self.ctx,base=0,**extra))["id"]

    def view(self):
        return live.status(self.db,self.deck,self.room)["inbox"]

    def verify(self, head, waiting):
        state = self.view()
        self.assertEqual(state["head"], head)
        self.assertEqual([x["id"] for x in state["waiting"]],waiting)

    def resolve(self, a, action="confirm"):
        return stops.resolve(self.db,self.deck,self.room,self.key,a,action)

    def receive(self):
        return link.receive(self.db,self.token,0)

    def offered(self, outcome="sent"):
        a = self.send("旧指令")
        with patch.object(notify,"workbuddy",return_value=outcome):
            notify.dispatch_one(self.db)
        self.assertEqual(self.receive()["feedbackId"],a)
        return a

    def test_unclaimed_busy_does_not_interrupt_unrelated_turn(self):
        self.bind()
        a = self.send("未领取")
        with patch.object(notify,"workbuddy",return_value="busy"):
            notify.dispatch_one(self.db)
        b = self.send("替换",interrupt=a)
        with patch.object(notify,"stop_workbuddy") as target:
            stops.dispatch_one(self.db)
        target.assert_not_called()
        self.assertIsNone(self.view()["stop"])
        self.assertEqual(self.receive()["feedbackId"],b)

    def test_targeted_release_replay_order_and_late_rejection(self):
        self.bind()
        a = self.offered()
        q = self.send("更早排队")
        payload = self.command(message="优先",context=self.ctx,base=0,interrupt=a)
        first = queue.submit(self.db,payload)
        self.assertTrue(first["awaitingStop"])
        self.assertEqual(queue.submit(self.db,payload),first)
        b = first["id"]
        c = self.send("等待期间排队")
        self.verify(None,[b,q,c])
        self.assertEqual(self.receive()["status"],"interrupted")
        with self.assertRaisesRegex(Conflict,"打断"):
            link.ack(self.db,self.token,a)
        with self.assertRaisesRegex(Conflict,"打断"):
            link.reply(self.db,self.token,a,"迟到")
        with self.assertRaises(Conflict):
            self.send("重复点击",interrupt=a)
        with self.assertRaises(Conflict):
            self.resolve(a)
        with self.assertRaises(Conflict):
            queue.submit(self.db,self.command(action="promote",task=c))
        with patch.object(notify,"workbuddy") as notify_again:
            notify.dispatch_one(self.db)
            notify_again.assert_not_called()
        claim = stops._claim(self.db)
        self.assertEqual(claim["task"],a)
        self.assertEqual(claim["origin"],self.thread)
        self.assertEqual(claim["link"],self.key)
        self.assertIsNone(stops._claim(self.db))
        stops.receipt(self.db,a,"wrong","interrupted")
        self.verify(None,[b,q,c])
        stops.receipt(self.db,a,claim["lease"],"interrupted")
        self.verify(b,[q,c])
        self.assertEqual(self.view()["stop"]["phase"],"interrupted")
        self.assertIn(link.digest(a),notify.window_proofs(self.db,self.key,"proof"))
        self.assertEqual(self.receive()["feedbackId"],b)
        link.reply(self.db,self.token,b,"已处理")
        self.verify(q,[c])
        stops.receipt(self.db,a,claim["lease"],"ended")
        self.verify(q,[c])

    def test_ownership_change_revocation_and_lease_expiry_do_not_release(self):
        self.bind()
        a = self.offered()
        d = self.send("优先",interrupt=a)
        claim = stops._claim(self.db)
        with self.db.db() as db:
            db.execute("UPDATE client_stops SET deadline=0")
        stops.dispatch_one(self.db)
        self.assertEqual(self.view()["stop"]["phase"],"manual")
        with self.assertRaises(Conflict):
            stops.resolve(self.db,self.deck,uid(),self.key,a,"confirm")
        with self.assertRaises(Conflict):
            self.resolve(uid())
        self.db = Store(self.db.path)
        self.resolve(a,"retry")
        fresh = stops._claim(self.db)
        self.assertNotEqual(fresh["lease"],claim["lease"])
        stops.receipt(self.db,a,claim["lease"],"ended")
        self.verify(None,[d])
        link.disconnect(self.db,self.deck,self.room,self.key)
        stops.receipt(self.db,a,fresh["lease"],"interrupted")
        with self.db.db() as db:
            self.assertEqual(db.execute("SELECT phase FROM client_stops").fetchone()[0],"abandoned")
            self.assertFalse(db.execute("SELECT 1 FROM session_messages WHERE state!='cancelled'").fetchone())
        with self.assertRaises(ValueError):
            self.receive()

    def test_old_session_send_backlog_hidden_even_from_legacy_receiver(self):
        self.bind("Claude Code")
        a,b,c=[self.send(t) for t in ("旧","乙","丙")]
        self.receive()
        with self.db.db() as db:
            db.execute("UPDATE session_messages SET state='queued' WHERE id IN (?,?)",(b,c))
            db.execute("UPDATE agent_runs SET phase='queued' WHERE id IN (?,?)",(b,c))
        d=self.send("优先",interrupt=a)
        self.verify(None,[d,b,c])
        with self.db.db() as db:
            self.assertIsNone(db.execute("""SELECT id FROM session_messages
                WHERE link=? AND state IN ('queued','offered','received')""",(self.key,)).fetchone())
        self.resolve(a)
        self.verify(d,[b,c])
        self.assertEqual(self.receive()["feedbackId"],d)
        link.reply(self.db,self.token,d,"完成")
        self.verify(b,[c])

    def test_manual_gate_priority_removal_and_local_setting(self):
        self.bind("Claude Code")
        a,b,c = (self.send(x) for x in ("旧","乙","丙"))
        self.assertEqual(self.receive()["feedbackId"],a)
        link.ack(self.db,self.token,a)
        queue.submit(self.db,self.command(action="promote",task=c,interrupt=a))
        d=link.send(self.db,self.deck,self.room,self.key,uid(),"另一个窗口",0,self.ctx)["id"]
        self.verify(None,[c,b,d])
        queue.submit(self.db,self.command(action="remove",task=c))
        self.verify(None,[b,d])
        self.assertEqual(self.view()["stop"]["priority"],"")
        self.db.workspace_options({"allowAgentInterrupt":False})
        with self.assertRaises(ValueError):
            self.resolve(a,"retry")
        self.resolve(a)
        self.verify(b,[d])
        self.assertEqual(self.view()["stop"]["phase"],"confirmed")
        with self.assertRaises(Conflict):
            self.resolve(a)

    def test_failed_stop_is_not_success_and_retries_stay_scoped(self):
        self.bind()
        a = self.offered()
        b = self.send("新",interrupt=a)
        with patch.object(notify,"stop_workbuddy",return_value="unavailable"):
            stops.dispatch_one(self.db)
        self.verify(None,[b])
        self.assertEqual(self.view()["stop"]["phase"],"manual")
        self.resolve(a,"retry")
        with self.db.db() as db:
            db.execute("UPDATE session_links SET thread=? WHERE id=?",(uid(),self.key))
        with patch.object(notify,"stop_workbuddy") as target:
            stops.dispatch_one(self.db)
        target.assert_not_called()
        self.assertIn("不符",self.view()["stop"]["reason"])
        self.assertEqual(self.receive()["status"],"interrupted")
        self.resolve(a)
        self.verify(b,[])

    def test_concurrent_windows_stop_once_and_no_write_lock_held(self):
        self.bind()
        a = self.offered()
        link.ack(self.db,self.token,a)
        live.cancel(self.db,self.deck,self.room,a)
        started,released = threading.Event(),threading.Event()
        def stop(store,row):
            started.set()
            return "interrupted" if released.wait(3) else "uncertain"
        with patch.object(notify,"stop_workbuddy",side_effect=stop) as target:
            with concurrent.futures.ThreadPoolExecutor(4) as pool:
                futures=[pool.submit(stops.dispatch_one,self.db) for _ in range(4)]
                try:
                    self.assertTrue(started.wait(2))
                    b=self.send("等待中")
                    self.verify(None,[b])
                finally:
                    released.set()
                for future in futures:
                    future.result()
        self.assertEqual(target.call_count,1)
        self.verify(b,[])

    def test_unsent_in_flight_refusal_withdraws_without_touching_another_task(self):
        self.bind()
        a=self.send("待投递")
        def refuse(mode, *_):
            self.assertEqual(mode, "notify")
            self.b=self.send("改主意",interrupt=a)
            self.verify(None,[self.b])
            return "busy"
        with patch.object(notify,"workbuddy",side_effect=refuse):
            notify.dispatch_one(self.db)
        with patch.object(notify,"stop_workbuddy") as delivery:
            stops.dispatch_one(self.db)
            delivery.assert_not_called()
        self.verify(self.b,[])
        self.assertEqual(self.view()["stop"]["phase"],"withdrawn")

    def test_delayed_notification_is_bound_before_stopping(self):
        self.bind("Codex")
        with self.db.db() as db:
            db.execute("UPDATE session_links SET wake_endpoint=?",(notify.endpoint(),))
        a=self.send("先发")
        def controller(mode,thread,**kwargs):
            self.assertEqual(thread,self.thread)
            self.assertEqual(kwargs["task"],a)
            if mode=="notify":
                self.priority=self.send("替换",interrupt=a)
                self.assertIsNone(stops._claim(self.db))
                kwargs["receipt"]["turn"]="real-turn"
                return "sent"
            self.assertEqual((mode,kwargs["turn"]),("stop","real-turn"))
            return "interrupted"
        with patch.object(notify,"invoke",side_effect=controller) as call:
            notify.dispatch_one(self.db)
            stops.dispatch_one(self.db)
        self.assertEqual(call.call_count,2)
        self.verify(self.priority,[])

    def test_bound_stop_revalidates_original_selection(self):
        self.bind()
        a=self.offered()
        b=self.send("选择仍在",interrupt=a)
        self.db.transact(self.deck,dict(op="edit",base=0,actor="本人",request=uid(),edits=[
            {"path":["slides","p1","order"],"value":[]},
            {"path":["slides","p1","elements","title"],"remove":True}]))
        with patch.object(notify,"stop_workbuddy",return_value="ended"):
            stops.dispatch_one(self.db)
        self.verify(None,[])
        with self.db.db() as db:
            self.assertEqual(db.execute("SELECT state FROM session_messages WHERE id=?",(b,)).fetchone()[0],"needs_input")

    def test_workbuddy_exact_turn_draft_switch_and_end(self):
        self.bind()
        a=self.offered()
        self.send("新",interrupt=a)
        row=stops._claim(self.db)
        p=self.root/".workbuddy/projects/demo"/(self.thread+".jsonl")
        p.parent.mkdir(parents=True)
        message="可页有新留言（"+a+"）。请按本会话的绑定取件、确认并提交修改，完成后结束本轮。"
        def user(text,ts=None):
            return dict(type="message",role="user",sessionId=self.thread,timestamp=(ts or time.time())*1000,
                        content=[{"type":"input_text","text":"<user_query>"+text+"</user_query>"}])
        def write(*items):
            p.write_text("".join(json.dumps(item)+"\n" for item in items),encoding="utf8")
        def verify(fn):
            with patch.object(Path,"home",return_value=self.root):
                return workbuddy_turn.stop(self.db,row,fn)
        for sample in ([user("复制"+message)],[user(message,1)],[user(message),user("新话题")]):
            write(*sample)
            nope=Mock()
            self.assertEqual(verify(nope),"mismatch")
            nope.assert_not_called()
        write(user(message))
        def switch(check):
            write(user(message),user("改做别的"))
            return check()
        self.assertEqual(verify(switch),"mismatch")
        write(user(message))
        def click(check):
            self.assertEqual(check(),"running")
            write(user(message),dict(type="acp-terminal-state",stopReason="cancelled"))
            return "invoked"
        self.assertEqual(verify(click),"interrupted")
        write(user(message),dict(type="acp-terminal-state",stopReason="end_turn"))
        nope=Mock()
        self.assertEqual(verify(nope),"ended")
        nope.assert_not_called()

    def test_old_dsh_driver_and_orphaned_receipt_are_not_success(self):
        self.bind("DSH")
        with self.db.db() as db:
            db.execute("UPDATE session_links SET wake_endpoint=?",("dsh:"+uid(),))
        a=self.send("旧")
        self.receive()
        b=self.send("新",interrupt=a)
        with self.db.db() as db:
            db.execute("UPDATE client_stops SET deadline=0")
        stops.dispatch_one(self.db)
        self.verify(None,[b])
        self.assertEqual(self.view()["stop"]["phase"],"manual")
        self.resolve(a,"retry")
        with self.db.db() as db:
            db.execute("UPDATE client_stops SET phase='receipt',reason='interrupted' WHERE task=?",(a,))
        stops.dispatch_one(self.db)
        self.verify(b,[])


if __name__=="__main__":
    unittest.main()
