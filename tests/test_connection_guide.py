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


class DeliveryCleanupTests(unittest.TestCase):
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
