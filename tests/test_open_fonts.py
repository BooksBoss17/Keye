"""Portable and editable open-font policy. Synthetic decks only."""
from pathlib import Path
import base64
import hashlib
import io
import json
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import ppt_fonts as fonts
import portable
import ppt_native_stream
from deck import blank,element,add_element
from test_ppt_native import xml_sample, binary_sample


def example():
    d = blank("Fonts")
    page = d["slides"]["p1"]
    for i,(name,text) in enumerate([
        ("微软雅黑","可页开源字体 Aa 123"),
        ("仿宋","初速度 v₀ 与位移 s"),
        ("华文楷体","霞鹜文楷 运动和力"),
        ("华文行楷","牛顿运动定律"),
        ("Calibri","Carlito Aa 0.25"),
        ("Comic Sans MS","Comic Neue Aa 45"),
        ("Cambria Math","x + y = π ∑ 123"),
        ("Unknown Name","没有授权则回退到默认字体"),
    ]):
        add_element(page,element("text",text=text,font=name,x=32,y=22+61*i,
                                 w=873,h=57,size=30,color="#17243c",bold=False))
    fonts.apply_import_fonts(d)
    return d


class TestOpenFonts(unittest.TestCase):
    def test_catalog_license_and_replacements(self):
        self.assertEqual(len(fonts.FONTS),7)
        self.assertEqual(set(fonts.CATALOG),fonts.FONT_FILES)
        for f, info in fonts.CATALOG.items():
            self.assertEqual(info["license"],"OFL-1.1")
            for key, digest in [(f,"sha256"),(info["notice"],"license_sha256")]:
                self.assertEqual(hashlib.sha256((fonts.ROOT/key).read_bytes()).hexdigest(),info[digest])
            self.assertIn("SIL OPEN FONT LICENSE Version 1.1",(fonts.ROOT/info["notice"]).read_text("utf8"))
        self.assertEqual(fonts.replacement("Aa Custom"),fonts.SANS)
        self.assertEqual(fonts.replacement(" @华文楷体 "),fonts.KAI)
        self.assertEqual(fonts.replacement("  CALIBRI  "),fonts.LATIN)
        self.assertEqual(fonts.replacement("Cambria Math"),fonts.MATH)
        self.assertEqual(fonts.replacement("../untrusted.ttf"),fonts.SANS)

    def test_each_ppt_layer(self):
        d=blank("Layers")
        obj=element("text",font="黑体",text="A甲")
        obj["richText"]=dict(paragraphs=[dict(bulletFont="私有",runs=[
            dict(kind="text",font="楷体",latin="Calibri",text="A甲",bold=True,italic=True)])])
        obj["pptText"]=dict(original=dict(font="黑体"),lines=[dict(runs=[dict(font="仿宋")])])
        add_element(d["slides"]["p1"],obj)
        fonts.apply_import_fonts(d)
        self.assertEqual(obj["font"],fonts.SANS)
        self.assertEqual(obj["pptText"]["original"]["font"],obj["font"])
        self.assertEqual(obj["pptText"]["lines"][0]["runs"][0]["font"],fonts.SERIF)
        self.assertEqual(obj["richText"]["paragraphs"][0]["bulletFont"],fonts.SANS)
        self.assertIn((fonts.LATIN,(True,True)),fonts._plan(d))
        captured=json.dumps(d,sort_keys=True)
        fonts.apply_import_fonts(d)
        self.assertEqual(captured,json.dumps(d,sort_keys=True))

    def test_chart_and_legacy_css(self):
        d=blank("Chart")
        obj=element("chart",font="Noto Sans SC",text="A\\t5")
        obj["pptChart"]={"series":["铝块"]}
        add_element(d["slides"]["p1"],obj)
        planned=fonts._plan(d)
        self.assertIn(ord("铝"),planned[fonts.SANS,(False,False)])
        obj["font"]="Calibri"
        self.assertEqual(fonts.included_families(d),[fonts.SERIF])

    def test_non_licensed_pptx_does_not_open_font_parts(self):
        from zipfile import ZipFile,ZIP_DEFLATED
        from test_ppt_native import R
        import studio
        with tempfile.TemporaryDirectory() as temp:
            p=Path(temp)
            xml_sample(p/'source.pptx')
            with ZipFile(p/'source.pptx') as src,ZipFile(p/'demo.pptx','w',ZIP_DEFLATED) as out:
                for name in src.namelist():
                    data=src.read(name)
                    if name=='ppt/presentation.xml':
                        data=data.replace(b'</p:presentation>',b'<p:embeddedFontLst><p:embeddedFont><p:font typeface="Noto Sans SC"/><p:regular r:id="r99"/></p:embeddedFont></p:embeddedFontLst></p:presentation>')
                    if name=='ppt/_rels/presentation.xml.rels':
                        data=data.replace(b'</Relationships>',f'<Relationship Id="r99" Type="{R}/font" Target="fonts/a.fntdata"/></Relationships>'.encode())
                    out.writestr(name,data)
                out.writestr('ppt/fonts/a.fntdata',b'not permitted font content')
            old=ZipFile.open
            def check(z, member,*a,**kw):
                self.assertFalse(str(getattr(member,"filename",member)).lower().endswith('.fntdata'))
                return old(z,member,*a,**kw)
            binary_sample(p/'demo.ppt')
            with patch.object(ZipFile,"open",check):
                for inp in ('demo.ppt','demo.pptx'):
                    dest=p/(inp+'.htmlppt')
                    studio.convert_presentation(p/inp,dest)
                    from htmlppt import read_htmlppt
                    with dest.open('rb') as stream:
                        package = read_htmlppt(stream)
                    self.assertNotIn("pptFonts", package["deck"])
                    self.assertNotIn(base64.b64encode(b'not permitted font content'), json.dumps(package).encode())

    def test_wps_editable_text_and_picture_original(self):
        from test_ppt_native import PXL
        from store import Store
        with tempfile.TemporaryDirectory() as folder:
            p=Path(folder)
            (p/"bg.png").write_bytes(PXL)
            shape=dict(id="e1",z=1,name="Text",type=17,text="一页",font="未经授权的字体",
                       x=1,y=5,w=200,h=45,fontSize=22,asset="bg.png")
            page=dict(page=1,transition="",reference="bg.png",background="bg.png",
                      elements=[shape],sequence=[])
            (p/"deck.json").write_text(json.dumps(dict(width=960,height=540,slides=[page])),encoding="utf8")
            lib=Store(p/"library.sqlite")
            obj=lib.portable(portable.from_layers(lib,p,"test"))["deck"]["slides"]["p1"]["elements"]["e1"]
            self.assertEqual(obj["font"],fonts.SANS)
            self.assertEqual(obj["font"],obj["original"]["font"])
            self.assertIn("asset",obj)

    def test_stream_and_editor_export_match(self):
        d=example()
        out=io.BytesIO()
        ppt_native_stream.stream_offline(out,None,d,files={})
        data=out.getvalue()
        self.assertEqual(data,portable.offline_pack(dict(deck=d,assets={})).encode())
        self.assertNotIn(b"url('/fonts/",data)
        self.assertIn(b"SIL OPEN FONT LICENSE Version 1.1",data)
        self.assertIn(b"Carlito",data)
        self.assertEqual(len(fonts.included_families(d)),7)
        self.assertNotIn(b"font:Unknown Name",data)
        try:
            import uharfbuzz as hb
        except ImportError:
            self.assertIn(b'data:font/ttf',data)
        else:
            self.assertEqual(data.count(b'data:font/woff;'), 6)
            self.assertLess(len(data),8*1024*1024)

    def test_all_latin_faces_round_trip_to_the_exact_catalogued_sfnt(self):
        import struct
        import zlib
        for family in sorted(fonts.LATIN_FACES):
            for style in fonts.STYLES:
                path = fonts.ROOT / fonts._filename(family, style)
                raw = path.read_bytes()
                data, ext, fmt = fonts._web_data(family, path, {65})
                self.assertEqual((data[:4], ext, fmt), (b"wOFF", "woff", "woff"))
                self.assertLess(len(data), len(raw))
                _, flavor, size, count, _, sfnt_size = struct.unpack_from(">4s4sIHHI", data)
                self.assertEqual((size, sfnt_size), (len(data), len(raw)))
                power = count.bit_length()-1
                header = struct.pack(">4s4H", flavor, count, 16 << power, power, 16*count-(16 << power))
                tables = [struct.unpack_from(">4sIIII", data, 44+i*20) for i in range(count)]
                self.assertEqual(tables, sorted(tables))
                body, directory = bytearray(), []
                for tag, offset, packed, length, checksum in sorted(tables, key=lambda t:t[1]):
                    block = data[offset:offset+packed]
                    if packed < length:
                        block = zlib.decompress(block)
                    self.assertEqual(len(block), length)
                    directory.append(struct.pack(">4sIII", tag, checksum, 12+16*count+len(body), length))
                    body.extend(block + b"\0"*(-length%4))
                original = header + b"".join(sorted(directory)) + body
                self.assertEqual(hashlib.sha256(original).hexdigest(), fonts.CATALOG[path.name]["sha256"])
        path = fonts.ROOT / fonts._filename(fonts.MATH, (False, False))
        self.assertEqual(fonts._web_data(fonts.MATH, path, {65}), (path.read_bytes(), "ttf", "truetype"))

    def test_woff_embedded_for_web_only(self):
        try:
            import uharfbuzz as hb
        except ImportError:
            self.assertEqual(fonts._web_data(fonts.KAI,fonts.ROOT/"LXGWWenKai-Regular.ttf",{65})[1],"ttf")
            return
        filename=fonts.ROOT/"LXGWWenKai-Regular.ttf"
        data,mime,fmt=fonts._web_data(fonts.KAI,filename,{ord("甲"),ord("乙")})
        self.assertEqual((data[:4],mime,fmt),(b"wOFF","woff","woff"))
        self.assertLess(len(data),filename.stat().st_size//10)

    def test_plain_text_subscript_gets_an_offline_math_fallback(self):
        d=blank("Units")
        obj=element("text",text="初速度 v₀",font="仿宋")
        add_element(d["slides"]["p1"],obj)
        fonts.apply_import_fonts(d)
        self.assertIn(fonts.MATH,fonts.included_families(d))
        self.assertEqual(obj["font"],fonts.SERIF)

    def test_metadata_changed_fails_closed(self):
        with patch.dict(fonts.CATALOG,{"NotoSansSC.ttf":{"sha256":"wrong"}}):
            with self.assertRaises(ValueError):
                fonts._web_data(fonts.SANS,fonts.ROOT/"NotoSansSC.ttf",{65})

    def test_new_text_after_edit_collects_new_characters(self):
        d=blank("Edit")
        text=element("text",text="甲",font=fonts.KAI)
        add_element(d["slides"]["p1"],text)
        old=fonts._plan(d)
        text["text"]="甲乙"
        now=fonts._plan(d)
        self.assertNotIn(ord("乙"),old[fonts.KAI,(False,False)])
        self.assertIn(ord("乙"),now[fonts.KAI,(False,False)])
        self.assertIn(ord("乙"),now[fonts.SANS,(False,False)])
