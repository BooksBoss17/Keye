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

    def test_marked_lasso_sends_matching_objects_only(self):
        from native_tools import Draft
        doc = blank("手绘标记")
        page = doc["slides"]["p1"]
        add_element(page, element(text="圈中",x=10,y=60,w=40,h=20), "a")
        add_element(page, element(text="凹角外",x=70,y=60,w=30,h=20), "b")
        add_element(page, element(text="横跨",x=12,y=14,w=110,h=10), "c")
        key = self.store.create(doc)
        ctx = dict(slide="p1", selection=[], step=0, region=[0,0,120,96],
                   mark=dict(type="freehand",points=[[0,0],[120,0],[120,30],[35,30],[35,96],[0,96]]))
        self.store.transact(key,dict(op="comment",request=uid(),base=0,context=ctx,message="只核对形状内的内容"))
        feedback = self.store.state(key)["feedback"][-1]
        self.assertEqual(feedback["context"]["selection"], ["a","c"])
        self.assertEqual(Draft(doc,feedback["context"]).allowed,{"a","c"})
        self.key = key
        self.run_model(feedback, [])
        self.assertEqual(self.model_context["context"]["mark"],ctx["mark"])
        self.assertEqual(self.model_context["page"]["order"],["a","c"])
        self.assertNotIn("凹角外",str(self.model_context))

    def test_empty_mark_does_not_expand_to_bounding_rect(self):
        from native_tools import Draft
        from agent_worker import edit_context
        doc = blank("空标记")
        page = doc["slides"]["p1"]
        add_element(page,element(text="不要带上",x=80,y=80,w=24,h=22),"b")
        ctx = session_link.marked_context(dict(slide="p1",region=[0,0,120,120],selection=[],
            mark=dict(type="freehand",points=[[0,0],[120,0],[0,120]])),page)
        self.assertFalse(ctx["selection"])
        self.assertTrue(Draft(doc,ctx).readonly)
        self.assertNotIn("不要带上",str(edit_context(doc,ctx,"只核对")[-1]))

    def test_mark_checks_rotated_object_edges_and_input(self):
        page = slide("旋转")
        add_element(page,element(text="竖直",x=50,y=90,w=100,h=20,rotation=90),"a")
        ctx = dict(slide="p1",selection=[],region=[96,58,8,10],mark={"type":"rect"})
        self.assertEqual(session_link.marked_context(ctx,page)["selection"],["a"])
        self.assertFalse(session_link.marked_context(dict(ctx,region=[51,91,8,6]),page)["selection"])
        for bad in [dict(ctx,scope="deck"),dict(ctx,region=[0,0,1,0]),dict(ctx,selection=["a"]),
                    dict(ctx,mark={"type":"freehand","points":[[96,58],[104,68],[96,58]]}),
                    dict(ctx,mark={"type":"freehand","points":[[0,0]]*257})]:
            with self.assertRaises(ValueError):
                session_link.marked_context(bad,page)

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

    def test_direct_scope_repair_keeps_the_claimed_page(self):
        self.store.transact(self.key, dict(op="edit", request=uid(), base=0, edits=self.new_page))
        self.store.transact(self.key, dict(op="comment", request=uid(), base=1, message="改第2页标题",
                            context=dict(slide="second", scope="page", selection=[])))
        feedback = self.store.state(self.key)["feedback"][-1]
        calls = []
        def chat(config, messages, timeout):
            content = json.loads(messages[1]["content"])
            calls.append((len(messages), content))
            target = "p1" if len(calls) == 1 else "second"
            return json.dumps(dict(reply="处理", edits=[dict(path=["slides",target,"title"],value="核对")]))
        before = self.store.state(self.key)["deck"]["slides"]["p1"]
        with patch("agent_worker.model_profiles.chat", side_effect=chat):
            process_one(self.store,self.key,feedback,"https://example.org","test","",config={})
        self.assertEqual([n for n,_ in calls], [2,4])
        for _,content in calls:
            self.assertEqual(content["pagePath"], ["slides","second"])
            self.assertNotIn("deck",content)
        state = self.store.state(self.key)
        self.assertEqual(state["deck"]["slides"]["p1"],before)
        self.assertEqual(state["deck"]["slides"]["second"]["title"],"核对")
        self.assertEqual(state["feedback"][-1]["state"],"resolved")

    def test_direct_repair_replaces_array_without_using_a_numeric_path(self):
        doc = blank("当前页演示")
        add_element(doc["slides"]["p1"], element(text="初始提问"), "ask")
        self.key = self.store.create(doc)
        self.store.transact(self.key, dict(op="comment", request=uid(), base=0, message="改字并分步显示",
                            context=dict(slide="p1",scope="page",selection=[])))
        feedback = self.store.state(self.key)["feedback"][-1]
        calls = []
        step = dict(target="ask",effect="appear",trigger="click",duration=0.3,delay=0)
        def chat(config, messages, timeout):
            request = json.loads(messages[1]["content"])
            example = request["pathExamples"]
            self.assertEqual(example["steps"], ["slides","p1","steps"])
            self.assertEqual(example["textExample"], ["slides","p1","elements","ask","text"])
            calls.append(len(messages))
            if len(calls)==1:
                edits = [dict(path=example["textExample"],value="不能提前提交"),
                         dict(path=example["steps"]+[0],value=step)]
            else:
                self.assertIn("完整的新数组",messages[-1]["content"])
                self.assertEqual(self.store.state(self.key)["deck"]["slides"]["p1"]["elements"]["ask"]["text"],"初始提问")
                edits = [dict(path=example["textExample"],value="核对问题"),dict(path=example["steps"],value=[step])]
            return json.dumps(dict(edits=edits,reply="已处理"))
        with patch("agent_worker.model_profiles.chat",side_effect=chat):
            process_one(self.store,self.key,feedback,"localhost","fixture","",config={})
        self.assertEqual(calls,[2,4])
        page=self.store.state(self.key)["deck"]["slides"]["p1"]
        self.assertEqual(page["elements"]["ask"]["text"],"核对问题")
        self.assertEqual(page["steps"][0]["target"],"ask")

    def test_direct_page_repeated_escape_is_rejected(self):
        from authoring import ScopeError
        feedback = self.feedback("page")
        answer = json.dumps(dict(reply="跨页", edits=self.new_page))
        with patch("agent_worker.model_profiles.chat",return_value=answer) as call:
            with self.assertRaises(ScopeError):
                process_one(self.store,self.key,feedback,"https://example.org","test","",config={})
            self.assertEqual(call.call_count,2)
        self.assertEqual(self.store.state(self.key)["deck"]["order"],["p1"])

    def test_direct_invalid_type_repair_names_the_field(self):
        feedback = self.feedback("deck")
        requests = []
        def chat(config,messages,timeout):
            requests.append(json.loads(json.dumps(messages)))
            page = slide("测试页面")
            item = element("shape" if len(requests)==1 else "rect",text="",name="背景")
            add_element(page,item,"part")
            return json.dumps(dict(reply="图形",edits=[dict(path=["slides","p1"],value=page)]))
        with patch("agent_worker.model_profiles.chat",side_effect=chat):
            process_one(self.store,self.key,feedback,"https://example.org","test","",config={})
        self.assertEqual(len(requests),2)
        examples = json.loads(requests[0][1]["content"])["examples"]
        self.assertEqual(examples["textExample"]["type"],"text")
        self.assertEqual(examples["rectExample"]["type"],"rect")
        self.assertIn("part",requests[1][-1]["content"])
        self.assertIn("type",requests[1][-1]["content"])
        self.assertIn("rect",requests[1][-1]["content"])
        self.assertEqual(self.store.state(self.key)["deck"]["slides"]["p1"]["elements"]["part"]["type"],"rect")

    def test_direct_rich_path_stops_at_run_id(self):
        doc=blank("单页修改")
        rich={"version":1,"paragraphs":[{"id":"p","runs":[{"id":"r","kind":"text","text":"原句"}]}]}
        add_element(doc["slides"]["p1"],element(text="原句",richText=rich),"part")
        self.key=self.store.create(doc)
        self.store.transact(self.key,dict(op="comment",request=uid(),base=0,message="替换正文",
                            context=dict(slide="p1",scope="page",selection=["part"])))
        feedback=self.store.state(self.key)["feedback"][-1]
        def chat(config,messages,timeout):
            path=["slides","p1","elements","part","richText","r"]
            if len(messages)==2:
                return json.dumps(dict(reply="改字",edits=[dict(path=path+["text"],value="新句")]))
            self.assertIn("第 1 项",messages[-1]["content"])
            self.assertIn("第六段",messages[-1]["content"])
            self.assertIn("expected",messages[-1]["content"])
            return json.dumps(dict(reply="改字",edits=[dict(path=path,value=dict(text="新句",expected="原句"))]))
        with patch("agent_worker.model_profiles.chat",side_effect=chat) as call:
            process_one(self.store,self.key,feedback,"localhost","fixture","",config={})
        self.assertEqual(call.call_count,2)
        obj=self.store.state(self.key)["deck"]["slides"]["p1"]["elements"]["part"]
        self.assertEqual(obj["richText"]["paragraphs"][0]["runs"][0]["text"],"新句")

    def test_direct_bad_run_kind_is_repaired_without_losing_text(self):
        feedback = self.feedback("deck")
        requests = []
        def chat(config,messages,timeout):
            requests.append(json.loads(json.dumps(messages)))
            page = slide("板书")
            run = {"id":"r1", "text":"相似三角形"}
            run["type" if len(requests)==1 else "kind"] = "text"
            rich = {"version":1,"paragraphs":[{"id":"para","runs":[run]}]}
            add_element(page,element(text="相似三角形",richText=rich),"part")
            return json.dumps(dict(reply="修改内容",edits=[dict(path=["slides","p1"],value=page)]))
        with patch("agent_worker.model_profiles.chat",side_effect=chat):
            process_one(self.store,self.key,feedback,"https://example.org","test","",config={})
        self.assertEqual(len(requests),2)
        self.assertIn('"kind":"text"',requests[1][-1]["content"])
        obj = self.store.state(self.key)["deck"]["slides"]["p1"]["elements"]["part"]
        self.assertEqual(obj["richText"]["paragraphs"][0]["runs"][0]["text"],"相似三角形")

    def test_direct_invalid_text_cannot_commit_the_rest(self):
        feedback = self.feedback("page")
        bad = slide("不应出现")
        add_element(bad,element(text=["内容"]),"label")
        answer = json.dumps(dict(reply="不应写入", edits=[dict(path=["slides","p1"],value=bad)]))
        with patch("agent_worker.model_profiles.chat",return_value=answer) as call:
            process_one(self.store,self.key,feedback,"https://example.org","test","",config={})
        self.assertEqual(call.call_count,2)
        state = self.store.state(self.key)
        self.assertNotEqual(state["deck"]["slides"]["p1"]["title"],"不应出现")
        self.assertEqual(state["feedback"][-1]["state"],"needs_input")
        self.assertIn("text",state["feedback"][-1]["reply"])

    def test_direct_plain_equation_uses_an_editable_math_object(self):
        sample = slide("注水")
        add_element(sample,element(text="V=20+5t"),"volume")
        add_element(sample,element(text="a/b"),"ratio")
        add_element(sample,element(text="m/s"),"speed")
        add_element(sample,element(text="2026/12"),"date")
        add_element(sample,element(text="单位和条件保持不变"),"prompt")
        self.run_model(self.feedback("deck"),[{"path":["slides","p1"],"value":sample}])
        row = self.store.state(self.key)["deck"]["slides"]["p1"]["elements"]
        self.assertEqual(row["volume"]["type"],"formula")
        self.assertIn("oMath",row["volume"]["omml"])
        self.assertIn("m:f",row["ratio"]["omml"])
        for name in ("speed","date","prompt"):
            self.assertEqual(row[name]["type"],"text")

    def test_direct_adaptive_expansion_drops_page_restriction(self):
        self.store.transact(self.key, dict(op="edit", request=uid(), base=0, edits=self.new_page))
        self.store.transact(self.key, dict(op="comment",request=uid(),base=1,message="修改两页",
                            context={"slide":"second","scope":"deck","adaptive":True,"selection":[]}))
        feedback = self.store.state(self.key)["feedback"][-1]
        def chat(config, messages, timeout):
            ctx=json.loads(messages[1]["content"])
            if "deck" not in ctx:
                self.assertEqual(ctx["pagePath"],["slides","second"])
                return '{"needsDeck":true}'
            self.assertNotIn("pagePath",ctx)
            self.assertNotIn("pathExamples",ctx)
            return json.dumps(dict(reply="已改",edits=[dict(path=["slides",k,"title"],value="测试") for k in ("p1","second")]))
        with patch("agent_worker.model_profiles.chat",side_effect=chat) as call:
            process_one(self.store,self.key,feedback,"https://example.org","test","",config={})
        self.assertEqual(call.call_count,2)
        self.assertTrue(all(s["title"]=="测试" for s in self.store.state(self.key)["deck"]["slides"].values()))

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
