"""Public, content-neutral tests for playback modes and round-trip."""
import json
import hashlib
import unittest
import tempfile
import sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from authoring import animation_review, instructions, brief
from deck import blank, element, slide, add_element, validate
from portable import offline_pack
from mcp_stdio import _wire_arguments, invoke_tool
from studio import agent_call, import_path
from store import Store
import session_link as sl
from deck import uid

class PlaybackModes(unittest.TestCase):
    def setUp(self):
        self.d = blank("modes")
        self.p = self.d["slides"]["p1"]
        self.obj = element("component", name="panel",html="<output>ok</output>",actions=["run"])
        add_element(self.p,self.obj,"x")

    def test_legacy_not_migrated_and_static_skipped(self):
        validate(self.d)
        self.assertNotIn("playbackMode",self.obj)
        self.assertEqual(animation_review(self.p)[0]["mode"], "legacy")
        self.obj["playbackMode"]="interactive"
        self.assertEqual(animation_review(self.p),[])
        self.assertEqual(animation_review(slide("static")),[])

    def test_validation(self):
        for mode in ["interactive","auto","step","hybrid"]:
            self.obj.update(playbackMode=mode,entryAction="run",rememberState=True)
            validate(self.d)
        for field,value in [("playbackMode","manual"),("playbackMode",None),
                            ("playbackMode",{}),("entryAction","unknown"),("rememberState","false")]:
            old=self.obj[field]
            self.obj[field]=value
            with self.assertRaises(ValueError):validate(self.d)
            self.obj[field]=old

    def test_advice_is_idempotent_and_preserves_click_group(self):
        with tempfile.TemporaryDirectory() as tmp:
            db=Store(Path(tmp)/"db.sqlite")
            create=agent_call(db,"create",{"title":"test"})
            key=create["id"]
            self.obj.update(playbackMode="interactive",rememberState=True)
            self.p["steps"]=[dict(effect="component",target="x",action="run",trigger="click",duration=0,delay=0)]
            cmd=dict(op="edit",actor="agent",request="trial",base=0,edits=[dict(path=["slides","p1"],value=self.p)])
            result=agent_call(db,"edit",dict(id=key,command=cmd))
            self.assertEqual(result,agent_call(db,"edit",dict(id=key,command=cmd)))
            self.assertEqual(result["animationReview"][0]["mode"],"interactive")
            slide_info=agent_call(db,"inspect",dict(id=key,slide="p1"))
            self.assertEqual(slide_info["slide"]["steps"],self.p["steps"])
            self.assertEqual(len(slide_info["animationReview"]),1)
            for ext in ("html","htmlppt"):
                exported=agent_call(db,"export",dict(id=key,directory=tmp,format=ext))
                restored=import_path(db,Path(exported["file"]))
                self.assertEqual(db.state(restored)["deck"]["slides"]["p1"],self.p)

    def test_quoted_edit_scalars_have_narrow_conversion(self):
        self.obj.update(playbackMode="interactive",x="3",size="18.5",bold="false",
                        rememberState="true",text="12",parameters={"value":"12"})
        self.p["steps"]=[dict(target="x",effect="appear",trigger="click",duration="0.4",delay="0")]
        args=dict(base="0",edits=[dict(path=["slides","p1"],value=self.p)])
        data=_wire_arguments("session_reply",args)
        page=data["edits"][0]["value"]
        o=page["elements"]["x"]
        self.assertEqual((o["x"],o["size"],o["text"],o["parameters"]["value"]),(3,18.5,"12","12"))
        self.assertIs(o["bold"],False)
        self.assertIs(o["rememberState"],True)
        self.assertEqual(data["base"],0)
        self.assertEqual(page["steps"][0]["duration"],.4)
        self.assertEqual(self.obj["x"],"3")
        with tempfile.TemporaryDirectory() as tmp:
            db=Store(Path(tmp)/"db.sqlite")
            id=db.create(blank("test"))
            invoke_tool(db,"edit",dict(id=id,command=dict(args,op="edit",actor="test",request=uid())))
            self.assertEqual(db.state(id)["deck"]["slides"]["p1"],page)
            with self.assertRaisesRegex(ValueError,"对象 x 的 w"):
                invoke_tool(db,"edit",dict(id=id,command=dict(base=1,op="edit",actor="test",request=uid(),
                  edits=[dict(path=["slides","p1","elements","x","w"],value="200px")])))
            self.assertEqual(db.state(id)["revision"],1)

    def test_bound_draft_keeps_scope_and_retry_safety(self):
        with tempfile.TemporaryDirectory() as tmp:
            db=Store(Path(tmp)/"db.sqlite")
            key=db.create(self.d)
            room=uid()
            issue=sl.issue(db,key,room)
            linked=sl.pair(db,issue["code"],"WorkBuddy","test")
            token=linked["credential"]
            fid=sl.send(db,key,room,linked["link"],uid(),"test",0,
                        {"slide":"p1","selection":[],"step":0,"region":None})["id"]
            msg=sl.receive(db,token,0)
            self.assertEqual(msg["feedbackId"],fid)
            self.assertLess(list(msg).index("message"),list(msg).index("componentGuidance"))
            sl.ack(db,token,fid)
            path=Path(msg["localDraft"]["path"])
            def save(edits):
                path.write_text(json.dumps(edits),encoding="utf8")
                return hashlib.sha256(path.read_bytes()).hexdigest()
            bad=save([dict(path=["slides","p2"],value=slide("extra"))])
            with self.assertRaisesRegex(ValueError,"当前页"):
                sl.reply(db,token,fid,"ok",draft_sha256=bad)
            value=save([dict(path=["slides","p1","elements","x","playbackMode"],value="interactive")])
            with self.assertRaisesRegex(ValueError,"摘要"):
                sl.reply(db,token,fid,"ok",draft_sha256=bad)
            with self.assertRaises(ValueError):
                sl.reply(db,token,fid,"ok",edits=[],draft_sha256=value)
            self.assertEqual(db.state(key)["revision"],0)
            result=sl.reply(db,token,fid,"ok",draft_sha256=value)
            self.assertFalse(path.exists())
            self.assertEqual(sl.reply(db,token,fid,"ok",draft_sha256=value),result)
            self.assertEqual(db.state(key)["revision"],1)

    def test_guide_consistent_scopes_and_working_examples(self):
        for scope in ("scene","deck","page"):
            for mode in ["interactive","auto","step","hybrid"]:
                self.assertIn(mode,instructions(scope))
        self.obj["playbackMode"]="step"
        self.assertTrue(animation_review(self.p))
        self.p["steps"]=[dict(effect="component",target="x",action="run",trigger="click",duration=0,delay=0)]
        self.assertFalse(animation_review(self.p))

    def test_local_controls_are_opt_in_and_validated(self):
        self.obj.update(playbackMode="auto")
        for value in ("pause","replay","basic","full"):
            self.obj["localPlayback"]=value
            validate(self.d)
            self.assertIn("studioClock",animation_review(self.p)[0]["advice"])
        self.obj["html"]="<script>studioClock.now()</script>"
        self.assertEqual(animation_review(self.p),[])
        for value in (True,None,{},[],1,"all"):
            self.obj["localPlayback"]=value
            with self.assertRaises(ValueError):validate(self.d)

    def test_short_briefs_offer_real_intros_and_local_transport(self):
        for scope in ("scene","deck","page"):
            b=brief(self.d,scope)
            self.assertIn("studioIntro",b["instructions"])
            self.assertIn("localPlayback",b["instructions"])
            self.assertIn("studioClock",b["instructions"])
            self.assertIn("studioIntro(",b["modeExamples"]["hybrid"]["html"])
            for mode in ("auto","step","hybrid"):
                self.obj.update(b["modeExamples"][mode])
                validate(self.d)

def fixtures():
    d=blank("Component navigation")
    act=lambda key, name, trigger="click", delay=0: dict(effect="component",target=key,action=name,trigger=trigger,duration=0,delay=delay)
    show=lambda key,trigger="click": dict(effect="appear",target=key,trigger=trigger,duration=0,delay=0)
    def block(key,x,y,mode,**kwargs):
        html="""<style>button,input{font-size:22px}</style><button id="add">Add</button>
        <input id="range" type="range" min="0" max="10" value="1">
        <output id="value">0</output><script>
        const out=document.querySelector('output'),restore=window.studioInitialState;
        let count=restore?.count||0;
        out.textContent=count;
        window.commands=[];
        addEventListener('studio-action',e=>{commands.push(e.detail); out.textContent=e.detail});
        document.querySelector('button').onclick=()=>{
          out.textContent=++count;window.studioSaveState({count})
        };
        </script>"""
        add_element(p,element("component", name=key,x=x,y=y,w=360,h=100,html=html,
                    actions=["start","next","again"],playbackMode=mode,**kwargs),key)
    p=d["slides"]["p1"]
    block("i",10,10,"interactive",rememberState=True)
    block("h",10,134,"hybrid")
    block("t",450,10,"step")
    block("a",450,134,"auto",entryAction="start")
    for j in range(3):add_element(p,element(text="Reveal "+str(j),x=20,y=260+j*70,w=260,h=60),str(j))
    p["steps"]=[act("i","next"),act("i","again",delay=5),show("0","with"),act("h","start"),
                act("h","next"),act("h","again"),show("1","with"),act("t","start"),show("2","after"),
                act("a","again")]
    p=slide("End")
    d["slides"]["p2"]=p;d["order"].append("p2")
    block("h",10,134,"hybrid")
    block("a",450,134,"auto")
    block("i",10,10,"interactive")
    p["steps"]=[act("h","again","with",1.5),act("h","start")]
    p=slide("Legacy")
    d["slides"]["p3"]=p;d["order"].append("p3")
    block("legacy",10,10,"step")
    del p["elements"]["legacy"]["playbackMode"]
    p["steps"]=[act("legacy","start"),act("legacy","again")]
    validate(d)
    return offline_pack(dict(deck=d,assets={}))

if __name__=="__main__":
    if len(sys.argv)==2 and sys.argv[1].endswith(".html"):
        Path(sys.argv[1]).write_text(fixtures(),encoding="utf8")
    else:
        unittest.main()
