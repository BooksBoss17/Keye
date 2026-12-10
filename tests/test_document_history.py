import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from deck import Conflict, blank, uid
from document_history import action, cache_files, library_settings
from save_as import save_working_file
from store import Store
from web_cache import apply as cache_write


class HistoryTest(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.store=Store(Path(tmp.name)/"library.sqlite")
        self.key=self.store.create(blank("历史验收"))
        self.store.state(self.key,opened=True)
        self.clock=10000
        patcher=patch("document_history.now_ms",side_effect=lambda:self.clock)
        patcher.start();self.addCleanup(patcher.stop)

    def edit(self,text,actor="老师"):
        rev=self.store.state(self.key)["revision"]
        return self.store.transact(self.key,dict(op="edit",actor=actor,base=rev,request=uid(),
          edits=[dict(path=["slides","p1","notes"],value=text)]))["revision"]

    def close(self,op="leave",**args):
        status=action(self.store,self.key,"list")
        return action(self.store,self.key,op,base=status["revision"],savedRevision=status["savedRevision"],actor="老师",**args)

    def save_close(self,text):
        rev=self.edit(text)
        save_working_file(self.store,self.key,rev)
        self.close()
        return rev

    def test_segments_and_no_duplicate(self):
        for i in range(6): self.save_close(str(i))
        self.assertEqual([v["revision"] for v in self.close()["versions"]],[6,5,4,3])
        self.clock+=6*3600000-1
        self.assertFalse(self.close()["versions"][0]["major"])
        self.clock+=1
        self.assertTrue(self.close()["versions"][0]["major"])
        for i in range(6,13): self.save_close(str(i))
        rows=self.close()["versions"]
        self.assertEqual([v["revision"] for v in rows],[13,12,11,10,6])
        self.assertEqual([v["revision"] for v in rows if v["major"]],[6])
        self.assertEqual(rows,self.close()["versions"])
        rows=action(self.store,self.key,"settings",count=1,hours=.5)["versions"]
        self.assertEqual([v["revision"] for v in rows],[13,6])

    def test_save_without_exit_then_idle(self):
        rev=self.edit("初稿");save_working_file(self.store,self.key,rev)
        self.clock+=7*3600000
        self.save_close("新稿")
        self.assertTrue(self.close()["versions"][-1]["major"])

    def test_library_policy_across_windows_and_new_documents(self):
        self.save_close("永久版本")
        self.clock+=6*3600000
        self.close()
        for n in range(4):
            self.save_close(str(n))
        peer=Store(self.store.path)
        other=peer.create(blank("另一个文件"))
        defaults=library_settings(peer)
        self.assertEqual(defaults,{"count":4,"hours":6})
        settings={"count":2,"hours":12}
        library_settings(peer,dict(settings,expected=defaults))
        for changes in ({"count":0,"hours":12},{"count":2,"hours":float("nan")},{"count":2,"hours":True}):
            with self.assertRaises(ValueError):
                library_settings(self.store,changes)
        with self.assertRaises(Conflict):
            library_settings(self.store,{"count":1,"hours":1,"expected":defaults})
        self.assertEqual(library_settings(self.store),settings)
        self.assertEqual([v["revision"] for v in self.close()["versions"]],[5,4,1])
        self.assertTrue(self.close()["versions"][-1]["major"])
        for key in (other,peer.create(blank("新建文件"))):
            state=action(peer,key,"list")
            self.assertEqual((state["count"],state["hours"],state["versions"]),(2,12,[]))

    def test_legacy_customized_rules_migrate_once_without_pruning_on_upgrade(self):
        newer=self.store.create(blank("自定义过"))
        recent=self.store.create(blank("仍用默认值"))
        for key in (self.key,newer,recent):
            self.store.state(key,opened=True)
            action(self.store,key,"list")
        for i in range(4):
            self.save_close(str(i))
        with self.store.db() as db:
            db.execute("UPDATE document_saves SET keep_count=3 WHERE deck=?",(self.key,))
            db.execute("UPDATE document_saves SET keep_count=1,idle_hours=24 WHERE deck=?",(newer,))
            db.execute("DROP TABLE library_retention")
        peer=Store(self.store.path)
        self.assertEqual(library_settings(peer),{"count":1,"hours":24})
        with peer.db() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM document_checkpoints WHERE deck=?",(self.key,)).fetchone()[0],4)
        self.assertEqual([r["revision"] for r in self.close()["versions"]],[4])
        library_settings(peer,{"count":4,"hours":6})
        self.assertEqual(library_settings(Store(self.store.path)),{"count":4,"hours":6})

    def test_same_content_save_resets_idle_clock_without_new_version(self):
        rev=self.save_close("保持")
        self.clock+=5*3600000
        save_working_file(self.store,self.key,rev)
        self.clock+=3600000
        rows=self.close()["versions"]
        self.assertEqual(len(rows),1)
        self.assertFalse(rows[0]["major"])
        self.clock+=5*3600000
        self.assertTrue(self.close()["versions"][0]["major"])

    def test_discard_restore_other_writer(self):
        self.save_close("一"); self.save_close("二")
        self.edit("未保存");self.close("discard")
        self.assertEqual(self.store.state(self.key)["deck"]["slides"]["p1"]["notes"],"二")
        self.close("restore",target=1)
        self.assertTrue(self.store.state(self.key)["unsaved"])
        rev=self.store.state(self.key)["revision"];save_working_file(self.store,self.key,rev)
        self.assertEqual(self.store.state(self.key)["deck"]["slides"]["p1"]["notes"],"一")
        self.edit("协作者","其他窗口")
        import session_link
        session_link.editor_room(self.store,self.key,client=uid())
        session_link.editor_room(self.store,self.key,client=uid())
        with self.assertRaises(Conflict):self.close("discard")
        with self.assertRaises(Conflict):action(self.store,self.key,"discard",base=rev,savedRevision=rev,actor="老师")

    def test_cache_is_scoped_and_invalidates_open_frames(self):
        other=self.store.create(blank("另一个文件"))
        for key in [self.key,other]:
            cache_write(self.store,(key,"p1","a"*64),dict(op="set",revision=0,key="实验",value="记录"))
        rows={r["id"]:r for r in cache_files(self.store,self.key)}
        self.assertEqual(rows[self.key]["bytes"],0);self.assertGreater(rows[other]["bytes"],0)
        self.assertTrue(cache_write(self.store,(self.key,"p1","a"*64),dict(op="set",revision=1,key="k",value="v"))["conflict"])
