import hashlib
import io
import json
import gzip
from pathlib import Path
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch
from types import SimpleNamespace

SOURCE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SOURCE))
import component_resources as resources
from agent_worker import process_one
from deck import add_element, asset_ids, blank, element, uid, validate
from document_history import action
from portable import offline, offline_pack, read_html
from save_as import save_working_file
import session_link
from store import Store
from studio import agent_call, import_path, save_presentation_ink


def component(*dependencies):
    return element('component',name='模型',html='<output>ok</output>',parameters={},
                   playbackMode='interactive',actions=[],dependencies=list(dependencies))


def edits(obj, objid="demo"):
    return [{"path":["slides","p1","elements",objid],"value":obj},
            {"path":["slides","p1","order"],"value":[objid]}]


class OfflineResources(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.tmp=Path(temp.name)
        self.store=Store(self.tmp/"studio.sqlite")
        self.key=self.store.create(blank("测试稿"))

    def submit(self, changes=None, op="edit"):
        current=self.store.state(self.key)
        return self.store.transact(self.key,dict(op=op, actor="test", request=uid(), base=current["revision"],
                                                edits=changes or []),authored=True)

    def count(self):
        with self.store.db() as db:
            return db.execute("SELECT COUNT(*) FROM assets").fetchone()[0]

    def test_saved_works_use_saved_revision_not_draft_or_history(self):
        from document_history import saved
        self.submit(edits(component("three")))
        self.assertEqual(self.store.saved_works(), [])
        with self.store.db() as db:
            saved(db, self.key, 1)
        record, = self.store.saved_works()
        self.assertNotIn("html", json.dumps(record))
        self.assertEqual(record["kind"], "3D 模型")
        self.submit([dict(path=["slides","p1","elements","demo","name"], value="草稿")])
        self.assertEqual([record], self.store.saved_works())
        self.assertEqual(self.store.saved_work(self.key, 1, "p1", "demo")["component"]["name"], "模型")
        with self.store.db() as db:
            saved(db, self.key, 2)
        with self.assertRaises(ValueError):
            self.store.saved_work(self.key, 1, "p1", "demo")
        self.assertEqual(self.store.saved_works()[0]["name"], "草稿")
        self.store.delete(self.key, 2)
        self.assertFalse(self.store.saved_works())
        with self.assertRaises(ValueError):
            self.store.saved_work(self.key, 2, "p1", "demo")

    def test_saved_works_reuse_large_parts_and_distinguish_parameters(self):
        from document_history import saved
        from revision_content import THRESHOLD
        item = component("orbit-controls")
        item["html"] += "x"*THRESHOLD
        group = dict(a=item, b=dict(item, x=30), c=dict(item, parameters={"g":9.8}))
        self.submit([dict(path=["slides","p1","elements"],value=group),
                     dict(path=["slides","p1","order"],value=list(group))])
        with self.store.db() as db:
            saved(db, self.key, 1)
            before = db.execute("SELECT COUNT(*) FROM component_parts").fetchone()[0]
        self.assertGreater(before, 0)
        with patch("revision_content._read_part", side_effect=AssertionError("full preview loaded by listing")):
            items = self.store.saved_works()
        self.assertEqual([a["object"] for a in items], ["a","c"])
        with self.assertRaises(ValueError):
            self.store.saved_work(self.key, 1, "p1", "missing")
        self.assertEqual(self.store.saved_work(self.key, 1, "p1", "c")["component"]["html"], item["html"])
        with self.store.db() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM component_parts").fetchone()[0], before)
            self.assertEqual(db.execute("SELECT COUNT(*) FROM versions").fetchone()[0], 2)
            db.execute("INSERT INTO guide_deliveries VALUES (?,?,0)", ("guide",self.key))
        self.assertFalse(self.store.saved_works())
        with self.assertRaises(ValueError):
            self.store.saved_work(self.key, 1, "p1", "a")

    def test_tools_and_registry(self):
        catalog=agent_call(self.store,"catalog",{"section":"resources"})
        self.assertEqual(len(catalog),len(resources.FILES))
        self.assertLess(len(json.dumps(catalog)),5000)
        for row in catalog:
            [full]=agent_call(self.store,"catalog",{"section":"resources","name":row["id"]})
            self.assertTrue(full["example"])
            self.assertEqual(row["requires"],[r["id"] for r in resources.resolve([row["id"]])[:-1]])
            data=resources.resource_bytes({"asset":full["asset"],"id":row["id"]})
            raw=gzip.decompress(data)
            self.assertIn(b'license',raw[:1800].lower())
            self.assertLessEqual(len(raw),4194304)
            self.assertEqual(hashlib.sha256(data).hexdigest(),full["asset"])
        self.assertEqual(self.count(),0)
        self.assertIn("dependencies",agent_call(self.store,'catalog',{'section':'authoring'})['instructions'])

    def test_resolve_deduplicates_and_rejects_invalid(self):
        refs=resources.resolve(["orbit-controls","three","gltf-loader","orbit-controls@0.160.0"])
        self.assertEqual([q["id"] for q in refs],["three@0.160.0","orbit-controls@0.160.0","gltf-loader@0.160.0"])
        for malformed in ("three",None,{},["three@9"],["../three"],["https://invalid/script.js"],[3],
                          [{"id":"three@0.160.0","asset":"0"*64}],["d3"]*33):
            with self.subTest(malformed=malformed),self.assertRaises(ValueError):
                resources.resolve(malformed)

    def test_undefined_or_cyclic_transitive_dependency(self):
        with patch.dict(resources.FILES,{"three":{**resources.FILES['three'],"needs":["orbit-controls"]}}):
            with self.assertRaisesRegex(ValueError,"循环"):
                resources.resolve(["three"])
        with patch.dict(resources.FILES,{"three@0.1":{**resources.FILES["three"],"version":"0.1","asset":"b"*64}}):
            self.assertEqual(resources.resolve(["three@0.1"])[0]["asset"],"b"*64)
            with self.assertRaisesRegex(ValueError,"混用"):
                resources.resolve(["three","three@0.1"])

    def test_raw_html_and_svg_do_not_pull_in_runtime(self):
        c=component()
        c.update(html='<svg><circle r="12"/></svg>')
        self.submit(edits(c))
        state=self.store.state(self.key)["deck"]
        self.assertEqual(state["format"],"classpage/1")
        self.assertNotIn('dependencies',state['slides']['p1']['elements']['demo'])
        self.assertNotIn("const StudioLibraries =",offline(self.store,self.key))
        self.assertEqual(self.count(),0)

    def test_shared_bytes_history_deletion_and_reimport_without_files(self):
        self.submit(edits(component("orbit-controls")))
        pack=self.store.portable(self.key)
        self.assertEqual(len(pack['assets']),2)
        # MCP launches fresh workers. The same deck must export byte-identically.
        self.assertEqual(list(pack["assets"]),sorted(pack["assets"]))
        self.assertEqual(pack['deck']['format'],'classpage/2')
        self.assertEqual(set(pack["assets"]),asset_ids(pack["deck"]))
        with patch.object(resources,"BUNDLED",self.tmp/"missing"):
            duplicate=self.store.duplicate(self.key,uid())["id"]
            self.assertEqual(self.store.portable(duplicate)["assets"],pack["assets"])
            self.submit([dict(path=["slides","p2"],value=pack["deck"]["slides"]["p1"]),
                         dict(path=["order"],value=["p1","p2"])])
            self.assertEqual(self.count(),2)
            self.assertEqual(len(self.store.portable(self.key)["assets"]),2)
            doc=offline(self.store,self.key)
            self.assertEqual(doc.count(next(iter(pack["assets"].values()))),1)
            new=Store(self.tmp/"another.sqlite")
            k=read_html(new,doc,"another.htmlppt")
            self.assertEqual(self.store.portable(self.key),new.portable(k))
            self.submit([dict(path=["slides","p1","elements","demo","dependencies"],value=[]),
                         dict(path=["slides","p2"],remove=True),dict(path=["order"],value=["p1"])])
            self.assertEqual(self.store.portable(self.key)["deck"]["format"],"classpage/1")
            self.assertFalse(self.store.portable(self.key)["assets"])
            self.submit(op="undo")
            self.assertEqual(self.store.portable(self.key),new.portable(k))
            self.submit(op="redo")
            self.assertFalse(self.store.portable(self.key)['assets'])
            self.assertEqual(self.count(),2)

    def test_blind_missing_corrupt_and_wrong_type_import_not_satisfied_by_cache(self):
        self.submit(edits(component("three")))
        doc=offline(self.store,self.key)
        pack=self.store.portable(self.key)
        digest,value=next(iter(pack["assets"].items()))
        for replacement in ["",value[:-4]+"AAAA",value.replace("application/octet-stream","image/png")]:
            with self.subTest(prefix=replacement[:32]),self.assertRaises(ValueError):
                read_html(self.store,doc.replace(value,replacement),"tampered.html")
        self.assertEqual(len(self.store.library()),1)
        pack['assets'].clear()
        with self.assertRaises(ValueError):
            offline_pack(pack)
        self.assertIn(digest,doc)
        with self.store.db() as conn:
            conn.execute("UPDATE assets SET content=? WHERE id=?",(b"bad",digest))
        with self.assertRaisesRegex(ValueError,"损坏"):
            offline(self.store,self.key)

    def test_reference_format_errors(self):
        self.submit(edits(component("orbit-controls")))
        d=self.store.state(self.key)["deck"]
        d['format']="classpage/1"
        with self.assertRaises(ValueError):validate(d)
        d['format']="classpage/2"
        obj=d['slides']['p1']['elements']['demo']
        obj['dependencies'].reverse()
        with self.assertRaises(ValueError):validate(d)
        obj['dependencies']=[obj['dependencies'][0]]
        with self.assertRaises(ValueError):validate(d)
        obj['dependencies']=resources.resolve(['three'])
        obj['type']='rect'
        with self.assertRaises(ValueError):validate(d)

    def test_bad_resource_transaction_rolls_back_and_invalid_cache_is_not_loaded(self):
        # Second dependency fails after the core was inserted.
        original=resources.resource_bytes
        def limited(ref):
            if ref["id"].startswith("orbit-controls"):raise ValueError("缺少插件")
            return original(ref)
        with patch.object(resources,"resource_bytes",limited),self.assertRaisesRegex(ValueError,"缺少插件"):
            self.submit(edits(component("orbit-controls")))
        self.assertEqual(self.count(),0)
        self.assertEqual(self.store.state(self.key)["revision"],0)
        target=self.tmp/"Resources"/"Keye"/resources.FILES["three"]["file"]
        target.parent.mkdir(parents=True)
        target.write_bytes(b"not an allowed script")
        with patch.object(resources,"_workspace",None):
            resources.use_workspace(self.tmp)
            self.submit(edits(component("three")))
        self.assertEqual(target.read_bytes(),b"not an allowed script")
        self.assertEqual(set(self.store.portable(self.key)["assets"]),{resources.FILES["three"]["asset"]})

    def test_workspace_alias_writes_to_the_same_physical_cache(self):
        # The Windows runner can supply an 8.3 alias in TEMP. Exercise the
        # same normalization on every platform without assuming 8.3 support.
        child = self.tmp / "workspace"
        child.mkdir()
        with patch.object(resources, "_workspace", None):
            resources.use_workspace(child / "..")
            self.assertEqual(resources._workspace, self.tmp.resolve(strict=True))
            ref, = resources.resolve(["three"])
            data = resources.resource_bytes(ref)
            target = self.tmp / "Resources" / "Keye" / resources.FILES["three"]["file"]
            self.assertEqual(target.read_bytes(), data)
            self.assertEqual(hashlib.sha256(data).hexdigest(), ref["asset"])

    def test_concurrent_plugin_uses_content_addressed_store(self):
        def author(n):
            draft=blank(str(n))
            add_element(draft["slides"]["p1"],component("d3","matter-js"))
            return self.store.create(draft)
        with patch.object(resources,"_workspace",None),ThreadPoolExecutor(4) as threads:
            resources.use_workspace(self.tmp)
            keys=list(threads.map(author,range(5)))
        self.assertEqual(len(keys),5)
        self.assertEqual(self.count(),2)
        for key in keys:
            assets = self.store.portable(key)["assets"]
            self.assertEqual(list(assets), sorted(assets))
        for name in ("d3","matter-js"):
            row=resources.FILES[name]
            f=self.tmp/"Resources"/"Keye"/row["file"]
            self.assertEqual(hashlib.sha256(f.read_bytes()).hexdigest(),row["asset"])
        self.assertEqual(len(list((self.tmp/"Resources"/"Keye").iterdir())),2)

    def test_editor_save_roundtrip_and_relink(self):
        self.submit(edits(component("d3")))
        path=self.tmp/"画面.htmlppt"
        path.write_text(offline(self.store,self.key),encoding="utf8")
        key=import_path(self.store,path,reopen=True)
        self.assertEqual(self.store.portable(key),self.store.portable(self.key))
        self.assertEqual(import_path(self.store,path,reopen=True),key)

        row, = self.store.saved_works()
        self.assertEqual((row["deck"], row["revision"]), (key, 0))
        self.assertEqual(self.store.saved_work(key, 0, "p1", "demo")["component"]["name"], "模型")

    def test_preview_assets_are_read_only_and_cover_the_entire_catalog(self):
        self.assertEqual(set(resources.PREVIEWS), set(resources.SPECS))
        self.assertTrue(set(resources.FILES).issuperset(resources.PREVIEWS))
        initial = self.store.state(self.key)
        posters = set()
        for key, (title, hint) in resources.PREVIEWS.items():
            self.assertNotRegex(title + hint, r"(?i)js|three|orbit|gltf|echarts|matter|d3|编译")
            posters.add(hashlib.sha256(resources.cover(key)).hexdigest())
            pack = resources.preview_pack(key)
            self.assertEqual(pack["component"]["name"], title)
            self.assertEqual(pack["component"]["parameters"], {})
            self.assertEqual(pack["component"]["dependencies"], resources.resolve([key]))
            self.assertEqual(set(pack["assets"]), {r["asset"] for r in resources.resolve([key])})
            self.assertNotIn("__PLANE__", pack["component"]["html"])
        self.assertEqual(len(posters), len(resources.PREVIEWS))
        for fn in (resources.cover, resources.preview_pack):
            with self.assertRaises(ValueError):
                fn("../other")
        self.assertEqual(self.store.state(self.key), initial)
        self.assertEqual(self.count(), 0)

    def test_current_page_link_receives_catalog_and_only_selected_resource_ids(self):
        room = uid()
        token = session_link.issue(self.store, self.key, room)
        link = session_link.pair(self.store, token["code"], "Codex")
        credential = link["credential"]
        def send(rev, selection, region=None):
            ctx = dict(slide="p1", step=0, scope="page", selection=selection, region=region)
            mid = session_link.send(self.store, self.key, room, link["link"], uid(), "转动模型", rev, ctx)["id"]
            message = session_link.receive(self.store, credential, 0)
            self.assertEqual(message["feedbackId"], mid)
            self.assertIn("dependencies", message["componentGuidance"])
            self.assertIn("不要要求用户配置", message["componentGuidance"])
            self.assertNotIn("base64,", json.dumps(message))
            session_link.ack(self.store, credential, mid)
            return mid, message["objects"]
        first, _ = send(0, [])
        session_link.reply(self.store, credential, first, "已添加", edits=edits(component("orbit-controls")))
        second, selected = send(1, ["demo"])
        self.assertEqual(selected[0]["dependencies"], [r["id"] for r in resources.resolve(["orbit-controls"])])
        session_link.reply(self.store, credential, second, "已确认")
        third, objects = send(1, [], [0, 0, 15, 20])
        self.assertEqual(objects, [])
        session_link.reply(self.store, credential, third, "已收到区域")

    def test_saved_history_copy_and_board_keep_only_active_resources(self):
        self.store.state(self.key, opened=True)
        def history(op, **kw):
            state = action(self.store, self.key, "list")
            return action(self.store, self.key, op, base=state["revision"],
                          savedRevision=state["savedRevision"], actor="test", **kw)
        self.submit(edits(component("gltf-loader")))
        original = self.store.portable(self.key)
        save_working_file(self.store, self.key, 1)
        history("leave")
        self.submit([dict(path=["slides","p1","elements","demo","dependencies"], value=["d3"])])
        save_working_file(self.store, self.key, 2)
        history("leave")
        self.assertEqual(set(self.store.portable(self.key)["assets"]), {resources.FILES["d3"]["asset"]})
        with patch.object(resources, "BUNDLED", self.tmp/"unavailable"):
            history("restore", target=1)
            self.assertEqual(self.store.portable(self.key), original)
            path = self.tmp/"副本.htmlppt"
            rev = self.store.state(self.key)["revision"]
            copy = save_working_file(self.store, self.key, rev, path)["id"]
            stroke = element("ink", name="笔迹", text="", x=10, y=15, w=80, h=52, size=4,
                             ink=dict(view=[10,15,80,52], points=[dict(x=12,y=17),dict(x=88,y=65)], masks=[]))
            boards = [dict(order=["line"], elements={"line":stroke})]
            save_presentation_ink(SimpleNamespace(store=self.store, presentation_file=None), copy,
                                  dict(request=uid(), base=0, edits=[dict(path=["boards"], value=boards)]))
            fresh = Store(self.tmp/"new.sqlite")
            restored = fresh.portable(import_path(fresh, path, reopen=True))
            self.assertEqual(restored["assets"], original["assets"])
            self.assertEqual(restored["deck"]["boards"], boards)
            self.assertEqual(restored["deck"]["slides"], original["deck"]["slides"])
            self.assertEqual(list(self.tmp.glob("*.htmlppt")), [path])

    def test_api_advertises_and_applies_resource_names(self):
        req=dict(op="comment", request=uid(), base=0,message="交互式销售图表",
                  context=dict(slide='p1',selection=[],region=None,step=0,scope='page'))
        self.store.transact(self.key,req)
        pending=self.store.state(self.key)["feedback"][-1]
        def response(request,timeout):
            system=json.loads(request.data)["messages"][0]["content"]
            self.assertIn("echarts@",system)
            self.assertIn("dependencies",system)
            result=json.dumps({"reply":"图表已更新","edits":edits(component("echarts"))})
            return io.BytesIO(json.dumps({"choices":[{"message":{"content":result}}]}).encode())
        with patch("agent_worker.urlopen",side_effect=response):
            process_one(self.store,self.key,pending,"http://localhost","fixture","")
        self.assertEqual(self.count(),1)
        self.assertIn(resources.FILES["echarts"]["asset"],self.store.portable(self.key)["assets"])
