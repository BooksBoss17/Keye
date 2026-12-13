"""Scoped auto-negotiation and live receive. No real client is contacted."""
from pathlib import Path
import concurrent.futures, json, sys, tempfile, threading, time, unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import session_link as sl
import agent_activity
import chat_delivery
import codex_notify
import mcp_stdio
from deck import blank, Conflict, uid
from store import Store


class ChatDeliveryTests(unittest.TestCase):
    def setUp(self):
        home=tempfile.TemporaryDirectory()
        self.addCleanup(home.cleanup)
        self.store=Store(Path(home.name)/'test.sqlite')
        self.deck=self.store.create(blank("协作"))
        self.room=uid()
        self.thread="084bca7e-6b44-40a3-8267-74666413362b"
        self.pool=concurrent.futures.ThreadPoolExecutor(max_workers=3)
        self.addCleanup(self.pool.shutdown)
        self.stop=threading.Event()
        self.addCleanup(self.stop.set)

    def bind(self,verified="unavailable",thread=True):
        ticket=sl.issue(self.store,self.deck,self.room,target="Codex",automatic=True)
        with patch.object(codex_notify,"invoke",return_value=verified) as verifier:
            data=sl.pair(self.store,ticket["code"],"Codex",thread=self.thread if thread else "")
            if thread:
                verifier.assert_called_once_with("verify",self.thread,sl.digest(ticket["code"]))
            else:
                verifier.assert_not_called()
        self.link=data['link']
        self.token=data['credential']
        return data

    def status(self):
        return sl.status(self.store,self.deck,self.room)

    def send(self,text):
        return sl.send(self.store,self.deck,self.room,self.link,uid(),text,0,dict(slide="p1",selection=[]))['id']

    def listen(self,timeout=5):
        future=self.pool.submit(sl.receive,self.store,self.token,timeout,self.stop)
        limit=time.monotonic()+3
        while time.monotonic()<limit:
            if self.status()['link']['delivery']['mode']=='listening':
                return future
            if future.done():self.fail(str(future.exception()))
            time.sleep(.025)
        self.fail("not listening")

    def test_verified_same_thread_no_auto_empty_turn(self):
        self.assertEqual(self.bind("verified")["delivery"],"notify")
        self.assertEqual(self.status()["link"]["delivery"]["mode"],"notify")
        with patch.object(codex_notify,"invoke",return_value="sent") as invoke:
            codex_notify.dispatch_one(self.store)
            invoke.assert_not_called()
            task=self.send("原聊天")
            codex_notify.dispatch_one(self.store)
            codex_notify.dispatch_one(self.store)
            invoke.assert_called_once()
            self.assertEqual(invoke.call_args.args,("notify",self.thread))
            self.assertEqual(invoke.call_args.kwargs["task"],task)
        with patch.object(codex_notify,"endpoint",return_value=uid()):
            self.assertEqual(self.status()['link']['delivery']['mode'],'manual')

    def test_no_identity_no_shared_wakeup_and_three_continuations(self):
        data=self.bind(thread=False)
        self.assertEqual(data['delivery'],'receive')
        self.assertEqual(data['waitSeconds'],45)
        for i in range(3):
            old=self.status()['marker']
            waiter=self.listen()
            self.assertNotEqual(self.status()['marker'],old)
            task=self.send(f"用户问题{i}")
            r=waiter.result(timeout=3)
            self.assertEqual((r["status"],r["feedbackId"]),("message",task))
            self.assertIn("完整",r["next"])
            sl.ack(self.store,self.token,task)
            text=("## 回答\n\n- 列表 **加粗**\n\n公式 $E=mc^2$\n"*35)+str(i)
            replied=sl.reply(self.store,self.token,task,text)
            self.assertIn("完整",replied["next"])
            self.assertIn("timeout=45",replied["next"])
            self.assertEqual(replied,sl.reply(self.store,self.token,task,text))
            self.assertEqual(self.status()["messages"][0]["reply"],text)
        self.assertEqual(len(self.status()["messages"]),3)
        self.assertNotIn(self.token,json.dumps(self.status()))
        self.assertEqual(self.store.state(self.deck)['revision'],0)

    def test_one_receiver_and_explicit_pause_preserves_pending_message(self):
        self.bind()
        waiter=self.listen()
        with self.assertRaises(Conflict):sl.receive(self.store,self.token,1)
        with self.assertRaises(Conflict):chat_delivery.set_policy(self.store,self.deck,uid(),self.link,False)
        chat_delivery.set_policy(self.store,self.deck,self.room,self.link,False)
        a=self.send("保留")
        self.assertEqual(waiter.result(3)['status'],"cancelled")
        self.assertEqual(self.status()["messages"][0]["state"],"queued")
        self.assertEqual(self.status()['link']['delivery']['mode'],'manual')
        self.assertEqual(sl.receive(self.store,self.token,0)['feedbackId'],a)
        self.assertNotIn("timeout=45",sl.reply(self.store,self.token,a,"完整答复")["next"])

    def test_timeout_or_transport_cancel_never_restarts_listener(self):
        self.bind()
        self.assertEqual(self.listen(1).result(4)['status'],'timeout')
        self.assertEqual(self.status()['link']['delivery']['mode'],'waiting')
        waiter=self.listen()
        self.stop.set()
        self.assertEqual(waiter.result(3)['status'],'cancelled')
        self.send("保存一份")
        with patch.object(codex_notify,"invoke") as notify:
            codex_notify.dispatch_one(self.store)
            notify.assert_not_called()
        self.assertEqual(self.status()['messages'][0]['state'],'queued')

    def test_revoked_binding_cannot_reclaim_or_read_new_chat(self):
        self.bind()
        waiting=self.listen()
        sl.disconnect(self.store,self.deck,self.room,self.link)
        self.bind()
        created=self.send("新会话")
        with self.assertRaises(ValueError):waiting.result(3)
        self.assertEqual(sl.receive(self.store,self.token,0)['feedbackId'],created)

    def test_expired_lease_and_request_replacement(self):
        self.bind()
        old=self.listen()
        with self.store.db() as db:
            db.execute("UPDATE chat_delivery SET refreshed=0")
        self.assertEqual(self.status()['link']['delivery']['mode'],'waiting')
        fresh=self.listen()
        self.assertEqual(old.result(3)['status'],'cancelled')
        self.assertEqual(self.status()['link']['delivery']['mode'],'listening')
        self.assertEqual(self.send("只领一次"),fresh.result(3)['feedbackId'])

    def test_extended_wait_only_explicit_managed_service(self):
        with self.assertRaises(ValueError):sl.receive(self.store,"bad",600)
        with patch.object(chat_delivery,"MAX_WAIT",600):
            tools={i['name']:i for i in mcp_stdio.transport_tools()}
            self.assertEqual(tools["studio_session_receive"]["inputSchema"]["properties"]["timeout"]["maximum"],600)
            self.assertEqual(self.bind()["waitSeconds"],600)
            waiter=self.listen(600)
            self.assertEqual(self.send("长接收"),waiter.result(4)["feedbackId"])
        self.assertEqual(mcp_stdio.TOOLS['session_receive'][1]['properties']['timeout']['maximum'],45)

    def test_legacy_manual_does_not_change_and_can_opt_in(self):
        ticket=sl.issue(self.store,self.deck,self.room)
        pair=sl.pair(self.store,ticket['code'],'Codex',thread=self.thread)
        self.link,self.token=pair['link'],pair['credential']
        self.assertEqual(self.status()['link']['delivery']['mode'],'manual')
        chat_delivery.set_policy(self.store,self.deck,self.room,self.link,True)
        waiter=self.listen()
        self.assertEqual(self.send("已接上"),waiter.result(3)['feedbackId'])

    def test_pause_also_cancels_delayed_continuation_but_allows_manual_receipt(self):
        with patch.object(chat_delivery,"MAX_WAIT",600):
            self.bind()
            old=self.send("暂停前")
            sl.receive(self.store,self.token,0)
            sl.ack(self.store,self.token,old)
            result=sl.reply(self.store,self.token,old,"建议")
            self.assertIn("timeout=600",result["next"])
            self.assertEqual(self.status()['link']['delivery']['reason'],"resuming")
            chat_delivery.set_policy(self.store,self.deck,self.room,self.link,False)
            new=self.send("暂停后")
            for seconds in (600,45,1):
                self.assertEqual(sl.receive(self.store,self.token,seconds)["status"],"cancelled")
            self.assertEqual(self.status()["messages"][0]["state"],"queued")
            self.assertEqual(sl.receive(self.store,self.token,0)["feedbackId"],new)

    def test_wait_limit_does_not_leak_to_other_recipients(self):
        with patch.object(chat_delivery,"MAX_WAIT",600):
            for host in ("Claude Code","Codex"):
                room=uid()
                ticket=sl.issue(self.store,self.deck,room)
                pair=sl.pair(self.store,ticket["code"],host)
                try:
                    with self.assertRaisesRegex(ValueError,"未启用延长接收"):
                        sl.receive(self.store,pair["credential"],46,stop=self.stop)
                finally:
                    sl.disconnect(self.store,self.deck,room,pair["link"])

    def test_response_limit_advertised_and_preserved(self):
        self.bind()
        job=self.send("详细回答")
        sl.receive(self.store,self.token,0)
        sl.ack(self.store,self.token,job)
        answer="测"*15997+"\n原文"
        with self.assertRaisesRegex(ValueError,"16000"):
            sl.reply(self.store,self.token,job,answer+"超")
        self.assertEqual(self.status()["messages"][0]["state"],"received")
        sl.reply(self.store,self.token,job,answer)
        self.assertEqual(self.status()["messages"][0]["reply"],answer)

    def test_each_client_code_is_scoped_and_only_active_pairing_survives(self):
        for target in ("Codex","Claude Code","DSH","WorkBuddy"):
            code=sl.issue(self.store,self.deck,uid(),target=target)["code"]
            wrong="Codex" if target!="Codex" else "DSH"
            with self.assertRaisesRegex(ValueError,"配对软件不一致"):
                sl.pair(self.store,code,wrong)
            self.assertIn("link",sl.pair(self.store,code,target))
        first=sl.issue(self.store,self.deck,self.room,target="Codex",automatic=True)
        last=sl.issue(self.store,self.deck,self.room,target="Codex",automatic=True)
        with self.store.db() as db:
            self.assertIsNone(chat_delivery.get(db,first["link"]))
            db.execute("UPDATE session_links SET expires=1 WHERE id=?",(last["link"],))
            sl.expire(db)
            self.assertIsNone(chat_delivery.get(db,last["link"]))

    def test_wrong_host_keeps_code_for_intended_client(self):
        ticket=sl.issue(self.store,self.deck,self.room,target="Codex",automatic=True)
        with self.assertRaises(ValueError):sl.pair(self.store,ticket['code'],"WorkBuddy")
        self.assertEqual(sl.pair(self.store,ticket['code'],"Codex")["delivery"],"receive")


if __name__=="__main__":
    unittest.main()
