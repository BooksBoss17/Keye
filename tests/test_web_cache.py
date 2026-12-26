import tempfile
import unittest
from pathlib import Path
import sys
from unittest.mock import patch

sys.path.insert(0,str((Path(__file__).resolve().parents[1])))
from deck import blank
from portable import offline
from save_as import save_working_file
from store import Store
import web_cache


class WebPageCache(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.directory=Path(temp.name)
        self.store=Store(self.directory/"studio.sqlite")
        self.asset=self.store.asset("application/octet-stream",b"<title>Example</title>")
        self.deck=blank("Experiment")
        self.deck["slides"]["p1"]["webPage"]=self.asset
        self.key=self.store.create(self.deck)
        self.scope=(self.key,"p1",self.asset)

    def test_persists_without_altering_document_or_copy(self):
        initial=offline(self.store,self.key)
        web_cache.apply(self.store,self.scope,{"op":"set","key":"result","value":"cached-value-only","revision":0})
        self.assertEqual(web_cache.open_page(Store(self.store.path),"test",*self.scope)["items"],{"result":"cached-value-only"})
        self.assertEqual(self.store.state(self.key)["revision"],0)
        self.assertEqual(initial,offline(self.store,self.key))
        file=self.directory/"another.htmlppt"
        copy=save_working_file(self.store,self.key,0,file)
        from zipfile import ZipFile
        with ZipFile(file) as archive:
            for name in archive.namelist():
                self.assertNotIn(b"cached-value-only", archive.read(name))
        self.assertEqual(web_cache.open_page(self.store,"test",copy["id"],"p1",self.asset)["items"],{})
        self.store.delete(self.key,0)
        with self.store.db() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM web_page_cache").fetchone()[0],0)

    def test_scope_quota_and_stale_writer(self):
        with self.assertRaises(ValueError):
            web_cache.open_page(self.store,"test",self.key,"p2",self.asset)
        one=web_cache.open_page(self.store,"test",*self.scope)
        other=self.store.create(self.deck)
        two=web_cache.open_page(self.store,"test",other,"p1",self.asset)
        self.assertNotEqual(one["path"].split("/")[-1],two["path"].split("/")[-1])
        op={"op":"set","key":"__proto__","value":"first","revision":0}
        self.assertEqual(web_cache.apply(self.store,self.scope,op),{"revision":1})
        self.assertTrue(web_cache.apply(self.store,self.scope,dict(op,value="stale"))["conflict"])
        with patch.object(web_cache,"QUOTA",8):
            self.assertTrue(web_cache.apply(self.store,self.scope,dict(op,revision=1,value="too large"))["quota"])
        self.assertEqual(web_cache.open_page(self.store,"test",*self.scope)["items"],{"__proto__":"first"})
        self.assertEqual(web_cache.apply(self.store,self.scope,{"op":"clear","revision":1}),{"revision":2})
        self.assertEqual(web_cache.open_page(self.store,"test",*self.scope)["items"],{})
