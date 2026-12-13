"""No credentials, executable discovery or model calls needed for protocol failure cases."""
import json
import os
from pathlib import Path
import queue
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import agent_activity
import agent_inbox
import client_runtime as runtime
from deck import blank, uid, Conflict
import private_chat
import session_link
from store import Store


@unittest.skipUnless(os.name=="nt", "Windows runtime discovery")
class DiscoveryTests(unittest.TestCase):
    def test_shell_preference_and_windows_app_fallback(self):
        with patch.object(runtime.shutil, "which",return_value="cli.exe"), patch.object(runtime, "_codex_app") as app:
            self.assertEqual(runtime.codex_path(),"cli.exe")
            self.assertEqual(runtime.node_path(),"cli.exe")
            app.assert_not_called()
        with patch.object(runtime.shutil, "which",return_value=None), patch.object(runtime, "_codex_app",return_value="registered.exe"):
            self.assertEqual(runtime.codex_path(),"registered.exe")

    def test_no_shell_profile_finds_fnm_without_invoking_any_program(self):
        with tempfile.TemporaryDirectory() as home, patch.dict(os.environ,{"APPDATA":home,"FNM_DIR":""}), \
             patch.object(runtime.shutil,"which",return_value=None),patch.object(runtime.subprocess,"Popen") as proc:
            self.assertIsNone(runtime.node_path())
            base=Path(home)/"fnm/node-versions"
            for tag in ("v9.1.0","v24.0.1","v24.0.11"):
                file=base/tag/"installation/node.exe"
                file.parent.mkdir(parents=True)
                file.touch()
            self.assertEqual(runtime.node_path(),str(file))
            proc.assert_not_called()


class ProtocolTests(unittest.TestCase):
    def ask(self,events):
        transport=runtime.Streaming.__new__(runtime.Streaming)
        transport.events=queue.Queue()
        for event in events:
            transport.events.put(event)
        transport._send=Mock()
        with patch.object(runtime,"uid",return_value="mine"):
            transport.ask("旧请求",Mock(side_effect=[False,True]))

    def ack(self,key="mine",ok=True,interrupted=True):
        return dict(type="control_response",response=dict(request_id=key,subtype="success" if ok else "error",
                    response=dict(interrupted=interrupted)))

    def test_success_result_alone_or_wrong_control_receipt_does_not_confirm(self):
        end=dict(type="result",subtype="success")
        for events in ([end,None],[self.ack("wrong"),end,None],[self.ack(ok=False),end],
                       [self.ack(),None],[self.ack("wrong"),None]):
            with self.assertRaises(runtime.Offline):
                self.ask(events)

    def test_matching_terminal_result_and_receipt_in_either_order(self):
        end=dict(type="result",subtype="success")
        for events in ([end,self.ack()],[self.ack(),end],[self.ack("wrong"),self.ack(),end]):
            with self.assertRaises(runtime.Cancelled) as exc:
                self.ask(events)
            self.assertEqual(exc.exception.outcome,"interrupted")
        with self.assertRaises(runtime.Cancelled) as exc:
            self.ask([self.ack(interrupted=False),end])
        self.assertEqual(exc.exception.outcome,"ended")

    def test_workbuddy_waits_for_init_and_rejects_another_session(self):
        for requested in ("mine","another"):
            transport=runtime.WorkBuddy.__new__(runtime.WorkBuddy)
            transport.events=queue.Queue()
            ack=self.ack()
            ack["response"]["response"]["session_id"]=requested
            for item in [dict(type="system",subtype="init",session_id="mine"),ack,
                         dict(type="result",subtype="success",session_id="mine")]:
                transport.events.put(item)
            sequence=[]
            transport._send=lambda data:sequence.append((data["type"],transport.events.qsize()))
            with patch.object(runtime,"uid",return_value="mine"):
                with self.assertRaises(runtime.Cancelled if requested=="mine" else runtime.Offline):
                    transport.ask("旧",Mock(side_effect=[False,True]))
            self.assertEqual(sequence,[("user",3),("control_request",2)])

    def test_codex_requires_exact_thread_turn_and_terminal_status(self):
        client=runtime.Codex.__new__(runtime.Codex)
        client.thread="one"
        client._request=Mock(side_effect=["start","interrupt"])
        def completion(thread,turn):
            return dict(method="turn/completed",params=dict(threadId=thread,turn=dict(id=turn,status="interrupted")))
        client._event=Mock(side_effect=[
            dict(id="start",result=dict(turn=dict(id="old"))),
            dict(id="interrupt",result={}),completion("two","old"),completion("one","new"),completion("one","old")])
        with self.assertRaises(runtime.Cancelled) as exc:
            client.ask("旧",Mock(side_effect=[False,False,True]))
        self.assertEqual(exc.exception.outcome,"interrupted")
        self.assertEqual(client._event.call_count,5)
        client._request.assert_called_with("turn/interrupt",{"threadId":"one","turnId":"old"})


class PrivateChatTests(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.db=Store(Path(tmp.name)/"studio.sqlite")
        self.deck=self.db.create(blank("测试"))
        self.room=uid()
        self.manager=private_chat.Manager(self.db)
        self.addCleanup(self.manager.close)
        commands=patch.object(runtime,"commands",return_value={"Claude Code":["unused"]})
        commands.start()
        self.addCleanup(commands.stop)

    def connect(self,resume=None):
        self.key=self.manager.connect(self.deck,self.room,"Claude Code",resume)["link"]
        self.worker=self.manager.sessions[self.key]

    def send(self,msg,target=None):
        return agent_inbox.submit(self.db,dict(deck=self.deck,room=self.room,channel="session:"+self.key,
            context={"slide":"p1","selection":[]},message=msg,base=0,request=uid(),interrupt=target))["id"]

    def state(self):
        return session_link.status(self.db,self.deck,self.room)

    def wait(self,fn):
        deadline=time.monotonic()+6
        while not fn():
            if time.monotonic()>deadline:self.fail("timed out")
            time.sleep(.04)

    def test_no_silent_resume_or_double_owner_no_prompt_on_connect(self):
        with patch.object(runtime,"Streaming") as cli:
            self.connect()
            old=self.worker.credential
            with self.assertRaises(ValueError):
                self.connect(self.key)
            other=private_chat.Manager(self.db)
            with self.assertRaises(ValueError):
                other.connect(self.deck,self.room,"Claude Code",self.key)
            with self.assertRaises(Conflict):
                other.connect(self.deck,uid(),"Claude Code",self.key)
            self.assertTrue(self.state()["link"]["online"])
            self.assertNotIn(old,json.dumps(self.state()))
            self.manager.close()
            self.assertFalse(self.worker.is_alive())
            self.assertFalse(self.state()["link"]["online"])
            self.manager=other
            self.addCleanup(other.close)
            self.connect(self.key)
            self.assertNotEqual(self.worker.credential,old)
            with self.assertRaises(ValueError):
                session_link.receive(self.db,old,0)
            cli.assert_not_called()

    def test_unconfirmed_cancel_holds_replacement_after_failure_and_restart(self):
        started=threading.Event()
        def disconnect(prompt,control):
            started.set()
            self.wait(control)
            raise runtime.Offline()
        with patch.object(runtime,"Streaming") as cli:
            cli.return_value.ask.side_effect=disconnect
            self.connect()
            a=self.send("旧任务")
            self.assertTrue(started.wait(3))
            b=self.send("新任务",a)
            self.worker.join(4)
            self.assertFalse(self.worker.is_alive())
            self.assertFalse(self.state()["link"]["online"])
            self.assertEqual(self.state()["messages"][0]["state"],"scheduled")
            status=agent_activity.status(self.db,self.deck,self.room)["inbox"]
            self.assertEqual(status["stop"]["phase"],"manual")
            self.assertEqual(status["stop"]["priority"],b)
            cli.return_value.ask.side_effect=None
            cli.return_value.ask.return_value='{"reply":"收到","edits":[]}'
            self.connect(self.key)
            self.assertEqual(session_link.receive(self.db,self.worker.credential,0)["status"],"interrupted")
            self.assertEqual(cli.return_value.ask.call_count,1)
            private_chat.agent_stops.resolve(self.db,self.deck,self.room,self.key,a,"confirm")
            self.wait(lambda:self.state()["messages"][0]["state"]=="resolved")
            self.assertEqual(cli.return_value.ask.call_count,2)
            self.assertIn("新任务",cli.return_value.ask.call_args.args[0])
            self.assertNotIn("旧任务",cli.return_value.ask.call_args.args[0])

    def test_invalid_output_and_out_of_scope_edits_leave_document_intact(self):
        with patch.object(runtime,"Streaming") as cli:
            cli.return_value.ask.side_effect=["bad json",json.dumps({"edits":[
                {"path":["slides","p2","title"],"value":"不允许"}],"reply":"已改"})]
            self.connect()
            self.send("第一条")
            self.send("第二条")
            self.wait(lambda:all(r["state"]=="needs_input" for r in self.state()["messages"]))
            self.assertEqual(self.db.state(self.deck)["revision"],0)
            self.assertEqual(cli.return_value.ask.call_count,2)

    def test_declined_stale_request_and_old_receipts_cannot_reopen_closed_chat(self):
        with patch.object(runtime,"Streaming") as cli:
            self.connect()
            session_link.disconnect(self.db,self.deck,self.room,self.key)
            self.worker.join(3)
            self.assertFalse(self.worker.is_alive())
            with self.assertRaises(Conflict):
                self.connect(self.key)
            cli.assert_not_called()


if __name__=="__main__":
    unittest.main()
