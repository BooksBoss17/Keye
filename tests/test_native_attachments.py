"""Synthetic document fixtures. No network, paid provider, personal files or GPU needed."""
import hashlib
import json
from pathlib import Path
import struct
import sys
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import agent_inbox
from attachment_reader import Reader, InputError
from native_attachments import Attachments, prepare, validate_files
from native_gateway import NativeError
from native_tools import Draft
from deck import blank, uid
from store import Store


class AttachmentChecks(unittest.TestCase):
    def setUp(self):
        folder=tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.home=Path(folder.name)
        self.store=Store(self.home/"library.sqlite")
        self.aid=self.store.asset("application/octet-stream",b"lesson 3")
        self.item=dict(name="讲义.txt",asset=self.aid)

    def test_limits_and_reference_validation(self):
        with self.store.db() as db:
            validate_files(db,[self.item])
            for request in ([],self.item,[self.item]*13,[dict(self.item,asset="0"*64)],
                            [dict(self.item,path="secret")],[dict(self.item,name="../etc.txt")],
                            [dict(self.item,name="x.cmd")],[dict(self.item,name="C:\\x.pdf")]):
                with self.assertRaises(ValueError):validate_files(db,request)

    def test_never_forward_to_an_external_session(self):
        key=self.store.create(blank("测试"))
        with self.assertRaisesRegex(ValueError,"连接 API"):
            agent_inbox.submit(self.store,dict(deck=key,room=uid(),channel="feedback",request=uid(),
                    actor="test",base=0,context=dict(slide="p1",selection=[],documentAttachments=[self.item]),message="read"))

    def test_attachment_tools_exist_only_for_current_turn(self):
        d=Draft(blank("test"),dict(slide="p1"),readonly=True)
        with prepare(self.store,[self.item],lambda:None,lambda *a:None)as files:
            meta,images=d.attach(files)
            self.assertEqual(images,[])
            self.assertEqual(meta[0]["sample"][0]["text"],"lesson 3")
            self.assertNotIn(self.aid,json.dumps(meta))
            self.assertNotIn(str(self.home),json.dumps(meta))
            self.assertEqual(d.call("read_attachment",dict(file=1,page=1))["text"],"lesson 3")
            self.assertEqual(d.call("search_attachments",{"query":"lesson"})[0]["page"],1)
            for args in (dict(file=0,page=1),dict(file=1,page=-1),dict(file=True,page=1),
                         dict(file=1,page=1,path="x"),dict(file=1,page=1,offset=9999)):
                with self.assertRaises(ValueError):d.call("read_attachment",args)
            self.assertNotIn("edit_draft",[t["name"] for t in d.tools])
            tmp=files.files[0][1]
        self.assertFalse(tmp.exists())
        with self.assertRaises(ValueError):
            Draft(blank("test"),dict(slide="p1")).call("read_attachment",dict(file=1,page=1))

    def test_cancelled_job_does_not_read_queued_files(self):
        def stop():raise InterruptedError()
        with patch("native_attachments.decode") as read:
            with self.assertRaises(InterruptedError):
                with prepare(self.store,[self.item],stop,lambda *a:None):self.fail()
            read.assert_not_called()

    def test_long_document_find_and_next_offset(self):
        pages=[dict(format="text",text="n"*13000,figures=[])for _ in range(9)]
        pages[-1]["text"]+="末页推导"
        a=Attachments([("exam.pdf",self.home,pages)],lambda:None)
        docs,_=a.start()
        self.assertGreater(docs[0]["remaining"],0)
        self.assertEqual(docs[0]["sample"][0]["nextOffset"],6000)
        match=a.find(dict(query="末页推导"))[0]
        part=a.read({k:match[k] for k in ("file","page","offset")},[])
        self.assertIn("末页推导",part["text"])

    def test_word_paragraph_table_equation_deleted_and_external(self):
        file=self.home/"a.docx"
        with ZipFile(file,"w")as z:
            z.writestr("word/document.xml",'<document><body><p><r><t>例题</t><t>x=3</t></r>'
                       '<del><r><t>删除内容</t></r></del><r><rPr><vanish/></rPr><t>隐藏</t></r></p>'
                       '<tbl><tr><tc><p><t>动能</t></p></tc><tc><p><t>72 J</t></p></tc></tr></tbl>'
                       '<blip xmlns:r="r" r:embed="a"/></body></document>')
            z.writestr("word/_rels/document.xml.rels",'<Relationships><Relationship Id="a" Type="r/image" '
                       'Target="https://example.invalid/not-read" TargetMode="External"/></Relationships>')
        data=Reader(self.home).read(file)[0]
        self.assertEqual(data['text'],"例题x=3\n动能\t72 J")
        self.assertTrue(data["unreadImage"])

    def test_docx_fraction_keeps_denominator_and_exponent(self):
        file=self.home/"fraction.docx"
        with ZipFile(file,"w")as z:
            z.writestr("word/document.xml",'<document xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">'
                '<body><p><m:oMath><m:f><m:num><m:r><m:t>1</m:t></m:r></m:num>'
                '<m:den><m:r><m:t>2</m:t></m:r></m:den></m:f><m:r><m:t>m</m:t></m:r>'
                '<m:sSup><m:e><m:r><m:t>v</m:t></m:r></m:e><m:sup><m:r><m:t>2</m:t></m:r></m:sup>'
                '</m:sSup></m:oMath></p></body></document>')
        text=Reader(self.home).read(file)[0]['text']
        self.assertEqual(text,r"$\frac{1}{2}mv^{2}$")

    def test_docx_reject_dtd(self):
        file=self.home/"b.docx"
        with ZipFile(file,"w")as z:z.writestr("word/document.xml",'<!DOCTYPE d [<!ENTITY x "test">]><d><body>&x;</body></d>')
        with self.assertRaises(InputError):Reader(self.home).read(file)

    def test_old_doc_utf16_piece(self):
        from test_ppt_native import binary_sample
        path=self.home/"old.doc"
        binary_sample(path)
        raw=bytearray(path.read_bytes())
        for start,label in [(1152,"0Table"),(1280,"WordDocument")]:
            encoded=(label+"\0").encode("utf-16le")
            raw[start:start+64]=encoded.ljust(64,b"\0")
            struct.pack_into("<H",raw,start+64,len(encoded))
        data="试题 6\r质量 25 kg"
        word=bytearray(4096)
        word[:2]=b"\xec\xa5"
        struct.pack_into("<I",word,76,len(data))
        clx=b"\x02"+struct.pack("<IIII",16,0,len(data),1024<<16)+bytes(4)
        struct.pack_into("<II",word,418,0,len(clx))
        word[1024:1024+2*len(data)]=data.encode("utf-16le")
        raw[1536:5632]=clx.ljust(4096,b"\0")
        raw[5632:9728]=word
        path.write_bytes(raw)
        self.assertEqual(Reader(self.home).read(path)[0]['text'],"试题 6\n质量 25 kg")


    def test_paged_scans_and_unrendered_text(self):
        pages=[dict(text="目录" if not n else "",format="text",figures=[],preview=bool(n)) for n in range(7)]
        a=Attachments([("report.pdf",self.home,pages)],lambda:None)
        def raster(folder,numbers):
            for n in numbers:(folder/f"pdf-{n}.jpg").write_bytes(b"image")
        with patch.object(a,"render",side_effect=raster) as render:
            docs,pics=a.start()
            render.assert_called_once_with(self.home,[2,3,4,5])
            self.assertEqual(len(pics),8)
            self.assertTrue(docs[0]["sample"][5]["moreImages"])
            self.assertEqual(docs[0]["sample"][0]["text"],"目录")
            self.assertFalse((self.home/"pdf-1.jpg").exists())
            images=[]
            for n in [6,1,6]:a.read(dict(file=1,page=n),images)
            self.assertEqual([i["text"] for i in images[::2]],["附件 1 第 6 页或段，图 1","附件 1 第 1 页或段，图 1"])
            self.assertEqual(a.find(dict(query="目录"))[0]["page"],1)

    def test_direct_rejects_partial_input_before_model(self):
        for pages in ([dict(text="x"*36001,figures=[],format="text")],
                      [dict(text="",figures=[],format="text",preview=True)]*13,
                      [dict(text="x",unreadImage=True,figures=[],format="section")]):
            a=Attachments([("doc.pdf",self.home,pages)],lambda:None)
            with self.assertRaisesRegex(NativeError,"直接编辑"):a.start(direct=True)

    def test_direct_preserves_long_text(self):
        body="资料"*6500
        a=Attachments([("notes.txt",self.home,[dict(text=body,figures=[],format="text")])],lambda:None)
        docs,images=a.start(direct=True)
        self.assertEqual(images,[])
        self.assertEqual(docs[0]["sample"][0]["text"],body)

    def test_attachment_cannot_leak_into_a_client_session(self):
        with patch.object(agent_inbox,"destination",return_value="session:existing"):
            key=self.store.create(blank("测试"))
            with self.assertRaises(ValueError):
                agent_inbox.submit(self.store,dict(deck=key,room=uid(),channel="session:existing",request=uid(),
                    base=0,context=dict(slide="p1",selection=[],documentAttachments=[self.item]),message="read"))
