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
        self.params=dict(name="本机端点",model="vision",endpoint="http://127.0.0.1:8081/v1",action="save")
        profiles.change(self.store,self.params)

    def row(self):
        return profiles.listing(self.store)[0]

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
