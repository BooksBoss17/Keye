import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str((Path(__file__).resolve().parents[1])))
from agent_worker import process_one
from deck import Conflict, add_element, blank, element, slide, uid
from mcp_stdio import TOOLS
from studio import agent_call
from store import Store
import session_link


class AuthoringTests(unittest.TestCase):
    def test_current_page_replacement_is_not_a_cross_page_request(self):
        from authoring import check_reply_scope, ScopeError
        ctx = {"slide": "p4", "scope": "page"}
        for change in ({"value": slide("讲解")}, {"remove": True}):
            with self.assertRaisesRegex(ScopeError, "当前页.*按字段修改"):
                check_reply_scope(ctx, [dict(path=["slides","p4"], **change)])
        with self.assertRaisesRegex(ScopeError, "超出当前页"):
            check_reply_scope(ctx, [{"path":["slides","p5","title"],"value":"不应修改"}])
        check_reply_scope(ctx, [{"path":["slides","p4",k],"value":"说明"} for k in ("title","notes")])
        check_reply_scope(ctx, [{"path":["slides","p4"],"value":slide("整页")}], allow_page_replacement=True)

    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.store = Store(Path(work.name) / "library.sqlite")
        self.created = agent_call(self.store, "create", {"title": "试稿", "width": 800, "height": 800})
        self.key = self.created["id"]
        self.new_page = [{"path": ["slides", "second"], "value": slide("第二页")},
                         {"path": ["order"], "value": ["p1", "second"]}]

    def feedback(self, scope=None):
        ctx = {"slide": "p1", "selection": [], "region": [15, 20, 180, 96], "step": 0}
        if scope is not None:
            ctx["scope"] = scope
        state = self.store.state(self.key)
        self.store.transact(self.key, dict(op="comment", request=uid(), base=state["revision"],
                            context=ctx, message="制作演示"))
        return self.store.state(self.key)["feedback"][-1]

    def run_model(self, feedback, edits):
        def complete(request, timeout):
            messages = json.loads(request.data)["messages"]
            self.model_context = json.loads(messages[1]["content"])
            self.system = messages[0]["content"]
            result = json.dumps({"reply": "已处理", "edits": edits})
            return io.BytesIO(json.dumps({"choices": [{"message": {"content": result}}]}).encode())

        with patch("agent_worker.urlopen", side_effect=complete):
            process_one(self.store, self.key, feedback, "http://localhost", "fixture", "")

    def test_mcp_contract_is_early_and_shared(self):
        guide = self.created["authoring"]
        self.assertNotIn("用户已明确选中",guide["instructions"])
        self.assertEqual(guide, agent_call(self.store, "catalog", {"section": "authoring", "id": self.key}))
        self.assertEqual(guide["canvas"], {"width": 800, "height": 800})
        self.assertEqual(guide["componentExample"]["h"], 800)
        self.assertEqual(agent_call(self.store, "inspect", {"id": self.key, "slide": "p1"})["canvas"], guide["canvas"])
        self.assertEqual(len(TOOLS), 14)
        manifest = json.loads((Path(__file__).resolve().parents[1] / "plugin/tools.json").read_bytes())
        self.assertEqual(manifest, [{"name":"studio_"+k, "description":desc, "inputSchema":schema}
                                    for k,(desc,schema) in TOOLS.items()])
        with self.assertRaises(ValueError):
            agent_call(self.store, "create", {"title":"无效", "height": -1})

    def test_api_deck_and_legacy_page_scopes(self):
        self.run_model(self.feedback("deck"), self.new_page)
        self.assertEqual(self.store.state(self.key)["deck"]["order"], ["p1","second"])
        self.assertIn("整稿", self.system)
        self.assertIn("deck", self.model_context)
        for scope in (None, "page", "scene"):
            with self.subTest(scope=scope), self.assertRaisesRegex(ValueError, "当前页"):
                self.run_model(self.feedback(scope), [{"path":["slides","second","title"],"value":"越界"}])
            self.assertNotIn("deck", self.model_context)
            self.assertNotIn("page", self.model_context)
            self.assertEqual(self.model_context["canvas"], {"width":800, "height":800})
            self.assertEqual(self.model_context["context"]["region"], [15,20,180,96])
        with self.assertRaises(ValueError):
            self.feedback("unexpected")

    def test_api_uses_the_revision_at_send_time(self):
        feedback = self.feedback("deck")
        self.store.transact(self.key, dict(op="edit", request=uid(), base=1,
                            edits=[{"path":["slides","p1","title"],"value":"人的修改"}]))
        with self.assertRaises(Conflict):
            self.run_model(feedback, [{"path":["slides","p1","title"],"value":"模型修改"}])
        self.assertEqual(self.store.state(self.key)["deck"]["slides"]["p1"]["title"],"人的修改")

    def test_auto_uses_only_current_page_until_model_requests_deck(self):
        self.store.transact(self.key, dict(op="edit", request=uid(), base=0, edits=self.new_page))
        ctx = dict(slide="p1", scope="deck", adaptive=True, selection=[])
        self.store.transact(self.key, dict(op="comment", request=uid(), base=1, context=ctx, message="调整第二页"))
        feedback = self.store.state(self.key)["feedback"][-1]
        requests = []

        def chat(config, messages, timeout):
            requests.append(json.loads(messages[1]["content"]))
            if len(requests) == 1:
                return '{"needsDeck":true}'
            return json.dumps(dict(edits=[dict(path=["slides","second","title"], value="修改后")], reply="完成"))

        with patch("agent_worker.model_profiles.chat", side_effect=chat):
            process_one(self.store, self.key, feedback, "localhost", "test", "", config={})
        self.assertEqual(len(requests), 2)
        self.assertNotIn("deck", requests[0])
        self.assertEqual(requests[0]["pages"][1]["id"], "second")
        self.assertEqual(requests[1]["deck"]["slides"]["second"]["title"], "第二页")
        self.assertEqual(self.store.state(self.key)["deck"]["slides"]["second"]["title"], "修改后")

    def test_layer_preference_frozen_for_mcp_and_feedback(self):
        deck = blank("图层测试")
        for layer in ("a","b","c"):
            add_element(deck["slides"]["p1"], element(name="同名图层", text=layer), layer)
        key = self.store.create(deck)
        room = uid()
        pair = session_link.pair(self.store, session_link.issue(self.store,key,room)["code"], "Codex")
        ctx = dict(slide="p1", scope="deck", adaptive=True, selection=["a","c"])
        for enabled in (True, False):
            self.store.workspace_options({"sendSelection":enabled})
            base = self.store.state(key)["revision"]
            session_link.send(self.store,key,room,pair["link"],uid(),"修改图层",base,ctx)
            self.store.transact(key,dict(op="comment",request=uid(),base=base,context=ctx,message="修改图层"))
            self.store.workspace_options({"sendSelection":not enabled})
            item = session_link.receive(self.store,pair["credential"],0)
            expected = ["a","c"] if enabled else []
            self.assertEqual(item["context"]["selection"], expected)
            self.assertEqual(self.store.state(key)["feedback"][-1]["context"]["selection"], expected)
            self.assertTrue(item["context"]["adaptive"])
            self.assertIn("最小修改范围", item["authoring"]["instructions"])
            self.assertEqual([obj["id"] for obj in item["objects"]], expected or ["a","b","c"])
            session_link.reply(self.store,pair["credential"],item["feedbackId"],"完成")

    def test_page_feedback_rejects_cross_page_edits(self):
        feedback = self.feedback()
        with self.assertRaisesRegex(ValueError, "当前页"):
            self.store.transact(self.key, dict(op="edit", request=uid(), base=1,
                                feedbackId=feedback["id"], reply="完成", edits=self.new_page))
        self.assertEqual(self.store.state(self.key)["deck"]["order"], ["p1"])

    def test_model_format_repair_is_bounded_and_atomic(self):
        feedback = self.feedback("deck")
        first = '{"edits":[{"path":["order"],"value":["missing"]}],"reply":"尝试"}'
        good = json.dumps({"edits": self.new_page, "reply": "完成"})
        def response(text):
            return io.BytesIO(json.dumps({"choices":[{"message":{"content":text}}]}).encode())
        with patch("agent_worker.urlopen",side_effect=[response(first),response(good)]) as mock:
            process_one(self.store,self.key,feedback,"http://localhost","test","")
            self.assertEqual(len(json.loads(mock.call_args.args[0].data)["messages"]),4)
        self.assertEqual(self.store.state(self.key)["deck"]["order"],["p1","second"])
        feedback = self.feedback("scene")
        with patch("agent_worker.urlopen",side_effect=[response("invalid"),response("invalid")]) as mock:
            process_one(self.store,self.key,feedback,"http://localhost","test","")
            self.assertEqual(mock.call_count,2)
        self.assertEqual(self.store.state(self.key)["feedback"][-1]["state"],"needs_input")
        self.assertEqual(self.store.state(self.key)["deck"]["order"],["p1","second"])

    def test_workbuddy_whole_deck_message_from_page_six_and_followup(self):
        doc = blank("范围验证")
        for i in range(1, 9):
            pid = "p"+str(i)
            page = slide("第%d页"%i)
            add_element(page, element(text="卡片 %d"%i), "title")
            if i == 6:
                page["steps"] = [dict(target="title",effect="in-Fade",trigger="click",delay=0,duration=.4)]
            doc["slides"][pid] = page
            if i>1:
                doc["order"].append(pid)
        key = self.store.create(doc)
        room = uid()
        paired = session_link.pair(self.store,session_link.issue(self.store,key,room)["code"],"WorkBuddy")
        token = paired["credential"]
        ctx = dict(slide="p6",scope="deck",selection=[],step=0)
        for message in ("有分步骤展示吗？","根据幻灯片内容进行分步播放"):
            fid = session_link.send(self.store,key,room,paired["link"],uid(),message,0,ctx)["id"]
            item = session_link.receive(self.store,token,0)
            self.assertEqual(item["message"],message)
            self.assertEqual(item["scopeInfo"]["mode"],"deck")
            self.assertIn("全部幻灯片",item["next"])
            overview = item["scopeInfo"]["pages"]
            self.assertEqual([p["number"] for p in overview],list(range(1,9)))
            self.assertEqual([p["clicks"] for p in overview],[0,0,0,0,0,1,0,0])
            self.assertEqual(overview[7]["excerpt"],"卡片 8")
            self.assertEqual(item["context"]["pageNumber"],6)
            session_link.ack(self.store,token,fid)
            edits = [] if message.endswith("？") else [
                dict(path=["slides",r["id"],"steps"],value=doc["slides"]["p6"]["steps"]) for r in overview if not r["clicks"]]
            session_link.reply(self.store,token,fid,"已检查八页",edits=edits)
            self.assertEqual(self.store.state(key)["revision"],int(bool(edits)))
        self.assertTrue(all(p["steps"] for p in self.store.state(key)["deck"]["slides"].values()))
        for target in (dict(ctx,adaptive=True),dict(slide="p6",selection=[])):
            fid=session_link.send(self.store,key,room,paired["link"],uid(),"改小标题",1,target)["id"]
            item=session_link.receive(self.store,token,0)
            self.assertNotIn("pages",item["scopeInfo"])
            self.assertNotIn("全部幻灯片",item["next"])
            session_link.reply(self.store,token,fid,"收到")

    def test_bound_session_preserves_scope_and_idempotent_reply(self):
        room = uid()
        paired = session_link.pair(self.store, session_link.issue(self.store,self.key,room)["code"], "DSH")
        cred = paired["credential"]
        ctx = {"slide":"p1","selection":[],"scope":"deck"}
        fid = session_link.send(self.store, self.key, room, paired["link"], uid(), "整稿", 0, ctx)["id"]
        item = session_link.receive(self.store, cred, 0)
        self.assertEqual(item["authoring"], self.created["authoring"])
        self.assertEqual(item["pages"], [{"id":"p1","title":"第一页"}])
        result = session_link.reply(self.store,cred,fid,"完成",edits=self.new_page)
        self.assertEqual(result,session_link.reply(self.store,cred,fid,"完成",edits=self.new_page))
        del ctx["scope"]
        fid = session_link.send(self.store,self.key,room,paired["link"],uid(),"修字",result["revision"],ctx)["id"]
        self.assertNotIn("authoring",session_link.receive(self.store,cred,0))
        with self.assertRaisesRegex(ValueError,"当前页"):
            session_link.reply(self.store,cred,fid,"越界",edits=self.new_page)
