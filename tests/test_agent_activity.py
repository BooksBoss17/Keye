"""End-to-end authoring contracts over real SQLite connections, no user files."""
import concurrent.futures
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import agent_activity as live
import agent_worker
from deck import Conflict, blank, slide, element, add_element, uid
import session_link as link
from store import Store
from studio import agent_call


def title(value, page="p1"):
    return [dict(path=["slides", page, "elements", "label", "text"], value=value)]


class ActivityTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.db = Store(Path(temp.name)/"studio.sqlite")
        self.other = Store(self.db.path)
        self.room = uid()
        deck = blank("测试")
        deck["slides"]["p2"] = slide("二")
        deck["order"].append("p2")
        for page in deck["slides"].values():
            add_element(page, element(text="原内容"), "label")
        self.key = self.db.create(deck)

    def test_live_cursor_observes_external_commit_even_between_requests(self):
        from studio import LiveChanges
        channel = LiveChanges()
        self.addCleanup(channel.close)
        token = channel.wait(self.db, "")
        self.assertTrue(token)
        self.other.create(blank("其他进程"))
        self.assertNotEqual(channel.wait(self.db, token), token)
        self.assertFalse(channel.db.in_transaction)

    def test_live_wait_releases_on_pulse_and_shutdown(self):
        from studio import LiveChanges
        channel = LiveChanges()
        self.addCleanup(channel.close)
        token = channel.wait(self.db, "")
        with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
            waiting = [pool.submit(channel.wait, self.db, token) for _ in range(3)]
            channel.pulse()
            updated = [f.result(timeout=2) for f in waiting]
            self.assertEqual(len(set(updated)), 1)
            self.assertNotEqual(updated[0], token)
            final = pool.submit(channel.wait, self.db, updated[0])
            channel.close()
            self.assertIsNone(final.result(timeout=2))
            self.assertIsNone(channel.db)
            self.assertEqual(channel.waiters, 0)

    def test_live_wait_saturation_returns_to_snapshot_without_opening_reader(self):
        from studio import LiveChanges
        channel = LiveChanges()
        self.addCleanup(channel.close)
        channel.waiters = 12
        self.assertIsNone(channel.wait(self.db, ""))
        self.assertEqual(channel.waiters, 12)
        self.assertIsNone(channel.db)

    def test_interrupt_window_requires_a_live_processing_room(self):
        b = self.bind()
        task = self.send(b, claim=False)
        self.assertFalse(live.interrupt_visible(self.db, self.key, self.room, task)["recorded"])
        link.receive(self.other, b["credential"], 0)
        link.ack(self.other, b["credential"], task)
        self.assertFalse(live.interrupt_visible(self.db, self.key, self.room, task)["recorded"])
        link.editor_room(self.db, self.key, uid(), self.room)
        with self.assertRaises(ValueError):
            live.interrupt_visible(self.db, self.key, uid(), task)
        self.assertTrue(live.interrupt_visible(self.db, self.key, self.room, task)["recorded"])
        self.cancel(task)
        with self.db.db() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM agent_interrupt_window").fetchone()[0], 0)
        with self.assertRaises(Conflict):
            link.reply(self.other, b["credential"], task, "迟到", edits=title("拒绝"))

    def test_interrupt_window_counts_once_and_cannot_transfer_to_another_client(self):
        client = uid()
        link.editor_room(self.db, self.key, client, self.room)
        task = self.send(self.bind())
        def delay():
            with self.db.db() as db:
                row = live._row(db, self.key, task)
                return live._review_delay(self.db, db, self.key, row)
        self.assertEqual(delay(), live.REVIEW_SECONDS)
        with patch.object(live.time, "monotonic", return_value=120.):
            live.interrupt_visible(self.db, self.key, self.room, task)
        with patch.object(live.time, "monotonic", return_value=120.5):
            live.interrupt_visible(self.db, self.key, self.room, task)
            self.assertAlmostEqual(delay(), live.REVIEW_SECONDS - .5)
        with patch.object(live.time, "monotonic", return_value=123.):
            self.assertEqual(delay(), 0)
        link.room_lease(self.db, self.key, self.room, client, release=True)
        link.editor_room(self.db, self.key, uid(), self.room)
        self.assertEqual(delay(), live.REVIEW_SECONDS)
        self.db.workspace_options({"allowAgentInterrupt":False})
        self.assertEqual(delay(), 0)

    def state(self):
        return self.db.state(self.key)

    def edit(self, **cmd):
        return agent_call(self.other, "edit", {"id": self.key, "command": cmd})

    def run_op(self, action, task=None, **args):
        if task:
            args["taskId"] = task
        return self.edit(op="task", action=action, **args)

    def begin(self, **args):
        return self.run_op("begin", request=uid(), **args)["taskId"]

    def status(self, since=None, room=None):
        return live.status(self.db, self.key, room or self.room, since)

    def cancel(self, task):
        return live.cancel(self.db, self.key, self.room, task)

    def bind(self, room=None):
        token = link.issue(self.db, self.key, room or self.room)
        return link.pair(self.other, token["code"], "其他 MCP 客户端", "本机助手")

    def send(self, binding, room=None, *, scope="page", claim=True):
        ctx = dict(scope=scope, slide="p1", selection=["label"])
        item = link.send(self.db, self.key, room or self.room, binding["link"], uid(), "编辑标题",
                         self.state()["revision"], ctx)["id"]
        if claim:
            msg = link.receive(self.other, binding["credential"], 0)
            self.assertEqual(msg["feedbackId"], item)
            self.assertEqual(msg["liveEditing"]["command"]["taskId"], item)
            link.ack(self.other, binding["credential"], item)
        return item

    def comment(self):
        self.db.transact(self.key, dict(op="comment", base=self.state()["revision"], request=uid(),
                         message="测试", context=dict(slide="p1", selection=["label"])))
        return self.state()["feedback"][-1]

    def test_tombstone_survives_restart_and_idempotent_start(self):
        start = dict(op="task", action="begin", request=uid(), slide="p1", object="label", total=2)
        job = self.edit(**start)
        task = job["taskId"]
        self.assertEqual(job["job"]["phase"], "editing")
        self.assertEqual(self.cancel(task)["phase"], "cancelled")
        self.other = Store(self.db.path)
        self.assertEqual(self.edit(**start)["job"]["phase"], "cancelled")
        self.assertEqual(self.cancel(task)["phase"], "cancelled")
        for action in ("progress", "step", "finish", "fail"):
            with self.assertRaises(Conflict):
                self.run_op(action, task, request=uid())
        with self.assertRaises(ValueError):
            self.edit(**dict(start, total=4))
        with self.assertRaises(ValueError):
            self.edit(op="edit", taskId=task, request=uid(), base=0, edits=title("越过打断"))
        self.assertEqual(self.state()["revision"], 0)

    def test_page_title_target_is_not_the_deck_name(self):
        b=self.bind()
        context=dict(scope="deck",slide="p2",adaptive=True,selection=[])
        cred=b["credential"]
        def receive(text):
            task=link.send(self.db,self.key,self.room,b["link"],uid(),text,self.state()["revision"],context)["id"]
            message=link.receive(self.other,cred,0)
            self.assertEqual(message["titleTargets"]["当前页的页标题"],["slides","p2","title"])
            self.assertEqual(message["pages"][0]["id"],"p1")
            link.ack(self.other,cred,task)
            return task
        task=receive("请把首页标题改为 周会 QA，其他内容不变")
        wrong=[dict(path=["title"],value="周会 QA")]
        with self.assertRaisesRegex(ValueError,"页标题"):
            self.run_op("step",task,credential=cred,request=uid(),base=0,edits=wrong)
        with self.assertRaisesRegex(ValueError,"页标题"):
            link.reply(self.other,cred,task,"修改",edits=wrong)
        self.assertEqual(self.state()["revision"],0)
        link.reply(self.other,cred,task,"已修改首页",edits=[dict(path=["slides","p1","title"],value="周会 QA")])
        self.assertEqual(self.state()["deck"]["title"],"测试")
        self.assertEqual(self.state()["deck"]["slides"]["p1"]["title"],"周会 QA")
        self.assertEqual(self.state()["deck"]["slides"]["p2"]["title"],"二")
        task=receive("只把整份文稿的幻灯片名称改为 周会 QA")
        link.reply(self.other,cred,task,"已命名",edits=wrong)
        self.assertEqual(self.state()["deck"]["title"],"周会 QA")
        link.check_title_target("首页标题改为月报，并将文稿名称也改成月报",wrong)

    def test_multiple_steps_undo_and_redo(self):
        task = self.begin()
        cmd = dict(request=uid(), base=0, edits=title("先改"))
        first = self.run_op("step", task, **cmd)
        self.assertEqual(first, self.run_op("step", task, **cmd))
        with self.assertRaises(ValueError):
            self.run_op("step", task, **dict(cmd, edits=title("冒名")))
        self.run_op("step", task, base=1, request=uid(), edits=title("再改","p2"))
        result = self.cancel(task)
        self.assertEqual((result["steps"], result["canUndo"]), (2, True))
        self.assertEqual(first, self.run_op("step", task, **cmd))
        self.assertEqual(self.state()["revision"],2)
        with self.assertRaises(Conflict):
            live.undo(self.db,self.key,self.room,task,1)
        self.assertEqual(live.undo(self.db,self.key,self.room,task,2)["revision"],3)
        self.assertEqual(live.undo(self.db,self.key,self.room,task,2)["revision"],3)
        for page in self.state()["deck"]["slides"].values():
            self.assertEqual(page["elements"]["label"]["text"],"原内容")
        self.assertTrue(self.state()["canRedo"])
        self.db.transact(self.key,dict(op="redo",request=uid(),base=3))
        self.assertEqual(self.state()["deck"]["slides"]["p1"]["elements"]["label"]["text"],"先改")

    def test_manual_interleaving_never_blindly_undo(self):
        task = self.begin()
        self.run_op("step", task, request=uid(), base=0, edits=title("第一步"))
        self.db.transact(self.key,dict(op="edit",base=1,request=uid(),edits=title("手动","p2")))
        self.run_op("step", task, request=uid(),base=1,edits=title("第二步"))
        self.assertFalse(self.run_op("finish",task)["job"]["canUndo"])
        with self.assertRaises(Conflict):
            live.undo(self.db,self.key,self.room,task,3)
        self.assertEqual(self.state()["deck"]["slides"]["p2"]["elements"]["label"]["text"],"手动")

    def test_stale_undo_after_new_write_and_finished_cancel(self):
        task = self.begin()
        self.run_op("step", task, request=uid(), base=0, edits=title("第一步"))
        self.run_op("finish", task)
        self.assertEqual(self.cancel(task)["phase"],"done")
        self.db.transact(self.key,dict(op="edit",base=1,request=uid(),edits=title("用户接管")))
        with self.assertRaises(Conflict):
            live.undo(self.db,self.key,self.room,task,1)
        self.assertFalse(self.status()["jobs"][0]["canUndo"])
        self.assertEqual(self.state()["revision"], 2)

    def test_cancel_before_claim_keeps_following_inbox_and_pairing(self):
        b = self.bind()
        first = self.send(b, claim=False)
        second = self.send(b, claim=False)
        self.cancel(first)
        msg = link.receive(self.other,b["credential"],0)
        self.assertEqual(msg["feedbackId"],second)
        with self.assertRaises(ValueError):
            link.ack(self.other,b["credential"],first)
        link.reply(self.other,b["credential"],second,"完成",edits=title("第二个"))
        self.assertEqual({m["id"]:m["state"] for m in link.status(self.db,self.key,self.room)["messages"]},
                         {first:"cancelled",second:"resolved"})

    def test_bound_identity_scope_recovery_and_revoke(self):
        alternate, moved = uid(), uid()
        b, other = self.bind(), self.bind(alternate)
        task = self.send(b)
        cred = b["credential"]
        self.assertEqual(self.status(room=alternate)["jobs"],[])
        with self.assertRaises(ValueError):
            self.run_op("step",task,credential=other["credential"],request=uid(),base=0,edits=title("串会话"))
        with self.assertRaises(ValueError):
            self.run_op("progress",task,credential=cred,slide="p2")
        with self.assertRaises(ValueError):
            self.run_op("step",task,credential=cred,request=uid(),base=0,edits=title("越界","p2"))
        with self.assertRaises(ValueError):
            live.cancel(self.db,self.key,alternate,task)
        link.recover(self.db,self.key,moved,b["link"])
        with self.assertRaises(ValueError):
            self.cancel(task)
        self.assertEqual(self.status(room=moved)["jobs"][0]["id"],task)
        link.disconnect(self.db,self.key,moved,b["link"])
        self.assertEqual(self.status(room=moved)["jobs"][0]["phase"],"cancelled")
        with self.assertRaises(ValueError):
            link.reply(self.db,cred,task,"断开后",edits=title("拒绝"))
        self.assertEqual(self.state()["revision"],0)

    def test_bound_commit_and_finish_only_once_no_credential_in_records(self):
        b = self.bind()
        task = self.send(b,scope="deck")
        cred = b["credential"]
        self.run_op("progress",task,credential=cred,slide="p2",object="label")
        self.run_op("step",task,credential=cred,request=uid(),base=0,edits=title("第二页","p2"))
        with self.assertRaises(ValueError):
            self.run_op("finish",task,credential=cred)
        result = link.reply(self.other,cred,task,"完成")
        self.assertEqual(result,link.reply(self.other,cred,task,"完成"))
        self.assertEqual(result["revision"],1)
        self.assertEqual(self.status()["jobs"][0]["steps"],1)
        with self.db.db() as db:
            for table in ("agent_runs","agent_events","agent_receipts","requests"):
                self.assertNotIn(cred,str([tuple(r) for r in db.execute("SELECT * FROM "+table)]))
        live.undo(self.db,self.key,self.room,task,1)
        self.assertEqual(self.state()["revision"],2)

    def test_legacy_cancel_in_review_and_retry(self):
        call = dict(op="edit",actor="编辑者",base=0,request=uid(),edits=title("不要"))
        def interrupt(_store,_deck,task,visible):
            self.assertEqual(self.status()["jobs"][0]["actor"],"Agent")
            self.cancel(task)
        with patch.object(live,"_review",side_effect=interrupt):
            with self.assertRaises(Conflict): self.edit(**call)
        with self.assertRaises(Conflict): self.edit(**call)
        self.assertEqual(self.state()["revision"],0)

    def test_cancel_after_draft_read_before_transaction(self):
        b = self.bind()
        fid = self.send(b)
        path = link._draft_path(self.db, fid)
        data = json.dumps(title("长草稿")).encode()
        path.write_bytes(data)
        kwargs = dict(draft_sha256=hashlib.sha256(data).hexdigest())
        with patch.object(live, "_review",side_effect=lambda *_: self.cancel(fid)):
            with self.assertRaises(Conflict):
                link.reply(self.other,b["credential"],fid,"写入",**kwargs)
        self.assertEqual(self.state()["revision"],0)
        with self.assertRaises(Conflict):
            link.reply(self.other,b["credential"],fid,"迟到",edits=title("仍拒绝"))

    def test_feedback_cancel_blocks_every_completion_and_repair(self):
        item = self.comment()
        self.cancel(item["id"])
        for op in ("edit","clarify","retry_note","reply"):
            with self.assertRaises(Conflict):
                self.db.transact(self.key,dict(op=op,feedbackId=item["id"],request=uid(),base=0,
                                              edits=title("拒绝"),reply="迟到"))
        with patch("agent_worker.urlopen") as request, self.assertRaises(Conflict):
            agent_worker.process_one(self.db,self.key,item,"http://localhost","demo","")
        request.assert_not_called()
        self.assertEqual(self.state()["revision"],1)
        self.assertEqual(self.state()["feedback"][0]["state"],"cancelled")

    def test_option_gate_is_durable_and_actor_name_is_not_identity(self):
        task = self.begin()
        self.db.workspace_options({"showAgentEdits":False,"allowAgentInterrupt":False})
        self.assertFalse(live.status(self.other,self.key,self.room)["options"]["showAgentEdits"])
        with self.assertRaises(ValueError): self.cancel(task)
        with self.assertRaises(ValueError): self.db.workspace_options({"showAgentEdits":1})
        self.db.workspace_options({"allowAgentInterrupt":True})
        self.cancel(task)
        self.db.transact(self.key,dict(actor="Agent",op="edit",request=uid(),base=0,edits=title("手动")))
        self.assertEqual(len(self.status()["jobs"]),1)
        self.assertEqual(self.state()["revision"],1)

    def test_conflicted_reply_returns_to_waiting_without_fake_edits(self):
        b = self.bind()
        task = self.send(b)
        self.db.transact(self.key,dict(op="edit",base=0,request=uid(),edits=title("手动")))
        with self.assertRaises(Conflict):
            link.reply(self.other,b["credential"],task,"提交",edits=title("冲突"))
        item = self.status()["jobs"][0]
        self.assertEqual(item["phase"],"waiting")
        self.assertEqual(item["steps"],0)
        link.reply(self.other,b["credential"],task,"更新",edits=title("重新核对"),base=1)
        self.assertEqual(self.status()["jobs"][0]["steps"],1)

    def test_atomic_commit_wins_before_cancel(self):
        task = self.begin()
        inside, release = threading.Event(), threading.Event()
        import store
        original = store.apply_edits
        def hold(*a, **kw):
            inside.set()
            self.assertTrue(release.wait(4))
            return original(*a,**kw)
        with patch("store.apply_edits", side_effect=hold), concurrent.futures.ThreadPoolExecutor(2) as pool:
            future = pool.submit(self.run_op, "step",task,request=uid(),base=0,edits=title("应保留"))
            self.assertTrue(inside.wait(3))
            stopped = pool.submit(self.cancel,task)
            release.set()
            self.assertEqual(future.result()["revision"],1)
            self.assertEqual(stopped.result()["steps"],1)
        self.assertEqual(self.state()["deck"]["slides"]["p1"]["elements"]["label"]["text"],"应保留")
        with self.assertRaises(Conflict):
            self.run_op("step",task,base=1,request=uid(),edits=title("拒绝"))

    def test_threaded_cancel_and_submit_are_serializable(self):
        with concurrent.futures.ThreadPoolExecutor(2) as pool:
            for i in range(16):
                task, start = self.begin(), threading.Barrier(2)
                base = self.state()["revision"]
                def race_step():
                    start.wait(5)
                    try: return self.run_op("step",task,request=uid(),base=base,edits=title(str(i)))
                    except Conflict: return None
                def race_cancel():
                    start.wait(5)
                    return self.cancel(task)
                step, cancelled = pool.submit(race_step),pool.submit(race_cancel)
                result, status = step.result(),cancelled.result()
                self.assertEqual(status["steps"],int(result is not None))
                self.assertEqual(status["phase"],"cancelled")
                self.assertEqual(self.state()["revision"],base+status["steps"])

    def test_expiry_stale_and_heartbeat(self):
        task = self.begin(slide="p1")
        def age(seconds):
            with self.db.db() as db:
                db.execute("UPDATE agent_runs SET updated=? WHERE id=?", (time.time()-seconds,task))
        age(live.IDLE+2)
        self.assertTrue(self.status()["jobs"][0]["stale"])
        self.assertFalse(self.run_op("progress",task)["job"]["stale"])
        age(live.EXPIRY+1)
        self.assertEqual(self.run_op("status",task)["job"]["phase"],"expired")
        with self.assertRaises(Conflict):
            self.run_op("step",task,base=0,request=uid(),edits=title("过期"))
        self.assertEqual(self.cancel(task)["phase"],"expired")

    def test_progress_journal_and_new_viewer_recovery(self):
        task = self.begin()
        seq = self.status()["seq"]
        for n in range(1,5):
            self.run_op("progress",task,slide="p1",object="label")
            self.run_op("step",task,request=uid(),base=n-1,edits=title(str(n)))
        self.run_op("finish",task)
        status = self.status(seq)
        self.assertEqual([e["revision"] for e in status["events"] if e["revision"]],[1,2,3,4])
        self.assertEqual(self.status(status["seq"])["events"],[])
        self.assertEqual([e["revision"] for e in self.status()["events"] if e["revision"]],[1,2,3,4])
        self.assertEqual(status["jobs"][0]["steps"],4)

    def test_upgrade_from_existing_inboxes_and_deck_cleanup(self):
        feedback = self.comment()
        b = self.bind()
        pair = self.send(b)
        with self.db.db() as db:
            db.executescript("DROP TABLE agent_runs;DROP TABLE agent_receipts;DROP TABLE agent_events;")
        self.db = Store(self.db.path)
        jobs = {j["id"]:j["phase"] for j in self.status()["jobs"]}
        self.assertEqual(jobs,{pair:"processing",feedback["id"]:"queued"})
        self.cancel(pair)
        self.cancel(feedback["id"])
        task = self.begin()
        self.run_op("step",task,base=1,request=uid(),edits=title("临时文件"))
        with self.db.db() as db:
            db.execute("DELETE FROM decks WHERE id=?",(self.key,))
            for table in ("agent_runs","agent_events","agent_receipts"):
                self.assertEqual(db.execute("SELECT count(*) FROM "+table).fetchone()[0],0)

    def test_separate_decks_and_parallel_cancellation(self):
        other = self.db.create(blank("第二份"))
        a,b = self.begin(),self.begin()
        self.assertEqual(live.status(self.db,other,self.room)["jobs"],[])
        with self.assertRaises(ValueError): live.cancel(self.db,other,self.room,a)
        self.cancel(a)
        self.run_op("step",b,base=0,request=uid(),edits=title("只改另一个任务"))
        self.assertEqual(self.state()["revision"],1)
        self.assertEqual(self.db.state(other)["revision"],0)

    def test_model_repair_stops_immediately_after_interrupt(self):
        feedback = self.comment()
        def first(*args):
            self.cancel(feedback["id"])
            return "not valid JSON"
        with patch("model_profiles.chat",side_effect=first) as call, self.assertRaises(Conflict):
            agent_worker.process_one(self.db,self.key,feedback,"http://localhost","test","",config={})
        self.assertEqual(call.call_count,1)
        self.assertEqual(self.state()["revision"],1)

    def test_one_step_agent_does_not_change_the_portable_data_model(self):
        task = self.begin()
        before = self.db.portable(self.key)
        self.run_op("progress",task,slide="p1",object="label")
        self.cancel(task)
        self.assertEqual(self.db.portable(self.key),before)
        self.assertNotIn(task,json.dumps(before))


class EditorConnectionTests(unittest.TestCase):
    def test_editor_can_disconnect_while_server_waits_for_next_poll(self):
        from studio import HTTP
        import io
        from unittest.mock import Mock
        for error in (ConnectionAbortedError, ConnectionResetError):
            handler = HTTP.__new__(HTTP)
            handler.rfile = Mock()
            handler.rfile.readline.side_effect = error()
            handler.wfile = io.BytesIO()
            handler.raw_requestline = b"GET /api/agent/status HTTP/1.1\r\n"
            handler.close_connection = False
            handler.handle_one_request()
            self.assertTrue(handler.close_connection)
            self.assertEqual(handler.wfile.getvalue(), b"")

    def test_request_failure_after_dispatch_still_propagates(self):
        from studio import HTTP
        import io
        from unittest.mock import Mock
        handler = HTTP.__new__(HTTP)
        handler.rfile = io.BytesIO(b"POST /api/agent/cancel HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
        handler.wfile = io.BytesIO()
        handler.do_POST = Mock(side_effect=ConnectionAbortedError())
        with self.assertRaises(ConnectionAbortedError):
            handler.handle_one_request()
        handler.do_POST.assert_called_once()
