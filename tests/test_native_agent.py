"""Deterministic regression for the editor's native agent. No account or installed client required."""
import json,sys,tempfile,threading,unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import native_agent as na,native_gateway as gateway,model_profiles,agent_worker,agent_inbox
from native_tools import Draft
from deck import blank,element,slide,add_element,apply_edits,uid,Conflict
from store import Store

def deck():
    doc=blank("测试")
    for k,x in (("a",20),("b",480)):
        add_element(doc["slides"]["p1"],element(text="初始"+k,x=x,y=75,w=200,h=40),k)
    doc["order"].append("p2");doc["slides"]["p2"]=slide("第二页")
    return doc
def change(text="新文字",key="a"):
    return dict(path=["slides","p1","elements",key,"text"],value=text)
def step(k):
    return dict(target=k,effect="appear",trigger="click",duration=0,delay=0)
def model_request(turn):
    return dict(tools=turn.specs)
def model_reply(content="已完成",tools=None):
    return dict(choices=[dict(message=dict(content=content,tool_calls=tools))])
def call(name,**args):
    return dict(type="function",function=dict(name=gateway.PREFIX+name,arguments=json.dumps(args)))
class DraftChecks(unittest.TestCase):
    def setUp(self):
        self.doc=deck()
        self.d=Draft(self.doc,dict(slide="p1",selection=["a"]))
    def test_single_selection_limited(self):
        self.assertEqual(self.d.observe({})["slide"]["order"],["a"])
        with self.assertRaises(ValueError):self.d.observe(dict(object="b"))
        with self.assertRaises(ValueError):self.d.edit([change(key="b")])
        with self.assertRaises(ValueError):self.d.edit([dict(path=["slides","p1","title"],value="跨选区")])
        self.assertTrue(self.d.rejected)
    def test_seen_then_edits_are_isolated(self):
        with self.assertRaises(ValueError):self.d.edit([change()])
        self.d.observe({})
        self.assertTrue(self.d.edit([change()])["valid"])
        self.assertEqual(self.d.observe(dict(object="a"))["value"]["text"],"新文字")
        self.assertEqual(self.doc,deck())
        self.d.edit([change("最终")])
        self.assertEqual(self.d.doc,apply_edits(self.doc,self.doc,self.d.edits,authored=True))
    def test_selection_keeps_unrelated_animation_steps(self):
        self.doc['slides']['p1']['steps']=[step('b'),step('a')]
        self.d.observe({})
        with self.assertRaises(ValueError):self.d.edit([dict(path=['slides','p1','steps'],value=[step('b')])])
        self.d.edit([dict(path=['slides','p1','steps'],value=[dict(step("a"),effect="fade")])])
        self.assertEqual(self.d.doc['slides']['p1']['steps'][0],step("b"))
    def test_whole_deck_is_explicit(self):
        with self.assertRaises(ValueError):self.d.observe(dict(page="p2"))
        d=Draft(self.doc,dict(slide="p1",selection=[],scope="deck"))
        self.assertEqual(len(d.call("list_slides",{})),2)
        d.observe(dict(page="p2"))
        self.assertTrue(d.edit([dict(path=["slides","p2","title"],value="新页")])["valid"])
    def test_region_never_redirects_to_entire_page(self):
        d=Draft(self.doc,dict(slide="p1",region=[1,1,10,10]))
        self.assertTrue(d.readonly)
        self.assertEqual(d.observe({})["slide"]["elements"],{})
        self.assertNotIn("edit_draft",[i["name"]for i in d.tools])
    def test_disallow_unknown_assets(self):
        self.d.observe({})
        item=element("image",asset="0"*64)
        with self.assertRaises(ValueError):self.d.edit([dict(path=["slides","p1","elements","a"],value=item)])
    def test_invalid_second_step_prevents_partial_commit(self):
        self.d.observe({})
        self.d.edit([change()])
        with self.assertRaises(ValueError):self.d.edit([dict(path=["slides","p1","elements","a","w"],value=-1)])
        self.assertFalse(self.d.inspect()["valid"])
        self.assertEqual(self.doc,deck())
    def test_readonly_only_registered_controls(self):
        d=Draft(self.doc,dict(slide="p1"),readonly=True)
        with self.assertRaises(ValueError):d.call("edit_draft",dict(edits=[change()]))
        with self.assertRaises(ValueError):d.call("read",dict(path="x"))
    def test_preview_opt_in_and_budget(self):
        d=Draft(self.doc,dict(slide="p1"),preview=lambda *_:{"synthetic":True})
        with self.assertRaises(ValueError):d.call("preview_slide",{"page":"p2"})
        for _ in range(2):self.assertTrue(d.call('preview_slide',{})['rendered'])
        with self.assertRaises(ValueError):d.call("preview_slide",{})
    def test_authoring_examples_available(self):
        guide=self.d.call("authoring_guide",{})
        for k in ['textExample','slideExample','componentExample','stepExample']:
            self.assertIn(k,guide)

class GatewayChecks(unittest.TestCase):
    def setUp(self):
        self.draft=Draft(deck(),dict(slide="p1",selection=[]))
        self.turn=gateway.Turn(dict(endpoint='http://127.0.0.1:1',key='sample',model='fixture'),self.draft,{},[],[],lambda:None,lambda *a:None)
        self.body=model_request(self.turn)
    def test_output_default_and_manual_limit(self):
        payload=lambda **opts:gateway.payload_for({**self.turn.config,**opts},[],[])
        self.assertNotIn("max_tokens",payload())
        self.assertEqual(payload(output=14000)["max_tokens"],14000)
        self.assertEqual(payload(output=60000)["max_tokens"],60000)
        official=dict(endpoint="https://api.deepseek.com/v1",model="deepseek-flash")
        self.assertEqual(payload(**official)["max_tokens"],393216)
        self.assertEqual(payload(**official,output=32000)["max_tokens"],32000)
        self.assertNotIn("max_tokens",payload(model=official["model"]))
        for engine in ["native","direct"]:
            spec=model_profiles.reasoning.options(**official,engine=engine)
            self.assertEqual((spec["contextWindow"],spec["defaultOutput"]),(1048576,393216))

    def test_cumulative_usage_does_not_shrink_window(self):
        self.turn.usage=1200000
        with patch.object(gateway,"request",return_value=model_reply("好")):
            self.assertEqual(self.turn.model(self.body),([],"好"))

    def test_recover_invalid_tool_json_without_partial_effects(self):
        broken=call("edit_draft")
        broken["function"]["arguments"]='{"edits": ['
        with patch.object(gateway,"request",side_effect=[model_reply(tools=[broken]),model_reply("已恢复")]):
            self.assertEqual(self.turn.model(self.body),([],"已恢复"))
        self.assertFalse(self.turn.pending or self.draft.edits)
        self.assertEqual(self.turn.recoveries,1)

    def test_deepseek_tool_round_keeps_required_reasoning_field(self):
        for host,effort,content,expected in [
                ("https://api.deepseek.com","max",None,""),
                ("https://api.deepseek.com","high","fixture","fixture"),
                ("https://api.deepseek.com","none",None,None),
                ("http://127.0.0.1","max",None,None)]:
            self.setUp()
            self.turn.config.update(endpoint=host,model="deepseek-flash",effort=effort)
            result=model_reply(tools=[call("read_slide")])
            if content:result["choices"][0]["message"]["reasoning_content"]=content
            with patch.object(gateway,"request",return_value=result):
                self.turn.model(self.body)
            self.assertEqual(self.turn.messages[-1].get("reasoning_content"),expected)

    def test_gateway_failure_during_wait_wins_over_acp(self):
        driver=na.Driver.__new__(na.Driver)
        driver.turn=self.turn
        driver.counter=0
        driver.deadline=na.time.monotonic()+30
        driver.send=lambda _:None
        class Failure:
            def get(_,timeout):
                self.turn.failure=gateway.NativeError("第 3 轮模型接口返回 HTTP 429")
                return {"id":1,"error":{"message":"private details"}}
        driver.results=Failure()
        with self.assertRaisesRegex(gateway.NativeError,"HTTP 429"):
            driver.call("session/prompt",{})

    def test_truncated_call_never_runs_recovery_uses_original_budget(self):
        self.turn.config.update(output=9000)
        cut=dict(choices=[dict(finish_reason="length",message=dict(content="NEVER_REPLAY",tool_calls=[call("edit_draft",edits=[change()])]))],
                 usage=dict(total_tokens=9145,completion_tokens=9000,completion_tokens_details=dict(reasoning_tokens=9000)))
        with patch.object(gateway,"request",side_effect=[cut,model_reply("恢复完成")]) as requests:
            self.assertEqual(self.turn.model(self.body),([],"恢复完成"))
            self.assertEqual((self.turn.rounds,self.turn.recoveries,self.turn.usage),(2,1,9145))
            self.assertEqual(self.draft.edits,[])
            self.assertNotIn("NEVER_REPLAY",str(self.turn.messages))
            self.assertTrue(all(c.args[1]["max_tokens"]==9000 for c in requests.call_args_list))

    def test_limit_recovery_is_bounded_and_can_be_disabled(self):
        self.turn.config["output"]=32000
        cut=dict(choices=[dict(finish_reason="length")],usage=dict(completion_tokens=32000,
                 completion_tokens_details=dict(reasoning_tokens=32000)))
        with patch.object(gateway,"request",return_value=cut) as requests:
            with self.assertRaisesRegex(gateway.NativeError,"思考用量 32,000"):self.turn.model(self.body)
            self.assertEqual(requests.call_count,2)
        self.turn.config["recover"]=False
        self.turn.recoveries=0
        with patch.object(gateway,"request",return_value=cut) as requests:
            with self.assertRaisesRegex(gateway.NativeError,"输出上限"):self.turn.model(self.body)
            self.assertEqual(requests.call_count,1)

    def test_staged_draft_preserves_work_across_length(self):
        self.draft.observe({})
        first=dict(edits=[change("第一批")],more=True)
        last=dict(edits=[change("第二批","b")],more=False)
        reply=model_reply(tools=[call("edit_draft",**first)])
        reply["choices"][0]["message"]["reasoning_content"]="private fixture"
        cut=dict(choices=[dict(finish_reason="length")])
        responses=[reply,cut,model_reply(tools=[call("edit_draft",**last)]),model_reply("完成")]
        with patch.object(gateway,"request",side_effect=responses):
            self.turn.model(self.body)
            self.assertTrue(self.turn.invoke("edit_draft",first)["ok"])
            self.turn.model(self.body)
            self.assertNotIn("private fixture",str(self.turn.messages))
            self.assertIn("completedBatches",str(self.turn.messages))
            self.assertTrue(self.turn.invoke("edit_draft",last)["ok"])
            self.assertEqual(self.turn.model(self.body),([],"完成"))
        self.assertEqual(self.draft.edits,[*first['edits'],*last['edits']])
        self.assertEqual((self.turn.batches,self.turn.recoveries),(2,1))

    def test_new_batch_can_recover_once_after_a_valid_edit(self):
        self.draft.observe({})
        cut=dict(choices=[dict(finish_reason="length")])
        with patch.object(gateway,"request",return_value=cut) as upstream:
            for i in range(3):
                step=dict(edits=[change("暂存"+str(i))],more=True)
                upstream.side_effect=[cut,model_reply(tools=[call("edit_draft",**step)])]
                self.turn.model(self.body)
                self.assertTrue(self.turn.invoke("edit_draft",step)["ok"])
            upstream.side_effect=None
            with self.assertRaises(gateway.NativeError):self.turn.model(self.body)
            self.assertEqual(upstream.call_count,7)
            self.assertEqual((self.turn.batches,self.turn.recoveries),(3,3))

    def test_incomplete_batches_do_not_commit(self):
        self.draft.observe({})
        step=dict(edits=[change()],more=True)
        with patch.object(gateway,"request",side_effect=[model_reply(tools=[call("edit_draft",**step)]),model_reply()]):
            self.turn.model(self.body)
            self.turn.invoke("edit_draft",step)
            with self.assertRaisesRegex(gateway.NativeError,"未完成"):self.turn.model(self.body)

    def test_filters_and_invalid_json_are_not_replayed(self):
        self.turn.config["recover"]=False
        invalid=call("read_slide")
        invalid["function"]["arguments"]='{"bad":'
        with patch.object(gateway,"request",side_effect=[dict(choices=[dict(finish_reason="content_filter")]),model_reply(tools=[invalid])]) as requests:
            with self.assertRaisesRegex(gateway.NativeError,"拦截"):self.turn.model(self.body)
            with self.assertRaisesRegex(gateway.NativeError,"工具参数"):self.turn.model(self.body)
            self.assertEqual(requests.call_count,2)
        self.assertEqual(self.turn.recoveries,0)

    def test_undeclared_capability_fails_before_network(self):
        with patch.object(gateway,"request")as request:
            with self.assertRaises(gateway.NativeError):self.turn.model(dict(tools=self.turn.specs+[call("bogus")]))
            request.assert_not_called()
    def test_tool_argument_receipts_are_single_use(self):
        with patch.object(gateway,'request',return_value=model_reply(tools=[call("read_slide",page='p1')])):
            self.turn.model(self.body)
        with self.assertRaises(gateway.NativeError):self.turn.invoke("read_slide",{"page":"p2"})
        self.assertTrue(self.turn.invoke("read_slide",dict(page="p1"))["ok"])
        with self.assertRaises(gateway.NativeError):self.turn.invoke("read_slide",dict(page="p1"))
    def test_cannot_finalize_failed_draft(self):
        bad=call("edit_draft",edits=[change()])
        with patch.object(gateway,"request",side_effect=[model_reply(tools=[bad]),model_reply()]):
            self.turn.model(self.body)
            self.assertFalse(self.turn.invoke("edit_draft",dict(edits=[change()]))["ok"])
            with self.assertRaises(gateway.NativeError):self.turn.model(self.body)
    def test_multiple_writes_must_be_sequential(self):
        batch=[call("edit_draft",edits=[change()]),call("check_draft")]
        with patch.object(gateway,"request",side_effect=[model_reply(tools=batch),model_reply()]):
            with self.assertRaises(gateway.NativeError):self.turn.model(self.body)
        self.assertEqual(self.draft.edits,[])
    def test_turn_and_output_limits(self):
        with patch.object(gateway,"request",return_value=model_reply("a"*16001)):
            with self.assertRaises(gateway.NativeError):self.turn.model(self.body)
            self.turn.rounds=gateway.LIMIT
            with self.assertRaises(gateway.NativeError):self.turn.model(self.body)
    def test_disabled_or_late_callbacks(self):
        self.turn.finished.set()
        with self.assertRaises(gateway.NativeError):self.turn.invoke(None,{})
    def test_isolated_environment(self):
        with tempfile.TemporaryDirectory() as d:
            env=na.environment(Path(d),self.turn)
            self.assertNotIn("sample",env.values())
            self.assertNotIn("DEEPSEEK_API_KEY",env)
            self.assertNotIn("NODE_OPTIONS",env)
            self.assertNotEqual(self.turn.tool_key,self.turn.model_key)

class NativeCommitTests(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.store=Store(Path(tmp.name)/"library.db")
        self.id=self.store.create(deck())
        self.config=dict(name="qa",endpoint="http://127.0.0.1:2",model="dummy",engine="native")
        model_profiles.change(self.store,dict(action="save",**self.config))
        with self.store.db()as db:db.execute("UPDATE model_profiles SET verified=1")
        self.profile=model_profiles.listing(self.store)[0]
        self.stop=threading.Event()
        self.room=uid()
    def send(self,message):
        r=agent_inbox.submit(self.store,dict(actor="test",deck=self.id,request=uid(),room=self.room,action="send",channel="api:"+self.profile["id"],base=self.store.state(self.id)["revision"],context=dict(slide="p1",selection=[]),message=message),self.profile["id"])
        self.assertTrue(agent_worker._take_pending(self.store,self.id,r['id']))
        return self.store.state(self.id)["feedback"][-1]
    def run_case(self,after,request="改稿"):
        f=self.send(request)
        def fake(turn):
            turn.draft.observe({})
            turn.draft.call("edit_draft",{"edits":[change()]})
            after()
            return "完成"
        with patch.object(na,"execute",fake):
            na.process(self.store,self.id,f,self.config,self.profile,self.stop)
    def test_manual_edit_discards_draft(self):
        def manual():
            self.store.transact(self.id,dict(op="edit",base=self.store.state(self.id)["revision"],actor="用户",request=uid(),edits=[change("用户输入","b")]))
        with self.assertRaises(Conflict):self.run_case(manual)
        elems=self.store.state(self.id)["deck"]["slides"]["p1"]["elements"]
        self.assertEqual([elems[k]['text']for k in ['a','b']],["初始a","用户输入"])
    def test_changing_key_prevents_commit(self):
        def change_profile():
            model_profiles.change(self.store,{**self.profile,**self.config,"action":"save"})
        with self.assertRaises(Conflict):self.run_case(change_profile)
        self.assertEqual(self.store.state(self.id)["deck"],deck())
    def test_stop_after_edit_before_publish(self):
        with self.assertRaises(agent_worker.WorkerStopped):self.run_case(self.stop.set)
        self.assertEqual(self.store.state(self.id)["deck"],deck())
    def test_legacy_flag_cannot_block_edits(self):
        self.config["readOnly"] = True
        self.run_case(lambda:None)
        self.assertEqual(self.store.state(self.id)["deck"]["slides"]["p1"]["elements"]["a"]["text"],"新文字")
    def test_requesting_advice_protects_draft(self):
        with self.assertRaises(ValueError):self.run_case(lambda:None,"请只给建议，不要修改文稿")
    def test_comment_revision_not_a_slide_change(self):
        self.run_case(lambda:None)
        state=self.store.state(self.id)
        self.assertEqual(state['feedback'][0]['context']['nativeResult']['edits'],1)
        self.assertEqual(state["deck"]["slides"]["p1"]["elements"]["a"]["text"],"新文字")
        self.assertTrue(state["canUndo"])


class LiveApiTest(unittest.TestCase):
    def stream(self,frames,**kwargs):
        from io import BytesIO
        import time
        data=b": keepalive\r\n\r\n"+b"".join(
            b"data: "+json.dumps(obj,ensure_ascii=False).encode()+b"\r\n\r\n" for obj in frames)
        return model_profiles._stream_response(BytesIO(data+b"data: [DONE]\n\n"),kwargs,time.monotonic()+2)

    def chunk(self,delta,stop=None):
        return dict(choices=[dict(index=0,delta=delta,finish_reason=stop)])

    def test_interleaved_calls_and_usage(self):
        def frag(i,fn,args):
            return dict(index=i,id="c"+str(i),function=dict(name=fn,arguments=args))
        parts=[]
        r=self.stream([self.chunk(dict(reasoning_content="查看")),self.chunk(dict(reasoning_content="页面")),
            self.chunk(dict(tool_calls=[frag(1,"list_","{"),frag(0,"read_","{")])),
            self.chunk(dict(tool_calls=[frag(0,"slide",'"page":"p1"}'),frag(1,"slides","}")]),"tool_calls"),
            dict(choices=[],usage={"total_tokens":42})],_display=parts.append)
        msg=r["choices"][0]["message"]
        self.assertEqual(parts,["查看","页面"])
        self.assertEqual(msg["reasoning_content"],"查看页面")
        self.assertEqual([c["function"]["name"]for c in msg["tool_calls"]],["read_slide","list_slides"])
        self.assertEqual(json.loads(msg["tool_calls"][0]["function"]["arguments"]),{"page":"p1"})
        self.assertEqual(r["usage"]["total_tokens"],42)

    def test_broken_display_does_not_change_answer(self):
        def broken(*a):raise OSError()
        r=self.stream([self.chunk(dict(reasoning_content="界面离线")),self.chunk(dict(content="完")),
                       self.chunk(dict(content="成"),"stop")],_display=broken,_count=broken)
        self.assertEqual(r["choices"][0]["message"]["content"],"完成")

    def test_lost_end_never_commits(self):
        with self.assertRaises(model_profiles.ServiceError):
            self.stream([self.chunk(dict(content="看似完整"))])

    def test_key_split_across_frames(self):
        parts=[]
        with self.assertRaises(model_profiles.ServiceError):
            self.stream([self.chunk(dict(reasoning_content=s)) for s in ("开始","sk-","123","45")],
                        key="sk-12345",_display=parts.append)
        self.assertEqual("".join(parts),"开始")

    def test_view_is_ephemeral_and_scoped(self):
        from agent_activity import ApiView
        owner=ApiView()
        view=owner.start("task")
        doc=deck()
        view.staged(doc,[change()],2)
        job=dict(kind="api",phase="editing",id="task")
        status=dict(jobs=[job],options=dict(showAgentEdits=True))
        args=dict(task="task",draftPage=1,batch=2)
        self.assertEqual(owner.render(status,args)["slide"]["title"],"第二页")
        for arg in (dict(task="other"),dict(batch=1),dict(draftPage=2)):
            self.assertFalse(owner.render(status,{**args,**arg}))
        job["kind"]="direct"
        self.assertFalse(owner.render(status,args))
        job["kind"]="api"
        status["options"]["showAgentEdits"]=False
        self.assertFalse(owner.render(status,{}))
        status["options"]["showAgentEdits"]=True
        job["phase"]="cancelled"
        self.assertFalse(owner.render(status,args))
        view.close()
        view.staged(doc,[change()],3)
        self.assertIsNone(view.draft)
        self.assertFalse(view.read(None,True)["running"])

    def test_new_deltas_only(self):
        from agent_activity import ApiView
        view=ApiView().start("a")
        view.event("读取")
        old=view.read(None,True)["cursor"]
        view.thought("<script>")
        view.thought("纯文本")
        self.assertEqual(view.read(old,True)["events"],[["thought","<script>纯文本"]])
        view.thought("x"*250000)
        self.assertTrue(view.read(None,True)["partial"])
        self.assertLessEqual(view.chars,196608)

    def test_direct_preview_does_not_mutate(self):
        from agent_activity import ApiView
        view=ApiView().start("a")
        doc=deck()
        edits=[change()]
        view.staged(doc,edits,1,direct=True)
        self.assertEqual(view.slide(1,-1)["slide"]["elements"]["a"]["text"],"新文字")
        self.assertEqual(doc,deck())
        self.assertEqual(edits,[change()])
