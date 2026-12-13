"""Queue, interruption and replacement must be durable, scoped and atomic."""
import concurrent.futures
import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import agent_activity as live
import agent_inbox as queue
from deck import Conflict, blank, slide, element, add_element, uid
import session_link as link
from store import Store
from studio import agent_call


def update(text, page="p1"):
    return [{"path":["slides",page,"elements","title","text"],"value":text}]


class InboxTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.db = Store(Path(temp.name)/"studio.sqlite")
        self.worker = Store(self.db.path)
        self.room = uid()
        deck = blank("排队测试")
        deck["slides"]["p2"] = slide("第二页")
        deck["order"].append("p2")
        for page in deck["slides"].values():
            add_element(page,element(text="原标题"),"title")
        self.key = self.db.create(deck)
        self.profile = ""
        self.channel = "feedback"

    def bind(self):
        issued = link.issue(self.db,self.key,self.room)
        pair = link.pair(self.worker,issued["code"],"其他 MCP 客户端","课堂编辑")
        self.channel = "session:"+pair["link"]
        self.cred = pair["credential"]
        return pair

    def state(self):
        return self.db.state(self.key)

    def view(self):
        return live.status(self.db,self.key,self.room,profile=self.profile)["inbox"]

    def req(self,text,**kwargs):
        body = dict(message=text,channel=self.channel,deck=self.key,room=self.room,request=uid(),
                    context=dict(slide="p1",selection=["title"]),base=self.state()["revision"])
        body.update(kwargs)
        return body

    def send(self,text,**kwargs):
        return queue.submit(self.db,self.req(text,**kwargs),self.profile)["id"]

    def act(self,action,item,**kwargs):
        return queue.submit(self.db,dict(action=action,task=item,channel=self.channel,
              deck=self.key,room=self.room,request=uid(),**kwargs),self.profile)

    def receive(self,expected):
        item = link.receive(self.worker,self.cred,0)
        self.assertEqual(expected,item["feedbackId"])
        link.ack(self.worker,self.cred,expected)
        return item

    def verify(self,head,others):
        info = self.view()
        self.assertEqual(info["head"],head)
        self.assertEqual([i["id"] for i in info["waiting"]],others)

    def test_session_priority_supersedes_only_the_head_fifo_resume_latest(self):
        self.bind()
        a=self.send("甲")
        self.receive(a)
        b,c=self.send("乙"),self.send("丙")
        self.verify(a,[b,c])
        self.assertTrue(self.receive(a)["redelivery"])
        with self.assertRaises(ValueError):link.ack(self.worker,self.cred,b)
        with self.assertRaises(ValueError):link.reply(self.worker,self.cred,b,"跳过",edits=update("不应提前"))
        payload=self.req("丁",interrupt=a)
        r=queue.submit(self.db,payload)
        self.assertEqual(r,queue.submit(self.db,payload))
        d=r["id"]
        self.verify(d,[b,c])
        with self.assertRaises(Conflict):
            link.reply(self.worker,self.cred,a,"迟到",edits=update("不能写入"))
        self.receive(d)
        rev=link.reply(self.worker,self.cred,d,"完成",edits=update("新要求完成"))["revision"]
        self.verify(b,[c])
        item=self.receive(b)
        self.assertEqual(item["revision"],rev)
        self.assertEqual(item["objects"][0]["text"],"新要求完成")
        link.reply(self.worker,self.cred,b,"修改",edits=update("接续完成"))
        self.assertEqual(self.receive(c)["objects"][0]["text"],"接续完成")
        link.reply(self.worker,self.cred,c,"请补充",outcome="needs_input")
        self.verify(None,[])
        self.assertEqual(link.receive(self.worker,self.cred,0)["status"],"timeout")

    def test_queued_item_can_be_promoted_or_removed_without_changing_other_slots(self):
        self.bind()
        a,b,c,d=[self.send(k) for k in "甲乙丙丁"]
        self.receive(a)
        self.act("remove",c)
        self.verify(a,[b,d])
        self.act("promote",d,interrupt=a)
        self.verify(d,[b])
        self.receive(d)
        with self.assertRaises(Conflict):self.act("remove",d)
        link.reply(self.worker,self.cred,d,"完成")
        self.receive(b)
        history={m["id"]:m for m in link.status(self.db,self.key,self.room)["messages"]}
        self.assertEqual(history[c]["reply"],"已从队列移除")
        self.assertEqual(history[a]["state"],"cancelled")

    def test_queue_survives_reopen_recovery_and_disconnect(self):
        pair=self.bind()
        a,b,c=[self.send(k) for k in "甲乙丙"]
        self.db=Store(self.db.path)
        self.verify(a,[b,c])
        old=self.room
        self.room=uid()
        link.recover(self.db,self.key,self.room,pair["link"])
        self.verify(a,[b,c])
        self.assertEqual(live.status(self.db,self.key,old)["inbox"]["waiting"],[])
        with self.assertRaises(Conflict):self.send("误发",room=old,interrupt=a)
        link.disconnect(self.db,self.key,self.room,pair["link"])
        self.assertTrue(all(m["state"]=="cancelled" for m in link.status(self.db,self.key,self.room)["messages"]))
        self.verify(None,[])
        self.assertFalse(any(j["active"] for j in live.status(self.db,self.key,self.room)["jobs"]))

    def test_failed_validation_never_interrupts_or_drops_existing_items(self):
        self.bind()
        a,b=self.send("当前"),self.send("等待")
        self.receive(a)
        for data in [dict(message=" "),dict(context=dict(slide="p2",selection=["gone"])),
                     dict(message="字"*8001),dict(context=dict(slide="p1",selection=[],apiProfile="x"))]:
            with self.assertRaises(ValueError):
                queue.submit(self.db,{**self.req("新消息",interrupt=a),**data})
            self.verify(a,[b])
        self.assertEqual(self.receive(a)["message"],"当前")
        self.db.workspace_options({"allowAgentInterrupt":False})
        with self.assertRaises(ValueError):self.send("优先",interrupt=a)
        with self.assertRaises(ValueError):self.act("promote",b,interrupt=a)
        self.act("remove",b)
        self.verify(a,[])

    def test_stale_target_cannot_interrupt_the_next_message(self):
        self.bind()
        a,b=self.send("第一条"),self.send("第二条")
        self.receive(a)
        link.reply(self.worker,self.cred,a,"先完成")
        with self.assertRaises(Conflict):self.send("打断失败",interrupt=a)
        self.verify(b,[])
        self.assertEqual(self.receive(b)["message"],"第二条")

    def test_deleted_selection_needs_input_and_next_runs(self):
        self.bind()
        a=self.send("甲")
        self.receive(a)
        b=self.send("依赖原标题")
        c=self.send("第二页",context=dict(slide="p2",selection=[]))
        self.db.transact(self.key,dict(op="edit",base=0,request=uid(),edits=[
            dict(path=["slides","p1","elements","title"],remove=True),
            dict(path=["slides","p1","order"],value=[])]))
        with self.assertRaises(Conflict):self.act("promote",b,interrupt=a)
        self.verify(a,[b,c])
        link.reply(self.worker,self.cred,a,"完成")
        self.verify(c,[])
        self.assertEqual(self.receive(c)["context"]["slide"],"p2")
        invalid=next(m for m in link.status(self.db,self.key,self.room)["messages"] if m["id"]==b)
        self.assertEqual(invalid["state"],"needs_input")
        self.assertIn("已删除",invalid["reply"])

    def test_api_ready_sequence_retry_holds_and_late_write_rejected(self):
        self.profile=uid()
        self.channel="api:"+self.profile
        a=self.send("第一")
        live.preparing(self.worker,self.key,a,api=True)
        b=self.send("第二")
        self.verify(a,[b])
        self.assertEqual([f["state"] for f in self.state()["feedback"]],["pending","scheduled"])
        with self.assertRaises(Conflict):self.worker.transact(self.key,dict(op="reply",base=0,request=uid(),feedbackId=b,reply="越序"))
        self.worker.transact(self.key,dict(op="retry_note",base=0,request=uid(),feedbackId=a,reply="重试"))
        self.verify(a,[b])
        c=self.send("插队",interrupt=a)
        self.verify(c,[b])
        with self.assertRaises(Conflict):self.worker.transact(self.key,dict(op="edit",base=0,request=uid(),
               feedbackId=a,edits=update("迟到"),reply="不应写入"))
        rev=self.worker.transact(self.key,dict(op="edit",base=self.state()["revision"],request=uid(),
               feedbackId=c,edits=update("先写"),reply="已写入"))["revision"]
        self.verify(b,[])
        body=self.state()["feedback"][1]
        self.assertEqual(body["context"]["base"],rev)
        self.assertEqual(body["context"]["apiProfile"],self.profile)
        self.assertEqual(body["state"],"pending")
        self.assertEqual(live.status(self.db,self.key,self.room,profile="other")["inbox"]["head"],None)

    def test_multiple_clients_and_dedup(self):
        a=self.send("甲")
        data=self.req("乙")
        with concurrent.futures.ThreadPoolExecutor(4) as pool:
            jobs=list(pool.map(lambda _:queue.submit(self.db,data),range(4)))
        self.assertEqual(len(set(j["id"] for j in jobs)),1)
        b=jobs[0]["id"]
        self.verify(a,[b])
        self.assertEqual([f["id"] for f in agent_call(self.worker,"feedback",{"id":self.key})["feedback"]],[a])
        with self.assertRaises(ValueError):queue.submit(self.db,dict(data,message="同编号不同消息"))
        live.cancel(self.worker,self.key,self.room,a)
        self.verify(b,[])

    def test_parallel_interrupts_cannot_cancel_replacement(self):
        self.bind()
        a,b=self.send("甲"),self.send("乙")
        barrier=threading.Barrier(2)
        def race(text):
            data=self.req(text,interrupt=a)
            barrier.wait(4)
            try:return queue.submit(self.db,data)["id"]
            except Conflict:return None
        with concurrent.futures.ThreadPoolExecutor(2) as pool:
            results=[x for x in pool.map(race,["丙","丁"]) if x]
        self.assertEqual(len(results),1)
        self.verify(results[0],[b])
        self.receive(results[0])

    def test_standalone_mcp_queue_expiry_and_handoff(self):
        def run(action,**opts):
            return agent_call(self.db,"edit",dict(id=self.key,command=dict(op="task",action=action,**opts)))
        task=run("begin",request=uid())["taskId"]
        b=self.send("乙")
        self.verify(task,[b])
        with self.worker.db() as db:
            db.execute("UPDATE agent_runs SET updated=? WHERE id=?",(time.time()-live.EXPIRY-2,task))
        self.verify(b,[])
        with self.assertRaises(Conflict):run("step",taskId=task,request=uid(),edits=update("旧"),base=0)

    def test_two_workers_connected_to_same_api_only_dispatch_each_job_once(self):
        from unittest.mock import patch
        import agent_worker
        self.profile=uid()
        self.channel="api:"+self.profile
        self.send("第一条")
        self.send("第二条")
        calls=[]
        entered=threading.Event()
        blocked=threading.Event()
        duplicate=threading.Event()
        stop=threading.Event()
        second_saw_queue=threading.Event()
        def chat(config,messages,timeout):
            note=json.loads(messages[1]["content"])["instruction"]
            calls.append(note)
            if note=="第一条":
                if entered.is_set():duplicate.set()
                entered.set()
                blocked.wait(6)
            return json.dumps(dict(edits=update(note),reply="完成"))
        def start(db):
            agent_worker.watch(db,dict(endpoint="http://localhost",model="fixture",key=""),
                               stop,self.key,{"id":self.profile})
        reader=self.worker.state
        def observed(*args,**kwargs):
            result=reader(*args,**kwargs)
            second_saw_queue.set()
            return result
        with patch("model_profiles.is_verified",return_value=True),patch("model_profiles.chat",side_effect=chat),\
                patch.object(self.worker,"state",side_effect=observed),concurrent.futures.ThreadPoolExecutor(2) as pool:
            try:
                first=pool.submit(start,self.db)
                self.assertTrue(entered.wait(3))
                other=pool.submit(start,self.worker)
                self.assertTrue(second_saw_queue.wait(3))
                duplicate.wait(.4)
                blocked.set()
                deadline=time.monotonic()+5
                while time.monotonic()<deadline and self.state()["feedback"][-1]["state"]!="resolved":
                    time.sleep(.04)
            finally:
                blocked.set()
                stop.set()
            first.result();other.result()
        self.assertEqual(calls,["第一条","第二条"])
        self.assertEqual([r["state"] for r in self.state()["feedback"]],["resolved","resolved"])
