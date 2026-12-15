import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import model_profiles as profiles
from deck import Conflict
from store import Store


class ProfilesTest(unittest.TestCase):
    def setUp(self):
        work=tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.store=Store(Path(work.name)/"studio.sqlite")
        # Model metadata is optional. These profile tests run without an HTTP service.
        self.enterContext(patch.object(profiles,"model_catalog",return_value={}))
        self.params=dict(name="本机端点",model="vision",endpoint="http://127.0.0.1:8081/v1",action="save")
        profiles.change(self.store,self.params)

    def row(self):
        return profiles.listing(self.store)[0]

    def test_obsolete_readonly_flag_does_not_require_retesting(self):
        row = self.row()
        profiles.change(self.store, dict(self.params, id=row["id"], revision=row["revision"],
                                         engine="native", vision=False, bemarkdown=True, readOnly=True))
        saved = self.row()
        with self.store.db() as db:
            options = json.loads(db.execute("SELECT options FROM model_profiles WHERE id=?", (row["id"],)).fetchone()[0])
            self.assertNotIn("readOnly", options)
            options["readOnly"] = True
            db.execute("UPDATE model_profiles SET options=?,verified=1 WHERE id=?", (json.dumps(options), row["id"]))
        current = self.row()
        self.assertTrue(current["verified"])
        self.assertEqual(current["revision"], saved["revision"])
        for config in (current, profiles.verified_config(self.store, current)):
            self.assertNotIn("readOnly", config)
            self.assertNotIn("bemarkdown",config)
            self.assertNotIn("vision",config)

    def test_old_text_only_profile_needs_real_vision_retest(self):
        row = self.row()
        with self.store.db() as db:
            options = json.loads(db.execute("SELECT options FROM model_profiles").fetchone()[0])
            options.update(engine="native",vision=False,bemarkdown=True)
            db.execute("UPDATE model_profiles SET options=?,verified=1",(json.dumps(options),))
        self.assertFalse(self.row()["verified"])
        self.assertFalse(profiles.is_verified(self.store,row))
        with self.assertRaisesRegex(ValueError,"识图"):
            profiles.verified_config(self.store,row)
        with patch("native_agent.runtime"),patch("native_gateway.verify_model") as tools,patch.object(profiles,"vision_test") as vision:
            vision.side_effect=ValueError("识图失败")
            with self.assertRaisesRegex(ValueError,"识图失败"):
                profiles.change(self.store,dict(row,action="test"))
            self.assertFalse(self.row()["verified"])
            vision.side_effect=None
            profiles.change(self.store,dict(self.row(),action="test"))
            self.assertEqual((tools.call_count,vision.call_count),(2,2))
        self.assertTrue(self.row()["verified"])
        self.assertTrue(profiles.is_verified(self.store,self.row()))
        with self.store.db() as db:
            options = json.loads(db.execute("SELECT options FROM model_profiles").fetchone()[0])
        self.assertFalse({"vision","bemarkdown","readOnly"}.intersection(options))

    def test_save_test_only_commits_after_success(self):
        original=self.row()
        identity=dict(id=original['id'],revision=original['revision'])
        with patch.object(profiles,"vision_test"):
            profiles.change(self.store,dict(action="test",**identity))
        original=self.row()
        candidate=dict(self.params,id=original['id'],revision=original['revision'],action="save_test",
                       model="replacement",engine="native",retries=5,recover=False)
        with patch("native_agent.runtime"),patch("native_gateway.verify_model"),patch.object(profiles,"vision_test",side_effect=ValueError("test")):
            with self.assertRaisesRegex(ValueError,"test"):profiles.change(self.store,candidate)
        self.assertEqual(original,self.row())
        with patch("native_agent.runtime"),patch("native_gateway.verify_model"),patch.object(profiles,"vision_test"):
            result=profiles.change(self.store,candidate)
        self.assertTrue(result["verified"])
        self.assertTrue(self.row()["verified"])
        self.assertEqual(self.row()["retries"],5)
        self.assertFalse(self.row()["recover"])
        self.assertEqual(self.row()["model"],"replacement")

    def test_save_test_does_not_replace_concurrent_edit(self):
        original=self.row()
        candidate=dict(self.params,id=original['id'],revision=original['revision'],action="save_test")
        def concurrent(config):
            profiles.change(self.store,dict(candidate,action="save",model="other"))
        with patch.object(profiles,"vision_test",side_effect=concurrent):
            with self.assertRaises(Conflict):profiles.change(self.store,candidate)
        self.assertEqual(self.row()['model'],"other")

    def test_attempt_budget_and_output_validation(self):
        for opts in [dict(retries=-1),dict(retries=6),dict(retries=True),dict(recover="true"),dict(output=393217,engine="native",endpoint="https://api.deepseek.com",model="deepseek-flash")]:
            with self.assertRaises(ValueError):profiles.change(self.store,dict(self.params,**opts))
        self.assertEqual(profiles.retry_count({"retry":False}),0)
        self.assertEqual(profiles.retry_count({"retry":True}),1)
        self.assertEqual(profiles.retry_count({"retries":5}),5)

    def test_only_temporary_statuses_retried(self):
        from urllib.error import HTTPError
        for code,total in [(429,6),(500,6),(401,1),(400,1),(413,1)]:
            with patch.object(profiles,"build_opener") as loader,patch.object(profiles.time,"sleep") as sleep:
                loader.return_value.open.side_effect=HTTPError("https://example.org/v1",code,"hidden",{},None)
                with self.assertRaisesRegex(profiles.ServiceError,str(code)):
                    profiles.request(dict(endpoint="https://example.org",key="",retries=5),"/models")
                self.assertEqual((loader.return_value.open.call_count,sleep.call_count),(total,total-1))

    def test_direct_length_has_actionable_error(self):
        with patch.object(profiles,"request",return_value={"choices":[{"finish_reason":"length","message":{"content":"invalid"}}]}):
            with self.assertRaisesRegex(profiles.ServiceError,"截断"):
                profiles.chat(self.params,[],10)

    def test_retest_failure_and_changes_revoke_old_certificate(self):
        before=self.row()
        with self.assertRaises(ValueError):
            profiles.verified_config(self.store,before)
        with patch.object(profiles,"vision_test"):
            profiles.change(self.store,dict(before,action="test"))
        verified=self.row()
        self.assertEqual(profiles.verified_config(self.store,verified)["model"],"vision")
        with patch.object(profiles,"vision_test",side_effect=ValueError("wrong")):
            with self.assertRaises(ValueError):
                profiles.change(self.store,dict(verified,action="test"))
        self.assertFalse(profiles.is_verified(self.store,verified))
        with self.assertRaises(Conflict):
            profiles.change(self.store,dict(verified,**self.params))
        after=self.row()
        profiles.change(self.store,{**self.params,"id":after["id"],"revision":after["revision"],"model":"different"})
        self.assertFalse(self.row()["verified"])

    def test_stale_test_cannot_approve_replaced_model(self):
        peer=Store(self.store.path)
        def replace_while_testing(config):
            row=profiles.listing(peer)[0]
            profiles.change(peer,{**self.params,"id":row["id"],"revision":row["revision"],"model":"other"})
        with patch.object(profiles,"vision_test",side_effect=replace_while_testing):
            with self.assertRaises(Conflict):
                profiles.change(self.store,dict(self.row(),action="test"))
        self.assertEqual(self.row()["model"],"other")
        self.assertFalse(self.row()["verified"])

    @unittest.skipUnless(sys.platform=="win32","Windows DPAPI")
    def test_stored_secret_is_not_exposed_or_reused_at_another_origin(self):
        row=self.row()
        profiles.change(self.store,{**row,**self.params,"key":"fixture-api-secret"})
        row=self.row()
        self.assertTrue(row["hasKey"])
        self.assertNotIn("fixture-api-secret",json.dumps(row))
        with self.store.db() as db:
            cipher=db.execute("SELECT secret FROM model_profiles").fetchone()[0]
        self.assertNotIn(b"fixture-api-secret",cipher)
        self.assertEqual(profiles.protect(cipher,decode=True),b"fixture-api-secret")
        with self.assertRaises(ValueError):
            profiles.change(self.store,{**row,**self.params,"endpoint":"https://example.org/v1"})
        profiles.change(self.store,{**row,**self.params,"key":""})
        self.assertFalse(self.row()["hasKey"])
