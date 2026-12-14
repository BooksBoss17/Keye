import concurrent.futures
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0,str((Path(__file__).resolve().parents[1])))
import session_link as sl
from deck import Conflict, uid
from example import example
from store import Store


class SessionLinks(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.db=Store(Path(tmp.name)/"test.sqlite")
        self.doc=example()
        self.key=self.db.create(self.doc)
        self.room=uid()
        self.slide=self.doc["order"][0]
        self.target=self.doc["slides"][self.slide]["order"][0]
        self.ctx={"slide":self.slide,"step":2,"selection":[self.target],"region":[3,6,23,40]}

    def bind(self,room=None):
        result=sl.issue(self.db,self.key,room or self.room)
        return sl.pair(self.db,result["code"],"Codex","教学")

    def test_cancel_cannot_discard_a_pairing_that_just_succeeded(self):
        ticket=sl.issue(self.db,self.key,self.room,target="Claude Code")
        with self.assertRaises(ValueError):
            sl.pair(self.db,ticket["code"],"WorkBuddy","其他聊天")
        bound=sl.pair(self.db,ticket["code"],"Claude Code","验收聊天")
        with self.assertRaises(Conflict):
            sl.disconnect(self.db,self.key,self.room,ticket["link"],pending_only=True)
        current=sl.status(self.db,self.key,self.room)["link"]
        self.assertEqual((current["id"],current["state"],current["label"]),(bound["link"],"bound","验收聊天"))
        sl.disconnect(self.db,self.key,self.room,ticket["link"])

    def test_cancel_before_pairing_invalidates_only_the_pending_code(self):
        invite=sl.issue(self.db,self.key,self.room,target="Codex")
        sl.disconnect(self.db,self.key,self.room,invite["link"],pending_only=True)
        self.assertIsNone(sl.status(self.db,self.key,self.room)["link"])
        with self.assertRaises(ValueError):
            sl.pair(self.db,invite["code"],"Codex")

    def test_revoke_only_selected_host(self):
        primary=self.bind()
        second=sl.issue(self.db,self.key,uid(),target="WorkBuddy")
        old=sl.pair(self.db,second["code"],"WorkBuddy","one")
        pending=sl.issue(self.db,self.key,uid(),target="WorkBuddy")
        with self.db.db() as db:
            db.execute("BEGIN IMMEDIATE")
            self.assertEqual(sl.revoke_host(db,"WorkBuddy"),2)
            self.assertIsNotNone(sl.authorize(db,primary["credential"]))
            with self.assertRaises(ValueError):sl.authorize(db,old["credential"])
        with self.assertRaises(ValueError):sl.pair(self.db,pending["code"],"WorkBuddy","two")

    def send(self,link,note="修改",context=None,req=None):
        return sl.send(self.db,self.key,self.room,link["link"],req or uid(),note,0,context or self.ctx)["id"]

    def test_single_use_expiry_rotation_and_concurrent_pair(self):
        with patch("session_link.time.time",return_value=100):
            first=sl.issue(self.db,self.key,self.room)
        with self.assertRaises(ValueError):sl.pair(self.db,first["code"],"DSH")
        old=sl.issue(self.db,self.key,self.room)
        latest=sl.issue(self.db,self.key,self.room)
        with self.assertRaises(ValueError):sl.pair(self.db,old["code"],"Codex")
        def exchange(label):
            try:return sl.pair(self.db,latest["code"],"Codex",label)
            except ValueError:return None
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            results=list(pool.map(exchange,["A","B"]))
        self.assertEqual(sum(bool(x) for x in results),1)
        with self.db.db() as db:
            vals=dict(db.execute("SELECT * FROM session_links WHERE id=?",(latest["link"],)).fetchone())
        self.assertNotIn(latest["code"],vals.values())
        self.assertNotIn(next(x for x in results if x)["credential"],vals.values())

    def test_reopen_migrates_existing_chat_and_disconnect_revokes_pending_delivery(self):
        original=self.bind()
        first,second=uid(),uid()
        room=sl.editor_room(self.db,self.key,first)["room"]
        self.assertEqual(room,self.room)
        other=sl.editor_room(self.db,self.key,second)["room"]
        self.assertNotEqual(other,room)
        self.assertEqual(sl.status(self.db,self.key,other,include_recoverable=True)["recoverable"][0]["id"],original["link"])
        sl.room_lease(self.db,self.key,room,first,release=True)
        reopened=Store(self.db.path)
        self.assertEqual(sl.editor_room(reopened,self.key,uid())["room"],room)
        self.send(original)
        sl.disconnect_saved(reopened,self.key,original["link"])
        self.assertEqual(sl.status(self.db,self.key,room)["messages"][0]["state"],"cancelled")
        with self.assertRaises(ValueError):sl.receive(self.db,original["credential"],0)

    def test_window_notification_is_eligible_as_soon_as_send_commits(self):
        import threading
        import codex_notify
        grant=sl.issue(self.db,self.key,self.room,notify_host="workbuddy")
        link=sl.pair(self.db,grant["code"],"WorkBuddy")
        self.send(link)
        stop=threading.Event();incoming=threading.Event();called=threading.Event()
        def accept(mode,proof,message,label):
            called.set()
            return "sent"
        with patch.object(codex_notify,"workbuddy",side_effect=accept) as target:
            worker=threading.Thread(target=codex_notify.watch,args=(self.db,stop,incoming))
            worker.start()
            try:
                incoming.set()
                self.assertTrue(called.wait(1))
            finally:
                stop.set();incoming.set();worker.join(2)
            self.assertFalse(worker.is_alive())
            self.assertEqual(target.call_count,1)
        self.assertEqual(sl.status(self.db,self.key,self.room)["messages"][0]["wake"],"sent")

    def test_isolated_queue_frozen_context_recovery_and_reply(self):
        a=self.bind();other=self.bind(uid());req=uid()
        fid=self.send(a,req=req);self.assertEqual(fid,self.send(a,req=req))
        with self.assertRaises(ValueError):self.send(a,"不同留言",req=req)
        self.assertFalse(self.db.state(self.key)["feedback"])
        with self.assertRaises(Conflict):
            self.db.transact(self.key,dict(op="comment",actor="teacher",base=0,request=uid(),dockRoom=self.room,
                                          context=self.ctx,message="旧窗口的通道已改变"))
        self.assertEqual(sl.receive(self.db,other["credential"],0),{"status":"timeout"})
        name_path=["slides",self.slide,"elements",self.target,"name"]
        self.db.transact(self.key,dict(op="edit",actor="teacher",base=0,request=uid(),edits=[{"path":name_path,"value":"新名"}]))
        data=sl.receive(self.db,a["credential"],0)
        self.assertEqual(data["objects"][0]["name"],self.doc["slides"][self.slide]["elements"][self.target]["name"])
        self.assertEqual(data["context"]["region"],self.ctx["region"])
        self.assertEqual(data["context"]["step"],2)
        self.assertTrue(sl.receive(self.db,a["credential"],0)["redelivery"])
        with self.assertRaises(ValueError):sl.ack(self.db,other["credential"],fid)
        self.assertEqual(sl.ack(self.db,a["credential"],fid)["state"],"received")
        with self.assertRaises(Conflict):sl.reply(self.db,a["credential"],fid,"改名",edits=[{"path":name_path,"value":"另一个"}])
        self.assertEqual(sl.status(self.db,self.key,self.room)["messages"][0]["state"],"received")
        otherpage=self.doc["order"][1]
        with self.assertRaises(ValueError):sl.reply(self.db,a["credential"],fid,"越界",edits=[{"path":["slides",otherpage,"title"],"value":"X"}])
        edit=[{"path":name_path,"value":"已复核"}]
        result=sl.reply(self.db,a["credential"],fid,"已处理",edits=edit,base=1)
        self.assertEqual(sl.reply(self.db,a["credential"],fid,"已处理",edits=edit,base=1),result)
        self.assertEqual(self.db.state(self.key)["revision"],2)
        with self.assertRaises(Conflict):sl.reply(self.db,a["credential"],fid,"额外答复")
        second=self.send(a,"第二条")
        newroom=uid()
        self.assertEqual(sl.status(self.db,self.key,newroom,include_recoverable=True)["messages"],[])
        sl.recover(self.db,self.key,newroom,a["link"])
        with self.assertRaises(Conflict):self.send(a,"来自旧窗口")
        self.assertEqual(sl.receive(Store(self.db.path),a["credential"],0)["feedbackId"],second)
        sl.disconnect(self.db,self.key,newroom,a["link"])
        with self.assertRaises(ValueError):sl.receive(self.db,a["credential"],0)
        self.assertEqual(sl.status(self.db,self.key,newroom)["messages"][0]["state"],"cancelled")

    def test_send_holds_fifo_until_resolution_and_empty_region(self):
        a=self.bind();ctx={**self.ctx,"selection":[]}
        first=self.send(a,context=ctx);second=self.send(a,"下一条")
        item=sl.receive(self.db,a["credential"],0)
        self.assertEqual(item["feedbackId"],first)
        self.assertEqual(item["objects"],[])
        with self.assertRaises(ValueError):sl.ack(self.db,a["credential"],second)
        sl.reply(self.db,a["credential"],first,"请说明",outcome="needs_input")
        self.assertEqual(sl.receive(self.db,a["credential"],0)["feedbackId"],second)
