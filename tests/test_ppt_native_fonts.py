"""Synthetic font-container tests. Never put a font from a personal document in a fixture."""
from pathlib import Path
from types import SimpleNamespace
import sys
import json
import struct
import hashlib
import unittest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from deck import asset_ids,blank,element,validate
from ppt_native_fonts import embedding,font_usage,retain
from ppt_native_ooxml import read_xml
from ppt_native_draw import shape_text_insets
from ppt_native_text import text_body
from motion import player_script


def fake(permission=8,flags=4,binding=""):
    data=bytearray(80)
    for value in ("Example","Regular","Version","Example",binding):
        b=value.encode("utf-16-le")
        data+=struct.pack("<HH",0,len(b))+b
    data+=bytes(20)
    data+=b"example-not-a-real-font"
    struct.pack_into("<IIII",data,0,len(data),len(b"example-not-a-real-font"),0x20002,flags)
    struct.pack_into("<HH",data,32,permission,0x504c)
    return bytes(data)


class FontHandling(unittest.TestCase):
    def test_rights_bounds_and_embedded_origin(self):
        for allowed in (0,8,256,264):self.assertTrue(embedding(fake(allowed)))
        for blocked in (2,4,12,0x200,0xff):
            self.assertFalse(embedding(fake(blocked)))
        self.assertFalse(embedding(fake(264,5)))
        self.assertFalse(embedding(fake(8,0x10000004)))
        self.assertFalse(embedding(fake(binding="restricted.invalid")))
        self.assertFalse(embedding(fake()[:-1]))
        self.assertFalse(embedding(b"invalid"))

    def test_only_referenced_faces_and_optional_offline_runtime(self):
        deck=blank("Synthetic type")
        page=deck["slides"]["p1"]
        label=element("text",text="a",font="Example",size=18)
        label["richText"]={"version":1,"paragraphs":[{"id":"p1","runs":[
            {"id":"r1","kind":"text","text":"a","font":"Other","latin":"Example"}]}]}
        page["elements"]["title"]=label
        page["order"].append("title")
        self.assertEqual(font_usage(deck),{"Example":{(False,False)}})
        self.assertNotIn('mtx-decompressor',player_script(deck))
        data=fake()
        key=hashlib.sha256(data).hexdigest()
        xml=read_xml(b"""<presentation xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
          <embeddedFontLst><embeddedFont><font typeface="Example"/>
            <regular r:id="f1"/><bold r:id="f2"/></embeddedFont>
          <embeddedFont><font typeface="Other"/><regular r:id="f3"/></embeddedFont>
          </embeddedFontLst></presentation>""")
        requested=[]
        def lookup(path,size):
            requested.append(path)
            return data
        reader=SimpleNamespace(root=xml,main='ppt/presentation.xml',messages=set(),
                path=lambda p,k:k+'.fntdata',data=lookup,
                archive=SimpleNamespace(getinfo=lambda p:SimpleNamespace(file_size=len(data))),
                assets=SimpleNamespace(put=lambda m,d:hashlib.sha256(d).hexdigest()))
        retain(reader,deck)
        self.assertEqual(requested,["f1.fntdata"])
        self.assertEqual(asset_ids(deck),{key})
        validate(deck)
        runtime=player_script(deck)
        self.assertIn("mtx-decompressor",runtime)
        self.assertNotIn("__MTX_CODE__",runtime)
        self.assertNotIn("</script",runtime.lower())
        deck["pptFonts"][0]["asset"]="../outside"
        with self.assertRaises(ValueError):validate(deck)

    def test_integrity_of_local_decoder(self):
        folder=Path(__file__).resolve().parents[1]/"ui/vendor/mtx-decompressor"
        record=json.loads((folder/"provenance.json").read_bytes())
        self.assertEqual(record["license"],"MPL-2.0")
        for key,v in record["sha256"].items():self.assertEqual(hashlib.sha256((folder/key).read_bytes()).hexdigest(),v)

    def test_vertical_writing_and_callout_text_region(self):
        body=read_xml('<a:txBody xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
            '<a:bodyPr vert="mongolianVert"/><a:p><a:r><a:t>试写</a:t></a:r></a:p></a:txBody>'.encode())
        doc=text_body(body,{})
        self.assertEqual(doc["writing"],"mongolianVert")
        obj=dict(richText=doc,w=216,h=216)
        shape_text_insets(obj,"cloudCallout")
        self.assertTrue(doc["shapeRegion"])
        self.assertAlmostEqual(doc["insets"][0],29.77+7.2)
        self.assertAlmostEqual(doc["insets"][2],45.13+7.2)
