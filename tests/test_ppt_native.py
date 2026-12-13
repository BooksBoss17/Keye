"""Generated, public fixtures. No Office installation, cloud account or private file is needed."""
import base64
from concurrent.futures import CancelledError
from pathlib import Path
import hashlib
import json
import struct
import sys
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile, ZIP_DEFLATED

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from deck import validate
from ppt_native_records import persist
from ppt_native_video import clip_name,local_clip
from ppt_native_draw import Matrix,preset
from ppt_native_ooxml import read_xml
from ppt_native import signature
from ppt_equation_recovery import from_metafile
from save_as import configure_conversion_folder
from store import Store
import portable
import studio

R="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
P="http://schemas.openxmlformats.org/presentationml/2006/main"
A="http://schemas.openxmlformats.org/drawingml/2006/main"
NS=f'xmlns:p="{P}" xmlns:r="{R}" xmlns:a="{A}"'
PXL=base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")


def rels(*targets):
    values=[]
    for i,(kind,part) in enumerate(targets,1):
        entry=f'<Relationship Id="r{i}" Type="{R}/{kind}" Target="{part}"'
        if part.startswith("file:"):entry+=' TargetMode="External"'
        values.append(entry+'/>')
    return '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+''.join(values)+'</Relationships>'


def xml_sample(path):
    with ZipFile(path,'w',ZIP_DEFLATED) as z:
        z.writestr('_rels/.rels',rels(('officeDocument','ppt/presentation.xml')))
        z.writestr('ppt/presentation.xml',f'''<p:presentation {NS}>
          <p:sldIdLst><p:sldId id="256" r:id="r2"/><p:sldId id="257" r:id="r1"/></p:sldIdLst>
          <p:sldSz cx="12192000" cy="6858000"/></p:presentation>''')
        z.writestr('ppt/_rels/presentation.xml.rels',rels(('slide','slides/slide1.xml'),('slide','slides/slide2.xml')))
        z.writestr('ppt/slides/slide1.xml',f'''<p:sld {NS}><p:cSld name="尾页"><p:spTree>
          <p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="7" name="表格"/></p:nvGraphicFramePr>
          <p:xfrm><a:off x="0" y="0"/><a:ext cx="1524000" cy="762000"/></p:xfrm>
          <a:graphic><a:graphicData><a:tbl><a:tblGrid><a:gridCol w="762000"/><a:gridCol w="762000"/></a:tblGrid>
          <a:tr h="762000"><a:tc gridSpan="2"><a:txBody><a:p><a:r><a:t>合并</a:t></a:r></a:p></a:txBody></a:tc>
          <a:tc hMerge="1"><a:txBody><a:p/></a:txBody></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>
          </p:spTree></p:cSld><p:transition><p:morph option="byObject"/></p:transition></p:sld>''')
        z.writestr('ppt/slides/_rels/slide2.xml.rels',rels(('image','../media/point.png'),('notesSlide','../notesSlides/notes.xml'),('slide','slide1.xml'),('video','file:///old/demo.mp4'),('slideLayout','../slideLayouts/layout.xml')))
        z.writestr('ppt/media/point.png',PXL)
        z.writestr('ppt/slideLayouts/layout.xml',f'''<p:sldLayout {NS}><p:cSld><p:spTree>
          <p:sp><p:nvSpPr><p:cNvPr id="11" name="版式标题"/><p:nvPr><p:ph type="title" idx="1"/></p:nvPr></p:nvSpPr>
          <p:spPr><a:xfrm><a:off x="127000" y="254000"/><a:ext cx="3810000" cy="1270000"/></a:xfrm></p:spPr>
          <p:txBody><a:lstStyle><a:lvl1pPr><a:defRPr sz="2900" b="1"/></a:lvl1pPr></a:lstStyle></p:txBody>
          </p:sp></p:spTree></p:cSld></p:sldLayout>''')
        z.writestr('ppt/notesSlides/notes.xml',f'''<p:notes {NS}><p:cSld><p:spTree>
          <p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
          <p:txBody><a:p><a:r><a:t>只在备注中</a:t></a:r></a:p></p:txBody></p:sp>
          </p:spTree></p:cSld></p:notes>''')
        z.writestr('ppt/slides/slide2.xml',f'''<p:sld {NS} xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
          <p:cSld name="首页"><p:spTree>
          <p:sp><p:nvSpPr><p:cNvPr id="2" name="组合文本"><a:hlinkClick r:id="r3"/></p:cNvPr>
          <p:nvPr><p:ph type="title" idx="1"/></p:nvPr></p:nvSpPr><p:spPr><a:noFill/></p:spPr>
          <p:txBody><a:bodyPr/><a:p><a:r><a:t>标题&#10;第二行</a:t></a:r></a:p>
          <a:p><m:oMath><m:f><m:num><m:r><m:t>1</m:t></m:r></m:num><m:den><m:r><m:t>2</m:t></m:r></m:den></m:f></m:oMath></a:p>
          </p:txBody></p:sp>
          <p:grpSp><p:nvGrpSpPr><p:cNvPr id="3" name="组"/></p:nvGrpSpPr>
          <p:grpSpPr><a:xfrm><a:off x="1270000" y="1270000"/><a:ext cx="2540000" cy="1270000"/>
          <a:chOff x="0" y="0"/><a:chExt cx="1270000" cy="1270000"/></a:xfrm></p:grpSpPr>
          <p:pic><p:nvPicPr><p:cNvPr id="4" name="图片"/><p:nvPr><a:videoFile r:link="r4"/></p:nvPr></p:nvPicPr>
          <p:blipFill><a:blip r:embed="r1"/><a:srcRect l="25000"/></p:blipFill>
          <p:spPr><a:xfrm><a:off x="127000" y="254000"/><a:ext cx="508000" cy="254000"/></a:xfrm></p:spPr></p:pic>
          </p:grpSp></p:spTree></p:cSld><p:timing><p:tnLst><p:seq><p:cTn nodeType="mainSeq"><p:childTnLst>
          <p:par><p:cTn presetClass="entr" presetID="53" nodeType="clickEffect">
          <p:stCondLst><p:cond delay="200"/></p:stCondLst><p:childTnLst><p:anim><p:cBhvr><p:cTn dur="400"/>
          <p:tgtEl><p:spTgt spid="2"><p:txEl><p:pRg st="1" end="1"/></p:txEl></p:spTgt></p:tgtEl>
          </p:cBhvr></p:anim></p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:seq></p:tnLst></p:timing></p:sld>''')


def record(t,data=b"",instance=0,container=False):
    return struct.pack("<HHI",instance*16+15*container,t,len(data))+data


def binary_sample(path):
    """Build a compound file with a persisted slide and an older orphan."""
    u=lambda *values:struct.pack("<"+"I"*len(values),*values)
    text=record(0xf9f,u(4))+record(0xfa0,"真实旧文件".encode("utf-16le"))
    shape=record(0xf004,record(0xf00a,u(17,0xa00),1)+record(0xf010,struct.pack("<4h",80,160,1760,480))
                 +record(0xf00d,text,container=True),container=True)
    root=record(0xf004,record(0xf00a,u(16,5)),container=True)
    drawing=record(0x40c,record(0xf002,record(0xf003,root+shape,container=True),container=True),container=True)
    slide=record(0x3ee,record(0x3ef,b"\0"*24)+drawing,container=True)
    doc=record(0x3e8,record(0x3e9,u(5760,4320)+b"\0"*32)+record(0xff0,record(0x3f3,u(2,4,0,256,0)),container=True),container=True)
    obsolete=record(0x3ee,b"",container=True)
    raw=doc+obsolete+slide
    off=len(raw)
    raw+=record(0x1772,u(2<<20|1,0,len(doc)+len(obsolete)))
    edit=len(raw)
    raw+=record(0xff5,u(256,0,0,off,1,3,1))
    current=record(0xff6,u(20,0xe391c05f,edit,0,0,0))
    free,end,fat=0xffffffff,0xfffffffe,0xfffffffd
    header=bytearray(512)
    header[:8]=bytes.fromhex("d0cf11e0a1b11ae1")
    struct.pack_into("<5H",header,24,0x3e,3,0xfffe,9,6)
    struct.pack_into("<9I",header,40,0,1,1,0,4096,end,0,end,0)
    header[76:]=u(0,*([free]*108))
    def entry(name,kind,first,size,child=free,right=free):
        b=bytearray(128);data=(name+"\0").encode("utf-16le");b[:len(data)]=data
        struct.pack_into("<HBBIII",b,64,len(data),kind,1,free,right,child)
        struct.pack_into("<IQ",b,116,first,size)
        return bytes(b)
    directory=entry("Root Entry",5,end,0,1)+entry("Current User",2,2,4096,right=2)+entry("PowerPoint Document",2,10,4096)
    fatblk=u(fat,end,*range(3,10),end,*range(11,18),end,*([free]*110))
    path.write_bytes(header+fatblk+directory.ljust(512,b"\0")+current.ljust(4096,b"\0")+raw.ljust(4096,b"\0"))


class NativeImport(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root=Path(temp.name)
        self.library=Store(self.root/"library.sqlite")
        self.file=self.root/"示范.pptx"
        xml_sample(self.file)
        block=patch("portable._wps_host",side_effect=AssertionError("native must not reach Office"))
        self.host=block.start()
        self.addCleanup(block.stop)

    def convert(self,path=None,mode="serial"):
        seen=[]
        key=portable.import_ppt(self.library,path or self.file,ppt_mode=mode,progress=lambda n,s:seen.append(n))
        self.assertEqual(seen,sorted(seen))
        self.assertEqual(seen[-1],98)
        deck=self.library.state(key)["deck"]
        validate(deck)
        return deck

    def test_native_offline_and_editable_objects(self):
        d=self.convert()
        self.assertEqual((d["pptFormat"],d["pptEngine"]),("pptx","native"))
        self.assertEqual(d["order"],["p1","p2"])
        a,b=d["slides"].values()
        self.assertEqual((a["title"],a["notes"]),("首页","只在备注中"))
        self.assertNotIn("只在备注中",a["elements"]["s1-2"]["text"])
        t=a["elements"]["s1-2"]
        self.assertEqual((t["x"],t["y"],t["size"],t["bold"]),(10,20,29,True))
        self.assertIn("oMath",t["omml"])
        self.assertEqual(t["richText"]["paragraphs"][0]["runs"][1]["kind"],"break")
        self.assertEqual(t["pptJump"],1)
        self.assertEqual(t["pptJumpId"],"p2")
        self.assertEqual(a["steps"][0]["effect"],"in-FadedZoom")
        self.assertEqual((a["steps"][0]["delay"],a["steps"][0]["duration"]),(.2,.4))
        self.assertEqual(a["steps"][0]["pptParagraph"],[1,1])
        pic=a["elements"]["s1-4"]
        self.assertEqual((pic["x"],pic["y"],pic["w"],pic["h"]),(120,120,80,20))
        self.assertEqual(pic["asset"],hashlib.sha256(PXL).hexdigest())
        self.assertEqual(pic["pptCrop"],[.25,0,0,0])
        self.assertEqual(b["transition"],"page-MorphByObject")
        self.assertTrue(b["elements"]["s2-7"]["richText"]["grid"]["cells"][1]["merged"])
        self.assertTrue(any("demo.mp4" in warning for warning in d["importReport"]))
        self.assertNotIn("old/demo",json.dumps(d))
        self.host.assert_not_called()

    def test_binary_uses_live_persistence_with_wrong_suffix(self):
        binary_sample(self.file)
        self.assertEqual(signature(self.file),"ppt")
        d=self.convert()
        self.assertEqual(d["order"],["p1"])
        obj=d["slides"]["p1"]["elements"]["s1-17"]
        self.assertEqual((obj["x"],obj["y"],obj["w"],obj["h"]),(20,10,200,50))
        self.assertEqual(obj["text"],"真实旧文件")
        self.assertIn("richText",obj)
        self.host.assert_not_called()

    def test_mode_equivalence_and_file_policy(self):
        self.assertEqual(self.convert(),self.convert(mode="parallel"))
        wrong=self.root/"标错.ppt"
        wrong.write_bytes(self.file.read_bytes())
        self.assertEqual(self.convert(wrong)["pptFormat"],"pptx")
        destination=self.root/"out.htmlppt"
        studio.convert_presentation(wrong,destination)
        data=destination.read_bytes()
        with self.assertRaises(ValueError):studio.convert_presentation(self.file,destination)
        self.assertEqual(data,destination.read_bytes())
        key=studio.import_path(self.library,destination)
        self.assertEqual(self.library.state(key)["deck"]["pptEngine"],"native")

    def test_pristine_or_cached_native_conversion(self):
        folder=self.root/"outputs";folder.mkdir()
        configure_conversion_folder(self.library,folder)
        initial=hashlib.sha256(self.file.read_bytes()).digest()
        key=studio.import_path(self.library,self.file,reopen=True,save_converted=True)
        self.library.home_preferences({"pptEngine":"wps"})
        self.assertEqual(key,studio.import_path(self.library,self.file,reopen=True,save_converted=True))
        self.host.assert_not_called()
        self.assertEqual(len(list(folder.iterdir())),1)
        self.assertEqual(hashlib.sha256(self.file.read_bytes()).digest(),initial)

    def test_cancellation_and_invalid_data_do_not_publish(self):
        dest=self.root/"stay-empty.htmlppt"
        def cancel(i,s):
            if i>=25:raise CancelledError()
        with self.assertRaises(CancelledError):
            studio.convert_presentation(self.file,dest,progress=cancel,ppt_mode="parallel")
        self.assertFalse(dest.exists())
        for blob in [b"",b"not a presentation",b"PK\x03\x04oops",bytes.fromhex("d0cf11e0a1b11ae1")]:
            self.file.write_bytes(blob)
            with self.assertRaises((ValueError,OSError)):studio.convert_presentation(self.file,dest)
            self.assertFalse(dest.exists())
        self.assertEqual(self.library.library(),[])
        self.assertFalse(self.host.called)
        with self.assertRaises(ValueError):read_xml(b'<!DOCTYPE svg><svg/>')

    def test_local_media_and_unknown_engine(self):
        self.assertFalse(self.library.home_preferences()["pptLocalVideo"])
        for key,value in [('pptEngine','office'),('pptLocalVideo',1)]:
            with self.assertRaises(ValueError):self.library.home_preferences({key:value,"pptMode":"parallel"})
        self.assertEqual(self.library.home_preferences()["pptMode"],"auto")
        self.assertEqual(clip_name("file:///old/demo.mp4"),"demo.mp4")
        for val in ["https://example.invalid/file.wmv","../path%2fother.mp4","test.doc","//share/a.mp4"]:
            self.assertIsNone(clip_name(val))
        self.assertIsNone(local_clip(self.root,"../demo.mp4"))
        (self.root/"demo.mp4").write_bytes(b"not a video")
        self.library.home_preferences({"pptLocalVideo":True})
        d=self.convert()
        self.assertNotIn("video",[o["type"]for o in d['slides']['p1']['elements'].values()])
        self.assertTrue(any("demo.mp4" in line for line in d["importReport"]))
        with self.assertRaises(ValueError):portable.import_ppt(self.library,self.file,ppt_engine="wrong")

    def test_rotated_and_flipped_groups(self):
        m=Matrix().group(40,50,200,100,10,10,100,50,90)
        r=m.box(10,10,100,50)
        self.assertEqual([r[x]for x in ("x","y","w","h","rotation")],[40,50,200,100,90])
        self.assertEqual(Matrix().box(1,2,3,4,0,True)["pptFlip"],[True,False])
        self.assertTrue(preset("arc",10,10)[0]["open"])

    def test_persist_chain_rejects_cycles(self):
        u=lambda *values:struct.pack("<"+"I"*len(values),*values)
        current=record(0xff6,u(20,0xe391c05f,16,0,0,0))
        bad=record(0x1772,u(1<<20|1,0))+record(0xff5,u(256,0,16,0,1,3,1))
        with self.assertRaisesRegex(ValueError,"保存链"):persist(bad,current)


class ImportedMath(unittest.TestCase):
    @staticmethod
    def raw(*content):
        return bytes((3,1,1,3,10,10,1))+b"".join(content)+b"\0\0"

    @staticmethod
    def char(value,opts=1):
        return struct.pack("<BBH",2+16*opts,131,ord(value))

    def test_function_marker_does_not_consume_denominator(self):
        from ppt_native_math import from_payload
        from equations import input_for_omml
        from xml.etree import ElementTree as ET
        x=self.char("x")
        y=self.char("y")
        data=self.raw(self.char("a"),self.char("=",0),b"\x03\x0e\x00\x00\x01",x,b"\0\x01",y,b"\0\0",self.char("z"))
        self.assertEqual(input_for_omml(ET.fromstring(from_payload(data))),r"a=\frac{x}{y}z")

    def test_spanning_scripts_and_overbar(self):
        from ppt_native_math import from_payload
        from xml.etree import ElementTree as ET
        sup=b"\x03\x0f\x00\x00\x0b\x11\x01"+self.char("2",0)+b"\0\0"
        sub=b"\x03\x0f\x01\x00\x0b\x01"+self.char("i",0)+b"\0\x11\x00"
        data=self.raw(self.char("u"),sup,sub,self.char("+",0),self.char("v",2),b"\x06\x11\x00")
        root=ET.fromstring(from_payload(data))
        self.assertEqual(root.findtext(".//{*}sSubSup/{*}e/{*}r/{*}t"),"u")
        self.assertEqual(root.findtext(".//{*}sSubSup/{*}sup/{*}r/{*}t"),"2")
        self.assertEqual(root.findtext(".//{*}sSubSup/{*}sub/{*}r/{*}t"),"i")
        self.assertEqual(root.findtext(".//{*}bar/{*}e/{*}r/{*}t"),"v")
        self.assertNotIn("limUpp",ET.tostring(root,encoding="unicode"))

    def test_no_empty_operands_or_corrupt_glyphs(self):
        from ppt_native_math import verified,from_payload
        from equations import NS
        for body in ('<m:r><m:t>�</m:t></m:r>',
                     '<m:f><m:num><m:r><m:t>x</m:t></m:r></m:num><m:den/></m:f>',
                     '<m:sSup><m:e/><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup>'):
            with self.assertRaises(ValueError):verified(f'<m:oMath xmlns:m="{NS}">{body}</m:oMath>')
        with self.assertRaises(ValueError):from_payload(self.raw(self.char("x")[:-1])[:-2])
        with self.assertRaises(ValueError):from_payload(self.raw(b""))

    def test_structural_wmf_chunks_and_broken_parts(self):
        def wmf(parts):
            output=struct.pack("<HHHIII",1,9,0x300,0,0,0)
            for part in parts:
                escaped=struct.pack("<HH",15,len(part))+part
                escaped+=b"\x00"*(len(escaped)%2)
                output+=struct.pack("<IH",3+len(escaped)//2,0x626)+escaped
            return output+struct.pack("<IH",3,0)
        def chunks(data):
            return [b"AppsMFCC"+struct.pack("<HII",1,len(data),len(chunk))+b"Design Science, Inc.\0"+chunk
                    for chunk in (data[:6],data[6:])]
        data=self.raw(self.char("z"))
        xml,kind=from_metafile(wmf(chunks(data)))
        self.assertEqual(kind,"metafile-mtef")
        self.assertIn(">z<",xml)
        self.assertIsNone(from_metafile(wmf(chunks(data)[:1])))
        fragment=b"<math><mfrac><mi>z</mi><mn>2</mn></mfrac></math>"
        xml,kind=from_metafile(wmf(chunks(fragment)))
        self.assertEqual(kind,"metafile-mathml")
        self.assertIn("m:den",xml)
        self.assertIsNone(from_metafile(wmf(chunks(b"<math><mfrac><mi>z</mi><mrow/></mfrac></math>"))))

    def test_missing_child_offset_and_equation_fallback(self):
        from ppt_native_ooxml import group_matrix,active_tree
        from xml.etree import ElementTree as ET
        node=ET.fromstring('<xfrm><off x="127000" y="254000"/><ext cx="254000" cy="762000"/><chExt cx="200" cy="200"/></xfrm>')
        transform=group_matrix(Matrix(),node)
        self.assertEqual([round(v,4)for v in transform.xy(100/12700,100/12700)],[20,50])
        xml=f'''<p:graphicFrame {NS} xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">
          <mc:AlternateContent><mc:Choice Requires="v"><p:oleObj r:id="r10"/></mc:Choice>
          <mc:Fallback><p:oleObj r:id="r10"><p:pic><a:blip r:embed="preview"/></p:pic></p:oleObj></mc:Fallback></mc:AlternateContent>
          </p:graphicFrame>'''
        root=active_tree(ET.fromstring(xml))
        self.assertEqual(len(root.findall(".//{*}oleObj")),1)
        self.assertEqual(root.find(".//{*}blip").get("{"+R+"}embed"),"preview")
        other=xml.replace('r:id="r10"/>','r:id="other"/>')
        self.assertIsNone(active_tree(ET.fromstring(other)).find(".//{*}blip"))


class NativeGeometryAndWord(unittest.TestCase):
    def test_automatic_table_tracks_use_the_frame_remainder(self):
        from ppt_native_text import table_body
        x=read_xml(f"""<a:tbl {NS}>
            <a:tblGrid><a:gridCol w="635000"/><a:gridCol w="0"/></a:tblGrid>
            <a:tr h="254000"><a:tc/><a:tc/></a:tr>
            <a:tr h="0"><a:tc/><a:tc/></a:tr>
            <a:tr h="0"><a:tc/><a:tc/></a:tr></a:tbl>""".encode())
        doc=table_body(x,{},width=130,height=120)
        self.assertEqual(doc["grid"]["columns"],[50,80])
        self.assertEqual(doc["grid"]["rows"],[20,50,50])

    def test_materials_have_physical_size_and_share_work(self):
        from concurrent.futures import ThreadPoolExecutor
        from threading import Barrier
        from ppt_native import Materials
        from ppt_native_images import texture_size,raster_size
        jpeg=(b"\xff\xd8\xff\xe0\x00\x10JFIF\0\x01\x01\x01\x00\x4b\x00\x4b\0\0"
              b"\xff\xc0\x00\x08\x08\x00\x80\x00\x80\0")
        self.assertEqual(texture_size(jpeg),[122.88,122.88])
        self.assertEqual(texture_size(PXL),[.75,.75])
        self.assertIsNone(texture_size(jpeg[:24]))
        self.assertEqual(raster_size(3000,2000),(3840,2560))
        with tempfile.TemporaryDirectory() as f:
            assets=Materials(Path(f),None)
            data=b"\x01\x00example"
            sync=Barrier(2)
            def use():
                sync.wait(3)
                return assets.picture(data,30,20)
            def fake(data,w,h):
                return "image/png",PXL+bytes([w,h])
            with patch("ppt_native.image",side_effect=fake) as render, ThreadPoolExecutor(2) as threads:
                first=threads.submit(use)
                other=use()
                self.assertEqual(first.result(3),other)
                self.assertEqual(render.call_count,1)
                self.assertNotEqual(other,assets.picture(data,230,200))
                self.assertEqual(render.call_count,2)
            with self.assertRaises(ValueError):
                assets.once("error",lambda: int("bad"))
            self.assertEqual(assets.once("error",lambda:42),42)

    def test_nested_eq_fields_and_rejection(self):
        from ppt_native_word import equation_field
        math=equation_field(r'EQ \f(1;\r(3,\f(a,b)))')
        self.assertEqual(math.count("<m:f>"),2)
        self.assertIn("<m:deg>",math)
        self.assertIn("1",math)
        self.assertIn("(x,y)",equation_field(r'eq \F((x,y),c)'))
        for code in (r'INCLUDEPICTURE "external"',r'EQ \invalid(1)',r'EQ \f(x,)',r'EQ \f(a,b',r'EQ \f(a,b,c)'):
            with self.assertRaises(ValueError):equation_field(code)

    @staticmethod
    def word_sample(extra=""):
        from io import BytesIO
        from ppt_native_word import W,M
        p=BytesIO()
        source=f"""<w:document xmlns:w="{W[1:-1]}" xmlns:m="{M[1:-1]}"><w:body>
          <w:p><w:r><w:t>A.</w:t></w:r>
          <m:oMath><m:f><m:num><m:r><m:t>x</m:t></m:r></m:num><m:den><m:r><m:t>y</m:t></m:r></m:den></m:f></m:oMath>
          <w:r><w:tab/><w:t>B.</w:t></w:r>
          <w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>eq \\f</w:instrText></w:r>
          <w:r><w:instrText>(1,2)</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>
          <w:r><w:t>CACHE</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>
          <w:r><w:rPr><w:vertAlign w:val="subscript"/></w:rPr><w:t>n</w:t></w:r>
          {extra}</w:p><w:sectPr/></w:body></w:document>"""
        with ZipFile(p,"w") as z:z.writestr("word/document.xml",source)
        return p.getvalue()

    def test_embedded_word_equations_keep_reference_and_parse_only_safe_fields(self):
        from ppt_native_word import attach
        from deck import element
        o=element("image",w=200,h=40,asset="a"*64)
        self.assertTrue(attach(o,self.word_sample()))
        self.assertEqual(o["type"],"formula")
        self.assertEqual(o["original"]["omml"],o["omml"])
        self.assertEqual(o["asset"],"a"*64)
        self.assertNotIn("CACHE",o["text"])
        r=o["richText"]["paragraphs"][0]["runs"]
        self.assertEqual([k["wordSource"]for k in r if k["kind"]=="math"],["omml","eq"])
        self.assertLess(r[-1]["shift"],0)
        for data in (self.word_sample("<w:r><w:drawing/></w:r>"), self.word_sample(
                '<w:r><w:fldChar w:fldCharType="begin"/><w:instrText>INCLUDEPICTURE</w:instrText>'
                '<w:fldChar w:fldCharType="end"/></w:r>'), b"unreadable"):
            preview=element("image",w=140,h=20,asset="a"*64)
            old=preview.copy()
            self.assertFalse(attach(preview,data))
            self.assertEqual(preview,old)


class NativeFidelity(unittest.TestCase):
    def test_office_short_and_long_anchors_do_not_share_coordinate_order(self):
        from ppt_native_records import record as parse
        from ppt_native_binary import box_of
        for raw in (struct.pack("<4h",-8,240,600,90),struct.pack("<4i",240,-8,600,90)):
            data=record(0xf004,record(0xf00a,struct.pack("<II",7,0xa80),1)+
                        record(0xf010,raw),container=True)
            self.assertEqual(box_of(parse(data,0),{4:49*65536})[4:],(-49,False,True))
            self.assertEqual(box_of(parse(data,0),{})[:4],(240,-8,360,98))

    def test_group_scale_preserves_rotation_without_shear(self):
        m=Matrix().group(20,0,300,200,0,0,100,100)
        a=m.box(40,30,20,40,30)
        self.assertEqual((a["rotation"],a["w"],a["h"],a["x"],a["y"]),(30,60,80,140,60))
        b=m.box(40,30,20,40,70)
        self.assertEqual((b["rotation"],b["w"],b["h"]),(70,40,120))
        self.assertEqual(m.box(40,30,20,40,30,True,True)["pptFlip"],[True,True])

    def test_behavior_spans_include_offsets_and_auto_reverse(self):
        from ppt_timing import behavior_span
        root=read_xml(b'<cTn><childTnLst><anim><cTn dur="300"/></anim><anim><cTn dur="100" autoRev="1">'
            b'<stCondLst><cond delay="300"/></stCondLst></cTn></anim></childTnLst></cTn>')
        step={"effect":"in-Fade"}
        behavior_span(root,root[0],step)
        self.assertEqual(step["duration"],.5)
        appear={"effect":"in-Appear"}
        root=read_xml(b'<cTn><childTnLst><set><cTn dur="1"><stCondLst><cond delay="499"/></stCondLst>'
                      b'</cTn></set></childTnLst></cTn>')
        behavior_span(root,root[0],appear)
        self.assertEqual(appear["duration"],.5)
        self.assertEqual(appear["pptShowAt"],.499)

    def test_binary_paragraph_end_tolerance(self):
        from ppt_native_time import _paragraph
        o={"richText":{"paragraphs":[{"runs":[{"kind":"text","text":value}]}
                                    for value in ("Title 1","A long answer","Second answer")]}}
        self.assertEqual(_paragraph(o,6,20),[1,1])
        self.assertEqual(_paragraph(o,8,36),[1,2])
        self.assertEqual(_paragraph(o,0,8),[0,0])

    def test_normal_fit_spacing_is_a_reduction_from_the_paragraph_value(self):
        from ppt_native_text import text_body
        body=read_xml(f'<a:txBody {NS}><a:bodyPr><a:normAutofit lnSpcReduction="20000"/></a:bodyPr>'
               '<a:p><a:pPr><a:lnSpc><a:spcPct val="130000"/></a:lnSpc></a:pPr>'
               '<a:r><a:t>demo</a:t></a:r></a:p></a:txBody>'.encode())
        doc=text_body(body,{})
        self.assertAlmostEqual(doc['paragraphs'][0]['line'],1.1)

    def test_binary_word_pieces_ignore_orphan_and_keep_subscript(self):
        from io import BytesIO
        from unittest.mock import MagicMock
        from ppt_native_doc import paragraphs
        from ppt_native_word import attach
        from deck import element
        raw=bytearray(4096)
        for pos,n in ((0,0xa5ec),(2,0xc1),(10,0x200),(32,14),(62,22),(152,93)):
            struct.pack_into("<H",raw,pos,n)
        raw[1200:1212]="unused".encode("utf-16-le")
        raw[1600:1606]="v0\r".encode("utf-16-le")
        struct.pack_into("<I",raw,76,3)
        table=bytearray(256)
        struct.pack_into("<II",raw,250,0,12)
        struct.pack_into("<III",table,0,1600,1606,4)
        struct.pack_into("<III",raw,2048,1600,1602,1606)
        raw[2060:2062]=bytes([0,32])
        raw[2112:2116]=bytes([3,0x48,0x2a,2])
        raw[2559]=2
        struct.pack_into("<II",raw,418,24,21)
        struct.pack_into("<BIIIHIH",table,24,2,16,0,3,0,1600,0)
        streams={"WordDocument":raw,"1Table":table}
        ole=MagicMock()
        ole.exists.side_effect=lambda n:n in streams
        ole.get_size.side_effect=lambda n:len(streams[n])
        ole.openstream.side_effect=lambda n:BytesIO(streams[n])
        with patch("olefile.OleFileIO")as cf:
            cf.return_value.__enter__.return_value=ole
            header=bytes.fromhex("d0cf11e0a1b11ae1")
            doc=paragraphs(header)
            self.assertEqual([r["text"] for r in doc[0]["runs"]],["v","0"])
            self.assertEqual(doc[0]["runs"][1]["shift"],-.2)
            o=element("image",w=110,h=50,asset="a"*64)
            self.assertTrue(attach(o,header))
            self.assertEqual(o["text"],"v0")
            self.assertEqual(o["pptWord"],"doc")
            raw[1600]=1
            self.assertFalse(attach(o,header))
            raw[1600]=ord("v")
            struct.pack_into("<H",raw,10,0x300)
            self.assertFalse(attach(o,header))

    def test_binary_wordart_shape_preserves_string_and_extrusion(self):
        from ppt_native_binary import text_effects
        obj=dict(text="AB",w=374,h=141,color="#FF0000")
        text_effects(obj,153,{703:0xa000a,645:228600,647:0xcc6600,720:(-45*65536)&0xffffffff},[])
        self.assertEqual(obj["text"],"AB")
        self.assertEqual(obj["pptTextWarp"],"textCurveDown")
        dx,dy,col=obj["pptExtrusion"]
        self.assertEqual(col,"#0066CC")
        self.assertAlmostEqual(dx,-6.364,places=2)
        self.assertAlmostEqual(dy,dx,places=3)
        plain=dict(text="Plain")
        text_effects(plain,136,{703:8},[])
        self.assertEqual(plain,{"text":"Plain"})

    def test_mp4_sample_entries_ignore_payload_and_read_all_tracks(self):
        from ppt_native_video import mp4_codecs, movie
        def atom(kind, data):return struct.pack(">I4s",8+len(data),kind)+data
        def track(tag):
            sample=struct.pack(">II",0,1)+atom(tag,bytes(20))
            for level in (b"stsd",b"stbl",b"minf",b"mdia",b"trak"):
                sample=atom(level,sample)
            return sample
        header=atom(b"ftyp",b"isom")+atom(b"mdat",b"mp4v"+track(b"mp4v"))
        body=track(b"mp4a")+track(b"avc1")
        data=header+struct.pack(">I4sQ",1,b"moov",16+len(body))+body
        self.assertEqual(mp4_codecs(data),{b"mp4a",b"avc1"})
        self.assertEqual(movie(data,".mp4",None),("video/mp4",data))
        self.assertFalse(mp4_codecs(data[:-1]))
        self.assertFalse(mp4_codecs(header+b"\0\0\0\4moov"))
        self.assertEqual(mp4_codecs(header+atom(b"moov",track(b"mp4v"))),{b"mp4v"})

    def test_old_mp4_keeps_source_and_respects_cancel(self):
        from ppt_native_ooxml import XMLPage
        from ppt_native import Materials
        from deck import asset_ids
        from types import SimpleNamespace
        original=b"\x00\x00\x00\x0cftypisom"
        with tempfile.TemporaryDirectory()as tmp:
            store=Materials(Path(tmp),None)
            warnings=[]
            page=SimpleNamespace(reader=SimpleNamespace(data=lambda path:original,assets=store),warn=warnings.append)
            old=hashlib.sha256(original).hexdigest()
            obj={"asset":"c"*64}
            with patch.object(store,"movie",return_value=("video/mp4","d"*64)):
                XMLPage.add_media(page,obj,("clips/old.mp4",".mp4",False))
            self.assertEqual(obj["pptOriginalMedia"],old)
            self.assertEqual(store.files[old][1].read_bytes(),original)
            self.assertEqual(obj["poster"],"c"*64)
            self.assertEqual(obj["asset"],"d"*64)
            deck={"slides":{"p1":{"elements":{"e":obj}}}}
            self.assertEqual(asset_ids(deck),{old,"c"*64,"d"*64})
            with patch.object(store,"movie",side_effect=ValueError("no decoder")):
                back={}
                XMLPage.add_media(page,back,("clips/old.mp4",".mp4",False))
            self.assertEqual(back["asset"],old)
            self.assertNotIn("pptOriginalMedia",back)
            self.assertIn("声音",warnings[-1])
            with patch.object(store,"movie",side_effect=InterruptedError("cancel")),self.assertRaises(InterruptedError):
                XMLPage.add_media(page,{},("clips/old.mp4",".mp4",False))

    def test_mp4_canonicalization_touches_only_new_encoder_dates(self):
        from ppt_native_video import _clear_generated_dates, movie
        def atom(tag, data):return struct.pack(">I4s",8+len(data),tag)+data
        clock=b"\x01\0\0\0"+b"C"*16+b"TIMESCALE"
        track=b"\0\0\0\0"+b"T"*8+b"TRACK-ID"
        def clip(clock,track):
            return (atom(b"ftyp",b"isom") + atom(b"mdat",b"unchanged media payload mvhd")
                    +atom(b"moov",atom(b"mvhd",clock)+atom(b"trak",
                       atom(b"tkhd",track)+atom(b"mdia",atom(b"mdhd",clock)))))
        data=clip(clock,track)
        self.assertEqual(movie(data,".mp4",None),("video/mp4",data))
        with tempfile.TemporaryDirectory()as tmp:
            p=Path(tmp)/"derived.mp4"
            p.write_bytes(data)
            _clear_generated_dates(p)
            expected=clip(clock[:4]+bytes(16)+clock[20:],track[:4]+bytes(8)+track[12:])
            self.assertEqual(p.read_bytes(),expected)
            _clear_generated_dates(p)
            self.assertEqual(p.read_bytes(),expected)
            p.write_bytes(data[:-1])
            _clear_generated_dates(p)
            self.assertEqual(p.read_bytes(),data[:-1])

    def test_soft_break_size_and_bullet_are_preserved(self):
        from ppt_native_text import text_body
        body=read_xml(f'<a:txBody {NS}><a:bodyPr/><a:p><a:pPr marL="127000" indent="-127000">'
            '<a:buFont typeface="Arial"/><a:buSzPct val="80000"/><a:buChar char="•"/></a:pPr>'
            '<a:r><a:rPr sz="2400"/><a:t>text</a:t></a:r><a:br><a:rPr sz="2400"/></a:br>'
            '<a:endParaRPr sz="800"/></a:p></a:txBody>'.encode())
        para=text_body(body,{})["paragraphs"][0]
        self.assertEqual(para["bulletFont"],"Arial")
        self.assertEqual(para["bulletScale"],.8)
        self.assertEqual(para["indent"],-10)
        self.assertEqual(para["breakEndSize"],8)
