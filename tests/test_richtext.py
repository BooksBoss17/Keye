"""Round-trip, structural, compatibility and collaboration invariants for editable mixed text."""
import copy
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from xml.etree import ElementTree as ET
from zipfile import ZipFile

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from deck import add_element,apply_edits,blank,Conflict,element,uid,validate
from equations import NS,normalize,office_math,FormulaFormatError
from portable import read_html,offline,source_fingerprint
from pptx_media import attach
from ppt_richtext import P,A14
from richtext import items,runs,summary,projection,M
from store import Store
from studio import agent_call
import session_link
import hashlib

A="http://schemas.openxmlformats.org/drawingml/2006/main"
DOC="http://schemas.openxmlformats.org/presentationml/2006/main"
REL="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
MC="http://schemas.openxmlformats.org/markup-compatibility/2006"
PATH=["slides","p1","elements","s1-2","richText"]
MATH=('<m:oMath xmlns:m="'+NS+'"><m:f><m:num><m:r><m:t>12</m:t></m:r></m:num>'
      '<m:den><m:r><m:t>M</m:t></m:r><m:r><m:t>+</m:t></m:r><m:r><m:t>m</m:t></m:r></m:den></m:f></m:oMath>')


def expression(doc):
    return doc["slides"]["p1"]["elements"]["s1-2"]


def patch(*edits):
    return [dict(path=PATH+[ident],value=v) for ident,v in edits]


def parts(doc):
    return {r["id"]:r for r in runs(expression(doc)["richText"])}


def prepare(folder):
    path=Path(folder)/"native.pptx"
    shape=(
        '<p:sp><p:nvSpPr><p:cNvPr id="2" name="测试"/></p:nvSpPr><p:txBody><a:bodyPr/><a:lstStyle/>'
        '<a:p><a:pPr algn="ctr"><a:lnSpc><a:spcPct val="150000"/></a:lnSpc></a:pPr>'
        '<a:r><a:rPr sz="2400" b="1" i="1" u="sng" lang="zh-CN"><a:solidFill><a:srgbClr val="0070C0"/>'
        '</a:solidFill><a:latin typeface="Times New Roman"/><a:ea typeface="宋体"/></a:rPr><a:t>甲🪐乙</a:t></a:r>'
        '<a:br/><a:r><a:t>日期 2026/12</a:t></a:r></a:p>'
        '<a:p><a:r><a:t>答</a:t></a:r><a14:m>'+MATH+'</a14:m>'
        '<a:r><a:rPr baseline="-25000"/><a:t>右</a:t></a:r><a:endParaRPr lang="zh-CN"/></a:p></p:txBody></p:sp>')
    with ZipFile(path,"w") as archive:
        archive.writestr("ppt/presentation.xml",f'<p:presentation xmlns:r="{REL}" xmlns:p="{DOC}"><p:sldIdLst><p:sldId r:id="first"/></p:sldIdLst></p:presentation>')
        archive.writestr("ppt/_rels/presentation.xml.rels",'<Relationships><Relationship Id="first" Target="slides/slide1.xml"/></Relationships>')
        archive.writestr("ppt/slides/slide1.xml",
            f'<p:sld xmlns:p="{DOC}" xmlns:a="{A}" xmlns:a14="{A14[1:-1]}" xmlns:mc="{MC}">'
            '<p:cSld><p:spTree><mc:AlternateContent><mc:Choice Requires="a14">'+shape+'</mc:Choice><mc:Fallback>'+
            shape.replace("甲🪐乙","错误分支").replace("12","13")+'</mc:Fallback></mc:AlternateContent></p:spTree></p:cSld></p:sld>')
    doc=blank("混排回归")
    add_element(doc["slides"]["p1"],element("formula",text="旧预览",original={"text":"旧预览"}),"s1-2")
    doc["slides"]["p1"]["steps"]=[dict(target="s1-2",effect="fade",trigger="click",delay=0,duration=.5,pptParagraph=[1,1])]
    attach(None,doc,path)
    normalize(doc)
    return path,doc


class RichText(unittest.TestCase):
    def setUp(self):
        folder=tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.file,self.doc=prepare(folder.name)
        self.store=Store(Path(folder.name)/"test.sqlite")

    def test_order_and_fonts(self):
        o=expression(self.doc)
        self.assertEqual(o["text"],"甲🪐乙\n日期 2026/12\n答\\frac{12}{M+m}右")
        self.assertEqual(o["omml"].count("<m:f>"),1)
        pp=o["richText"]["paragraphs"]
        self.assertEqual(len(pp),2)
        self.assertEqual((pp[0]["line"],pp[0]["align"]),(1.5,"center"))
        r=parts(self.doc)
        self.assertEqual([x["kind"] for x in r.values()],["text","break","text","text","math","text"])
        self.assertEqual((r["r1"]["font"],r["r1"]["latin"]),("宋体","Times New Roman"))
        self.assertEqual(r["r1"]["color"],"#0070C0")
        self.assertTrue(all(r["r1"][k] for k in ("italic","bold","underline")))
        self.assertIn("zh-CN",r["r1"]["office"])
        self.assertEqual(r["r6"]["shift"],-.25)

    def test_concurrent_leaf_and_slot(self):
        v=self.doc
        a=apply_edits(v,v,patch(("r1",dict(start=2,text="丙",expected="乙"))),authored=True)
        b=apply_edits(a,v,patch(("r5",dict(slot="den",text="N+m",expected="M+m"))),authored=True)
        self.assertEqual(parts(b)["r1"]["text"],"甲🪐丙")
        leaf=summary(expression(b)["richText"])["paragraphs"][1]["runs"][1]
        self.assertEqual(leaf["leaves"],["12","N","+","m"])
        self.assertEqual(parts(v)["r5"],parts(a)["r5"])
        self.assertEqual(parts(v)["r6"],parts(b)["r6"])
        self.assertEqual(v["slides"]["p1"]["steps"],b["slides"]["p1"]["steps"])
        self.assertEqual(expression(v)["original"],expression(b)["original"])
        for bad in [patch(("r5",dict(leaf=0,expected="12",text="42"))),
                    patch(("r1",dict(expected="甲🪐丙",text="错")))]:
            with self.assertRaises(Conflict):
                apply_edits(b,v,bad)
        with self.assertRaises(Conflict):
            apply_edits(b,b,patch(("r5",dict(leaf=0,expected="13",text="14"))))
        with self.assertRaises(Conflict):
            apply_edits(a,v,[{"path":PATH,"value":expression(v)["richText"]}])

    def test_style_invalidates_source_without_replacing_equation(self):
        v=self.doc
        o=expression(v)
        o.update(pptUnits={"paragraph":[]},pptText={"lines":[]},pptLines=[])
        a=apply_edits(v,v,patch(("p1",{"style":{"align":"left","line":1.25}}),
                                 ("r1",{"style":{"italic":False,"color":"#204060"}})))
        self.assertEqual(o["text"],expression(a)["text"])
        self.assertEqual(o["omml"],expression(a)["omml"])
        self.assertTrue(expression(a)["richChanged"])
        self.assertFalse(any(k in expression(a) for k in ("pptLines","pptText","pptUnits")))
        self.assertEqual(expression(a)["richText"]["paragraphs"][0]["line"],1.25)
        self.assertEqual(parts(v)["r5"],parts(a)["r5"])
        b=apply_edits(a,a,[{"path":PATH[:-1]+["font"],"value":"Times New Roman"}])
        self.assertTrue(all(n.get("font")=="Times New Roman" and "latin" not in n for n in parts(b).values()))

    def test_paragraph_animation_follows_split_and_merge(self):
        d=self.doc
        def targets(deck):
            return [s["pptParagraph"] for s in deck["slides"]["p1"]["steps"]]
        steps=d["slides"]["p1"]["steps"]
        steps.insert(0,dict(steps[0],pptParagraph=[0,0]))
        a=copy.deepcopy(expression(d)["richText"])
        a["paragraphs"].insert(1,dict(id="new",runs=[]))
        v=apply_edits(d,d,[{"path":PATH,"value":a}])
        self.assertEqual(targets(v),[[0,1],[2,2]])
        a["paragraphs"].pop(1)
        after=apply_edits(v,v,[{"path":PATH,"value":a}])
        self.assertEqual(targets(after),targets(d))

    def test_legacy_projection_only_within_one_run(self):
        old=self.doc
        o=expression(old)
        text=o["text"].replace("甲","甲甲")
        new=apply_edits(old,old,[dict(path=PATH[:-1]+["text"],value=text)],authored=True)
        self.assertEqual(expression(new)["text"],text)
        self.assertEqual(parts(new)["r5"],parts(old)["r5"])
        for value in [o["text"].replace("12}{M","124}{M"),"全部替换"]:
            with self.assertRaises(ValueError):
                apply_edits(old,old,[dict(path=PATH[:-1]+["text"],value=value)])
        with self.assertRaises(ValueError):
            apply_edits(old,old,[dict(path=PATH,remove=True)])

    def test_untrusted_structures_are_rejected(self):
        bad=[("r1",{"text":"一\n二"}),("r1",{"color":"url(file)"}),("r1",{"id":"p1"}),
             ("r1",{"id":"__proto__"}),("r6",{"shift":float("inf")}),("r6",{"size":-1}),
             ("r5",{"omml":"<html/>"}),("r5",{"omml":"<!DOCTYPE x>"+MATH})]
        for k,patch_ in bad:
            with self.subTest(key=k,field=list(patch_)):
                v=copy.deepcopy(self.doc)
                parts(v)[k].update(patch_)
                with self.assertRaises(ValueError):
                    validate(v)
        for op in ({"leaf":-1,"expected":"12","text":"a"},{"leaf":100,"expected":"12","text":"a"},
                   {"style":{"url":"anything"}},{"slot":"e","expected":"x","text":"z"}):
            with self.assertRaises(ValueError):
                apply_edits(self.doc,self.doc,patch(("r5",op)),authored=True)
        for op in (("r1",dict(text="a/b",expected="甲🪐乙")),
                   ("r5",dict(text="a/b",expected="12",leaf=0)),("r5",dict(text="",expected="12",leaf=0))):
            with self.assertRaises(FormulaFormatError):
                apply_edits(self.doc,self.doc,patch(op),authored=True)

    def test_store_roundtrip_and_undo(self):
        db=self.store
        key=db.create(self.doc)
        base=db.state(key)
        cmd=dict(request=uid(),base=0,op="edit",edits=patch(("r5",dict(leaf=0,text="142",expected="12"))))
        db.transact(key,cmd,authored=True)
        db.transact(key,cmd,authored=True)
        self.assertEqual(db.state(key)['revision'],1)
        after=db.state(key)["deck"]
        for name in ("file.html","file.htmlppt"):
            restored=read_html(db,offline(db,key),name)
            self.assertEqual(db.state(restored)["deck"],after)
        db.transact(key,dict(base=1,request=uid(),op="undo"))
        self.assertEqual(db.state(key)["deck"],base["deck"])
        db.transact(key,dict(base=2,request=uid(),op="redo"))
        self.assertEqual(db.state(key)["deck"],after)

    def test_verified_legacy_hydration_and_missing_source(self):
        old=copy.deepcopy(self.doc)
        del expression(old)["richText"]
        raw=json.dumps(old,ensure_ascii=False)
        fp=source_fingerprint(self.file.name,[hashlib.sha256(self.file.read_bytes()).hexdigest()])
        db=self.store
        key=db.create(old,fp)
        db.remember_source(key,self.file)
        with db.db() as con:
            con.execute("UPDATE versions SET body=? WHERE deck=?",(raw,key))
        restored=db.state(key)
        self.assertEqual(restored["revision"],0)
        self.assertEqual(parts(restored["deck"])["r1"]["font"],"宋体")
        with db.db() as con:
            self.assertEqual(con.execute("select body from versions where deck=?",(key,)).fetchone()[0],raw)
        self.file.write_bytes(b"mismatch")
        recovered=expression(db.state(key)["deck"])["richText"]
        self.assertTrue(recovered["recovered"])
        self.assertEqual(projection(recovered)[0],expression(old)["text"])
        self.file.unlink()
        self.assertTrue(expression(db.state(key)["deck"])["richText"]["recovered"])

    def test_session_mapping_and_atomicity(self):
        db=self.store
        key=db.create(self.doc)
        self.assertIn("richTextEditing",agent_call(db,"inspect",dict(id=key,slide="p1")))
        room=uid()
        token=session_link.pair(db,session_link.issue(db,key,room)["code"],"Codex","局部编辑")
        c=token["credential"]
        feedback=session_link.send(db,key,room,token["link"],uid(),"改字",0,
                          dict(selection=["s1-2"],region=None,slide="p1",step=0))["id"]
        msg=session_link.receive(db,c,timeout=0)
        self.assertEqual(msg["objects"][0]["richText"]["paragraphs"][1]["runs"][1]["leaves"],["12","M","+","m"])
        session_link.ack(db,c,feedback)
        with self.assertRaises(Conflict):
            session_link.reply(db,c,feedback,"未完成",edits=patch(
                ("r1",dict(start=0,text="乙",expected="甲")),("r5",dict(slot="num",text="3",expected="2"))))
        self.assertEqual(db.state(key)["revision"],0)
        self.assertEqual(db.state(key)["deck"],self.doc)
        session_link.reply(db,c,feedback,"已完成",edits=patch(("r1",dict(start=0,text="乙",expected="甲"))))
        self.assertEqual(parts(db.state(key)["deck"])["r1"]["text"],"乙🪐乙")

    def test_small_model_context_preserves_all_local_data_on_return(self):
        from agent_worker import _model_deck,_restore_layout
        doc=self.doc
        view=_model_deck(doc)
        self.assertNotIn("original",expression(view))
        self.assertNotIn("office",parts(view)["r1"])
        self.assertEqual(parts(view)["r5"]["omml"],parts(doc)["r5"]["omml"])
        for path in (PATH[:1],PATH[:2],PATH[:3],PATH[:4],PATH):
            value=view
            for k in path:
                value=value[k]
            edits=[dict(path=path,value=copy.deepcopy(value))]
            _restore_layout(doc,edits)
            self.assertEqual(apply_edits(doc,doc,edits,authored=True),doc)


if __name__=="__main__":
    unittest.main()

