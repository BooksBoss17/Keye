import importlib.util
import os
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

source=Path(__file__).resolve().parents[1]/"desktop/setup/agents.py"
spec=importlib.util.spec_from_file_location("guide_host_setup",source)
setup=importlib.util.module_from_spec(spec)
spec.loader.exec_module(setup)


class ProfileWriteTests(unittest.TestCase):
    @staticmethod
    def busy(code):
        exc = PermissionError("profile in use")
        exc.winerror = code
        return exc

    def test_short_lock_recovers_and_rechecks_original(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "mcp.json"
            path.write_bytes(b"before")
            attempts = []

            def retry(src, dst):
                attempts.append(dst)
                if len(attempts) == 1:
                    raise self.busy(5)
                # Keep the simulated schedule deterministic. An actual NTFS
                # rename can add a second, unrelated sharing violation.
                self.assertEqual(src.parent, path.parent)
                self.assertEqual(src.read_bytes(), b"new")
                dst.write_bytes(src.read_bytes())

            with patch.object(setup, "os", wraps=os) as host, patch.object(setup, "time") as timer:
                host.replace.side_effect = retry
                setup.atomic(path, b"new", b"before")
                timer.sleep.assert_called_once()
            self.assertEqual(path.read_bytes(), b"new")
            self.assertEqual(attempts, [path, path])
            with patch.object(setup, "os", wraps=os) as host, patch.object(setup, "time") as timer:
                host.replace.side_effect = self.busy(32)
                timer.sleep.side_effect = lambda delay: path.write_bytes(b"external")
                with self.assertRaisesRegex(ValueError, "同时被修改"):
                    setup.atomic(path, b"ours", b"new")
                host.replace.assert_called_once()
            self.assertEqual(path.read_bytes(), b"external")
            self.assertEqual(list(path.parent.iterdir()), [path])

    def test_real_atomic_profile_replacement(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "mcp.json"
            path.write_bytes(b"before")
            setup.atomic(path, b"new", b"before")
            self.assertEqual(path.read_bytes(), b"new")
            self.assertEqual(list(path.parent.iterdir()), [path])

    def test_retry_bounded_and_unrelated_errors_surface(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "mcp.json"
            path.write_bytes(b"before")
            for error, count in ((self.busy(33), 5), (OSError("disk full"), 1)):
                with patch.object(setup, "os", wraps=os) as host, patch.object(setup, "time") as timer:
                    host.replace.side_effect = error
                    with self.assertRaises(OSError):
                        setup.atomic(path, b"ours", b"before")
                    self.assertEqual(host.replace.call_count, count)
                    self.assertEqual(timer.sleep.call_count, count - 1)
                self.assertEqual(path.read_bytes(), b"before")
                self.assertEqual(list(path.parent.iterdir()), [path])


class DeliveryCleanupTests(unittest.TestCase):
    def test_disconnect_after_agent_reply_cancels_only_target(self):
        from store import Store
        from deck import uid, blank
        import session_link as sl
        import agent_inbox
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp)
            store=Store(root/"studio.sqlite")
            deck=store.create(blank("连接回归"))
            room=uid()
            other_room=uid()
            other=sl.issue(store,deck,other_room,target="Codex")
            own=sl.issue(store,deck,room,target="WorkBuddy")
            pair=sl.pair(store,own["code"],"WorkBuddy","验证")
            def send(text):
                return agent_inbox.submit(store,dict(deck=deck,room=room,channel="session:"+pair["link"],
                    message=text,context=dict(slide="p1",selection=[]),request=uid(),base=0))["id"]
            first=send("回执")
            token=pair["credential"]
            self.assertEqual(sl.receive(store,token,0)["feedbackId"],first)
            sl.ack(store,token,first)
            sl.reply(store,token,first,"收到")
            second=send("等候")
            with patch.dict(os.environ,CLASSPAGE_STUDIO_HOME=temp), \
                    patch.object(setup,"inspect_host",return_value={"managed":True}), \
                    patch.object(setup,"configure") as configure:
                self.assertEqual(setup.disconnect_host("workbuddy"),1)
                configure.assert_called_once_with("workbuddy",True,delivery=True)
            self.assertIsNone(sl.status(store,deck,room)["link"])
            self.assertEqual(sl.status(store,deck,other_room)["link"]["id"],other["link"])
            with store.db() as db:
                self.assertEqual(db.execute("SELECT reply FROM session_messages WHERE id=?",(first,)).fetchone()[0],"收到")
                self.assertEqual(db.execute("SELECT state FROM session_messages WHERE id=?",(second,)).fetchone()[0],"cancelled")

    def test_workbuddy_registration_precedes_guide(self):
        with tempfile.TemporaryDirectory() as temp:
            home=Path(temp)
            fake={"command":str(home/"python.exe"), "args":[str(home/"service.py")]}
            config=home/".workbuddy/mcp.json"
            config.parent.mkdir()
            existing={"miora":{"command":"other"}}
            config.write_text(json.dumps({"mcpServers":existing}),encoding="utf8")
            Path(fake["command"]).touch();Path(fake["args"][-1]).touch()
            with patch.object(Path,"home",return_value=home),patch.object(setup,"SPEC",fake),patch.dict(os.environ,LOCALAPPDATA=temp):
                with self.assertRaises(ValueError):setup.registered_workbuddy()
                setup.configure("workbuddy",False)
                self.assertEqual(setup.registered_workbuddy(),"classpage")
                first=config.read_bytes()
                self.assertEqual(json.loads(first)["mcpServers"],{**existing,"classpage":fake})
                setup.configure("workbuddy",False)
                self.assertEqual(first,config.read_bytes())
                Path(fake["args"][-1]).unlink()
                with self.assertRaises(ValueError):setup.registered_workbuddy()

    def test_host_reformatted_insert_is_removed_without_changing_neighbors(self):
        with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ,DSH_HOME=temp):
            root=Path(temp)
            module=root/"app/dsh_wake.cjs"
            item={"id":"keye-session-delivery","name":str(module),"config":{"database":"library","route":"a"*32}}
            row=setup.yaml.safe_dump([{"insert":[item]}],sort_keys=False)
            before="# 保留头部\n- id: first\n"
            after="# 下一项的说明\n- id: last\n"
            file=root/"profiles/desktop/cordis.patch.yml"
            file.parent.mkdir(parents=True)
            file.write_bytes((before+row+after).replace("\n","\r\n").encode("utf-8-sig"))
            with patch.object(setup,"APP",root):
                setup.dsh_delivery(root/"studio.sqlite",remove=True)
                setup.dsh_delivery(root/"studio.sqlite",remove=True)
            self.assertEqual(file.read_bytes(),(before+after).replace("\n","\r\n").encode("utf-8-sig"))


class ClaudeCodeRegistrationTests(unittest.TestCase):
    def test_user_config_round_trip_and_ownership(self):
        with tempfile.TemporaryDirectory() as temp, patch.dict(
            os.environ, CLAUDE_CONFIG_DIR=temp, LOCALAPPDATA=temp
        ):
            path = Path(temp) / ".claude.json"
            original = {"projects": {"C:/course": {"mcpServers": {"lab": {}}}},
                        "mcpServers": {"other": {"command": "example"}}}
            path.write_text(json.dumps(original), encoding="utf8")
            setup.configure("claude", False)
            first = path.read_bytes()
            actual = json.loads(first)
            self.assertEqual(actual["mcpServers"].pop("classpage"), {"type": "stdio", **setup.SPEC})
            self.assertEqual(actual, original)
            setup.configure("claude", False)
            self.assertEqual(first, path.read_bytes())
            setup.configure("claude", True)
            self.assertEqual(json.loads(path.read_bytes()), original)
            path.write_bytes(first)
            setup.configure("claude", False)
            setup.configure("claude", True)
            self.assertEqual(first, path.read_bytes())

    def test_foreign_claude_service_is_preserved(self):
        for entry in ({"command": "other"}, {**setup.SPEC, "env": {"X": "custom"}}):
            text = json.dumps({"mcpServers": {"classpage": entry}})
            with self.assertRaises(ValueError):
                setup.claude(text, False)
            self.assertEqual(setup.claude(text, True), text)
        with self.assertRaises(ValueError):
            setup.claude('{"mcpServers": {}, "mcpServers": {}}', False)

    def test_claude_registers_only_its_own_service(self):
        with tempfile.TemporaryDirectory() as temp, patch.dict(
            os.environ, CLAUDE_CONFIG_DIR=temp, LOCALAPPDATA=temp
        ), patch.object(setup.subprocess,"run",side_effect=AssertionError("unexpected external probe")):
            path = Path(temp) / ".claude.json"
            before = b'{"mcpServers":{"education-knowledge-base":{"command":"existing"}}}'
            path.write_bytes(before)
            setup.configure("claude", False)
            servers=json.loads(path.read_bytes())["mcpServers"]
            self.assertEqual(servers["classpage"]["command"],setup.SPEC["command"])
            setup.configure("claude",True)
            self.assertEqual(json.loads(path.read_bytes()),json.loads(before))


class ManagedRegistrationTests(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home=Path(tmp.name)
        self.old=self.home/"old"
        self.new=self.home/"new"
        for root in (self.old,self.new):
            (root/"app").mkdir(parents=True)
            (root/"app/dsh_wake.cjs").touch()
        env=patch.dict(os.environ,LOCALAPPDATA=tmp.name,DSH_HOME=tmp.name,CLAUDE_CONFIG_DIR=tmp.name,
                       CODEX_HOME=tmp.name,
                       CLASSPAGE_STUDIO_HOME=str(self.home/"library"))
        env.start();self.addCleanup(env.stop)
        home=patch.object(Path,"home",return_value=self.home)
        home.start();self.addCleanup(home.stop)

    def registration(self,root,host,remove=False,upgrade=False,track=True,extended=False):
        spec=setup.launch_spec(host,str(root/"runtime/python.exe"))
        with patch.object(setup,"APP",root),patch.object(setup,"SPEC",spec):
            setup.configure(host,remove,upgrade=upgrade,track=track,delivery=not upgrade,extended=extended)
            return setup.inspect_host(host)

    def test_workbuddy_reinstall_requires_only_new_registration_to_load(self):
        _,_,receipt=setup.profile("workbuddy")
        def seen(key):
            with patch.object(setup,"SPEC",setup.launch_spec("workbuddy",str(self.new/"runtime/python.exe"))):
                setup.mark_workbuddy_loaded(key)
        first=self.registration(self.new,"workbuddy")
        self.assertTrue(first["awaitTools"])
        key=json.loads(receipt.read_bytes())["key"]
        self.assertNotIn(key,json.dumps(first))
        self.assertTrue(self.registration(self.new,"workbuddy")["awaitTools"])
        seen(key)
        self.assertFalse(self.registration(self.new,"workbuddy")["awaitTools"])
        self.registration(self.new,"workbuddy",remove=True)
        seen(key)
        self.assertFalse(receipt.exists())
        second=self.registration(self.new,"workbuddy")
        self.assertTrue(second["awaitTools"])
        self.assertNotEqual(first["registrationId"],second["registrationId"])
        seen(key)
        self.assertTrue(self.registration(self.new,"workbuddy")["awaitTools"])
        seen(json.loads(receipt.read_bytes())["key"])
        self.assertFalse(self.registration(self.new,"workbuddy")["awaitTools"])
        self.assertNotIn("awaitTools",self.registration(self.new,"claude"))

    def test_managed_move_and_disconnect(self):
        for host in ("workbuddy","claude","dsh"):
            with self.subTest(host=host):
                cfg,_,receipt=setup.profile(host)
                cfg.parent.mkdir(parents=True,exist_ok=True)
                servers={"another":{"command":"test"}}
                body=("- id: mcp-manager\n  config:\n    servers:\n      another: {command: test}\n"
                      if host=="dsh" else json.dumps({"mcpServers":servers}))
                cfg.write_text(body,"utf8")
                self.registration(self.old,host,track=False)
                self.registration(self.new,host,upgrade=True)
                self.assertNotIn("old",cfg.read_text("utf8"))
                first=cfg.read_bytes(),receipt.read_bytes()
                self.registration(self.new,host)
                self.registration(self.new,host,upgrade=True)
                self.assertEqual((cfg.read_bytes(),receipt.read_bytes()),first)
                entries,plugin=setup.profile_entries(host,cfg.read_text("utf8"))
                self.assertEqual(entries["classpage"]["args"][-3:-1],["--managed",host])
                self.assertEqual(entries["another"],servers["another"])
                if host=="dsh":self.assertEqual(plugin["name"],str(self.new/"app/dsh_wake.cjs"))
                self.registration(self.new,host,True)
                self.registration(self.new,host,upgrade=True)
                self.assertEqual(setup.profile_entries(host,cfg.read_text("utf8")),(servers,None))
                self.assertFalse(receipt.exists())

    def test_windows_guide_receives_the_service_name_after_connect(self):
        import runpy
        import sys
        script=self.new/"setup/agents.py"
        script.parent.mkdir()
        script.write_bytes(source.read_bytes())
        for host in ("claude","dsh"):
            with self.subTest(host=host), patch.object(sys,"argv",[str(script),"connect",host]), patch.object(sys,"path",list(sys.path)), patch("builtins.print") as output:
                registered=runpy.run_path(str(script),run_name="__main__")
                output.assert_any_call("classpage")
                # TEMP may use an 8.3 alias. Use the same resolved installation
                # path for verification that the launched setup script used.
                self.assertEqual(registered["APP"],self.new.resolve())
                self.assertEqual(registered["inspect_host"](host)["state"],"managed")
                receipt=registered["profile"](host)[2]
                self.assertEqual(json.loads(receipt.read_bytes())["command"],str(self.new.resolve()/"runtime/python.exe"))

    def test_edited_profile_is_never_overwritten(self):
        for host in ("workbuddy","claude","dsh"):
            self.registration(self.old,host)
            path,_,receipt=setup.profile(host)
            data=path.read_bytes().replace(b"python.exe",b"custom.exe")
            path.write_bytes(data)
            for remove in (True,False):
                with self.assertRaises(ValueError):
                    self.registration(self.new,host,remove)
                self.assertEqual(path.read_bytes(),data)
                self.assertTrue(receipt.exists())

    def test_foreign_delivery_aborts_entire_registration(self):
        cfg,_,receipt=setup.profile("dsh")
        cfg.parent.mkdir(parents=True,exist_ok=True)
        before=b"- insert: [{id: keye-session-delivery, name: another}]\n"
        cfg.write_bytes(before)
        with self.assertRaises(ValueError):self.registration(self.new,"dsh")
        self.assertEqual(cfg.read_bytes(),before)
        self.assertFalse(receipt.exists())

    def test_codex_legacy_migration_and_repeated_upgrade(self):
        path,_,receipt=setup.profile("codex")
        original=b'\xef\xbb\xbfmodel = "local"\r\n[mcp_servers.lab]\r\ncommand="other"\r\n'
        path.write_bytes(original)
        self.registration(self.old,"codex",track=False)
        self.assertNotIn("--managed",path.read_text("utf-8-sig"))
        self.assertEqual(self.registration(self.new,"codex",upgrade=True)["state"],"managed")
        first=path.read_bytes(),receipt.read_bytes()
        self.registration(self.new,"codex",upgrade=True)
        self.registration(self.new,"codex")
        self.assertEqual((path.read_bytes(),receipt.read_bytes()),first)
        current=setup.tomllib.loads(path.read_text("utf-8-sig"))["mcp_servers"]
        self.assertEqual(current["classpage"]["args"][-3:-1],["--managed","codex"])
        self.assertEqual(current["lab"],{"command":"other"})
        self.registration(self.new,"codex",True)
        self.registration(self.new,"codex",upgrade=True)
        self.assertEqual(path.read_bytes(),original)
        self.assertFalse(receipt.exists())

    def test_codex_timeout_only_on_explicit_connect_and_reversible(self):
        path,_,receipt=setup.profile("codex")
        original=b'\xef\xbb\xbfmodel = "local"\r\n[mcp_servers.lab]\r\ncommand="other"\r\n'
        path.write_bytes(original)
        self.registration(self.new,"codex")
        previous=path.read_bytes(),receipt.read_bytes()
        self.registration(self.new,"codex",upgrade=True)
        self.assertEqual(previous,(path.read_bytes(),receipt.read_bytes()))
        self.assertNotIn(b"tool_timeout_sec",path.read_bytes())
        self.assertEqual(self.registration(self.new,"codex",extended=True)["state"],"managed")
        changed=path.read_bytes(),receipt.read_bytes()
        servers=setup.tomllib.loads(path.read_text("utf-8-sig"))["mcp_servers"]
        self.assertEqual(servers["lab"],{"command":"other"})
        self.assertEqual(servers["classpage"]["tool_timeout_sec"],660)
        self.assertEqual(json.loads(receipt.read_bytes())["key"],json.loads(previous[1])["key"])
        for operation in ({"upgrade":True},{"extended":True}):
            self.registration(self.new,"codex",**operation)
            self.assertEqual(changed,(path.read_bytes(),receipt.read_bytes()))
        self.registration(self.new,"codex",True)
        self.assertEqual(path.read_bytes(),original)
        self.assertFalse(receipt.exists())

    def test_codex_format_variations_preserve_neighbors(self):
        before='[features]\nplugins = false\n'
        after='# keep the following table\n[projects."a.b"]\ntrust_level="trusted"\n'
        text=before+'[mcp_servers."classpage"]\ncommand="ours"\nargs=[\n "first",\n "second",\n]\n'+after
        self.assertEqual(setup.codex(text,True,{"command":"ours","args":["first","second"]}),before+after)

    def test_codex_other_mcp_never_replaces_classpage(self):
        path,_,receipt=setup.profile("codex")
        original=b'[mcp_servers.education-knowledge-base]\ncommand="fixture"\n'
        path.write_bytes(original)
        with patch.object(setup.subprocess,"run",side_effect=AssertionError("unexpected external probe")):
            self.assertEqual(setup.inspect_host("codex")["state"],"absent")
            self.assertEqual(self.registration(self.new,"codex")["state"],"managed")
            self.assertTrue(receipt.exists())
            self.assertEqual(set(setup.tomllib.loads(path.read_text("utf8"))["mcp_servers"]),
                             {"education-knowledge-base","classpage"})
            self.registration(self.new,"codex",True)
            self.assertFalse(receipt.exists())
        self.assertEqual(path.read_bytes(),original)

    def test_codex_manual_entry_never_acquires_ownership(self):
        path,_,receipt=setup.profile("codex")
        original=setup.codex("",False,setup.launch_spec("codex",str(self.new/"runtime/python.exe")))
        path.write_text(original,"utf8")
        self.assertEqual(self.registration(self.new,"codex")["state"],"external")
        self.assertEqual(self.registration(self.new,"codex",extended=True)["state"],"external")
        self.assertEqual(path.read_text("utf8"),original)
        self.registration(self.new,"codex",True)
        self.assertFalse(receipt.exists())
        self.assertEqual(path.read_text("utf8"),original)

    def test_codex_preserves_missing_terminal_newline(self):
        path,_,receipt=setup.profile("codex")
        original=b'# user preference\nmodel = "example"'
        path.write_bytes(original)
        self.registration(self.new,"codex")
        self.registration(self.new,"codex",True)
        self.assertEqual(path.read_bytes(),original)

    def test_codex_preserve_user_changes(self):
        self.registration(self.new,"codex")
        path,_,receipt=setup.profile("codex")
        new=path.read_bytes()+b'enabled = false\n'
        path.write_bytes(new)
        with self.assertRaises(ValueError):self.registration(self.old,"codex",upgrade=True)
        with self.assertRaises(ValueError):self.registration(self.new,"codex",True)
        self.assertTrue(receipt.exists())
        self.assertEqual(path.read_bytes(),new)
