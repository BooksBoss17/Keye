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
        self.config=dict(name="qa",endpoint="http://127.0.0.1:2",model="dummy",engine="native",vision=False)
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
    def test_requesting_advice_protects_draft(self):
        with self.assertRaises(ValueError):self.run_case(lambda:None,"请只给建议，不要修改文稿")
    def test_comment_revision_not_a_slide_change(self):
        self.run_case(lambda:None)
        state=self.store.state(self.id)
        self.assertEqual(state['feedback'][0]['context']['nativeResult']['edits'],1)
        self.assertEqual(state["deck"]["slides"]["p1"]["elements"]["a"]["text"],"新文字")
        self.assertTrue(state["canUndo"])
