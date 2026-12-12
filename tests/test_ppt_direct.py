import sys
import unittest
from pathlib import Path
from xml.etree import ElementTree as ET
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from deck import blank,element
from motion import CATALOG
from ppt_timing import restore
from pptx_motion import attach_motion,valid_motion
from portable import import_text_layout


class NativeTextLayout(unittest.TestCase):
    def test_runs_preserve_utf16_offsets_and_paragraphs(self):
        obj=element("text",x=10,y=20,w=110,h=52,text="苹果🍎\n速度")
        def line(text,x,y,color):
            return dict(top=y,runs=[dict(text=text,x=x,w=50,h=28,font="楷体",
                size=24,color=color,bold=True,italic=False,underline=False,shift=0)])
        item=dict(rotation=0,native=dict(align=2,lines=[
            line("苹果🍎",15,22,"#FF0000"),line("速度",16,47,"#000000")]))
        import_text_layout(obj,item)
        self.assertNotIn("asset",obj)
        data=obj["pptText"]
        self.assertEqual(data["lengths"],[4,2])
        self.assertEqual(data["lines"][1]["paragraph"],1)
        self.assertEqual(data["lines"][1]["runs"][0]["start"],5)
        self.assertEqual(data["lines"][1]["runs"][0]["x"],6)
        self.assertNotIn("text",data["original"])
        self.assertEqual(obj["align"],"center")
        self.assertEqual(obj["font"],"楷体")

    def test_missing_text_in_ranges_falls_back_to_editable_text(self):
        obj=element("text",text="保留整个句子")
        import_text_layout(obj,dict(native=dict(align=1,lines=[dict(runs=[dict(text="句子")])])))
        self.assertNotIn("pptText",obj)
        self.assertEqual(obj["text"],"保留整个句子")


class ConversionTiming(unittest.TestCase):
    def test_unknown_transition_and_effect_keep_target_clock_and_click(self):
        xml=ET.fromstring('''<sld><transition advClick="0" advTm="2500"><unknown/></transition>
        <timing><cTn nodeType="interactiveSeq"><stCondLst><cond evt="onClick"><tgtEl><spTgt spid="1"/></tgtEl></cond></stCondLst>
        <childTnLst><cTn presetClass="exit" presetID="999" nodeType="clickEffect"><stCondLst><cond delay="140"/></stCondLst>
        <childTnLst><anim><cBhvr><cTn dur="1200"/><tgtEl><spTgt spid="2"/></tgtEl></cBhvr></anim></childTnLst></cTn>
        </childTnLst></cTn></timing></sld>''')
        slide=blank("test")["slides"]["p1"]
        slide.update(transition="none",elements={"s1-1":element(),"s1-2":element()})
        notices=restore(xml,slide,1)
        self.assertEqual(slide["transition"],"page-Fade")
        self.assertEqual(slide["pptAdvanceMs"],2500)
        self.assertFalse(slide["pptAdvanceClick"])
        self.assertEqual(slide["steps"],[dict(target="s1-2",effect="out-Fade",trigger="click",delay=.14,duration=1.2,pptTrigger="s1-1")])
        self.assertEqual(len(notices),2)

    def test_raw_path_and_negative_spin(self):
        xml=ET.fromstring('''<sld><timing><cTn nodeType="mainSeq"><childTnLst>
        <animMotion path="M 0 0 L 0.5 0 E"><cBhvr><cTn dur="350"/><tgtEl><spTgt spid="2"/></tgtEl></cBhvr></animMotion>
        <cTn presetID="8" presetClass="emph" nodeType="afterEffect"><childTnLst><animRot by="-5400000"><cBhvr><cTn dur="600"/>
        <tgtEl><spTgt spid="2"/></tgtEl></cBhvr></animRot></childTnLst></cTn></childTnLst></cTn></timing></sld>''')
        slide=blank("test")["slides"]["p1"];slide["elements"]["s1-2"]=element()
        restore(xml,slide,1);attach_motion(xml,slide,1)
        path,spin=slide["steps"]
        self.assertEqual((path["effect"],path["duration"]),("custom-path",.35))
        self.assertEqual(spin["pptMotion"]["rotation"],-90)
        self.assertTrue(valid_motion(spin["pptMotion"]))
        self.assertIn(spin["effect"],CATALOG["effects"])

