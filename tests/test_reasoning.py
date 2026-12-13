"""Provider wire contracts, queue identity and per-profile custom controls."""
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from deck import blank,uid
from store import Store
import agent_inbox,model_profiles as profiles,native_gateway as gateway,reasoning as levels
from native_tools import Draft

DS="https://api.deepseek.com"
QWEN="https://dashscope.aliyuncs.com/compatible-mode/v1"
OPENAI="https://api.openai.com/v1"
GEMINI="https://generativelanguage.googleapis.com/v1beta/openai"
CUSTOM="https://compatible.invalid/v1"
class OfficialChecks(unittest.TestCase):
    def test_catalogue(self):
        cases=[
          (DS,"deepseek-flash","none low high max"), (DS,"deepseek-v4-pro","none low high max"),
          (QWEN,"qwen3-vl-plus","off on"),(QWEN,"qwen3.8-max","none low medium xhigh"),
          (QWEN,"qwen4-max","none low high xhigh"),
          (GEMINI,"gemini-3.8-flash","low medium high"),
          (GEMINI,"gemini-3.6-flash","minimal low medium high"),
          (GEMINI,"gemini-4-hydrogen","low medium high xhigh"),
          (OPENAI,"gpt-4.1-mini",""),(OPENAI,"gpt-5.1","none low medium high"),
          (OPENAI,"gpt-5-mini","minimal low medium high"),
          (OPENAI,"gpt-5.4-mini-2026-03-17","none low medium high xhigh"),
          (OPENAI,"gpt-6.3-astra","low medium high xhigh max"),
          (OPENAI,"gpt-6.2-sol","low medium high xhigh max")]
        for address,model,expected in cases:
            with self.subTest(model=model):
                result=levels.options(address,model)
                self.assertFalse(result["custom"])
                self.assertEqual(result["levels"],expected.split())
    def test_known_gateway_does_not_guess_provider_from_model(self):
        for e in ("https://api.deepseek.com.invalid","http://localhost:9090","https://openai.example.org","https://compatible.invalid/api.deepseek.com"):
            self.assertTrue(levels.options(e,"deepseek-flash")["custom"])
        self.assertEqual(levels.vendor("https://API.DEEPSEEK.COM:443/v1/"),"deepseek")
        self.assertFalse(levels.options(DS,"unknown")["levels"])
    def test_deepseek_both_clients(self):
        for value in ("none","low","high","max",""):
            config=dict(endpoint=DS,model="deepseek-flash",effort=value,output=3500)
            native=gateway.payload_for(config,[],[])
            with patch.object(profiles,"request",return_value={"choices":[{"message":{"content":"ok"}}]})as call:
                profiles.chat(config,[],5)
            plain=call.call_args.args[2]
            for payload in [plain,native]:
                if not value:
                    self.assertNotIn("thinking",payload)
                    self.assertNotIn("reasoning_effort",payload)
                elif value=="none":
                    self.assertEqual(payload["thinking"],{"type":"disabled"})
                    self.assertNotIn("reasoning_effort",payload)
                else:
                    self.assertEqual(payload["thinking"],{"type":"enabled"})
                    self.assertEqual(payload['reasoning_effort'],value)
    def test_qwen_switch_does_not_leak_to_custom(self):
        for e in ["off","on"]:
            self.assertEqual(levels.apply({},dict(endpoint=QWEN,model="qwen3-vl-plus",effort=e)),{"enable_thinking":e=="on"})
        self.assertEqual(levels.apply({},dict(endpoint=CUSTOM,model='qwen3-vl-plus',effort="off")),{"reasoning_effort":"off"})
    def test_openai_reasoning_token_limit(self):
        result=gateway.payload_for(dict(endpoint=OPENAI,model="gpt-5.4",effort="xhigh",output=7500),[],[])
        self.assertEqual(result["max_completion_tokens"],7500)
        self.assertNotIn("max_tokens",result)
        self.assertEqual(result["reasoning_effort"],"xhigh")
    def test_reject_unsupported_value_before_network(self):
        with patch.object(profiles,"request")as transport:
            for e,m,v in [(OPENAI,'gpt-4.1-mini','high'),(DS,'deepseek-flash','medium'),(GEMINI,'gemini-3.8-flash','none'),(QWEN,'qwen3-vl-plus','max')]:
                with self.assertRaises(ValueError):
                    profiles.chat(dict(endpoint=e,model=m,effort=v),[],2)
            transport.assert_not_called()
    def test_old_native_deepseek_stays_off(self):
        old=dict(endpoint=DS,engine='native',model='deepseek-flash',effort="high")
        self.assertEqual(levels.normalize(old)["effort"],'none')
        self.assertEqual(levels.normalize({**old,'effortSchema':1})["effort"],"high")
        self.assertEqual(levels.normalize({**old,'effortSchema':1,'effort':""})["effort"],"")
    def test_provider_state_stays_in_upstream_history(self):
        d=Draft(blank("test"),{"slide":"p1"})
        c=gateway.Turn(dict(endpoint=DS,model="deepseek-flash",effort='high'),d,{},[],[],lambda:None,lambda *_:None)
        call=dict(id='original',type='function',extra_content={'google':{'thought_signature':'opaque'}},function=dict(name=gateway.PREFIX+"read_slide",arguments="{}"))
        message=dict(content="",tool_calls=[call],reasoning_content='fake-transient-value')
        with patch.object(gateway,'request',return_value=dict(choices=[dict(message=message)])):
            sent,_=c.model(dict(tools=c.specs))
        self.assertEqual(c.messages[-1]['reasoning_content'],'fake-transient-value')
        self.assertEqual(c.messages[-1]['tool_calls'][0]['extra_content'],call['extra_content'])
        self.assertNotIn('opaque',str(sent))
        self.assertNotIn('fake-transient-value',str(sent))
        self.assertNotIn('fake-transient-value',str(c.invoke('read_slide',{})))

class ProfileChecks(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory();self.addCleanup(temp.cleanup)
        self.store=Store(Path(temp.name)/'data.sqlite')
        self.info=dict(action="save",name="proxy",endpoint=CUSTOM,model='llm')
    def save(self,**changes):
        result=profiles.change(self.store,{**self.info,**changes})
        return next(r for r in profiles.listing(self.store)if r['id']==result['id'])
    def test_save_and_restore_independent_lists(self):
        a=self.save(effortLevels=["off","LLM.max-2","none"],effort="LLM.max-2")
        b=self.save(name="different",effortLevels=[],effort="")
        self.assertEqual(profiles.listing(Store(self.store.path))[0]["effortLevels"],[])
        self.assertEqual(levels.apply({},a),{"reasoning_effort":"LLM.max-2"})
        self.assertEqual(levels.apply({},b),{})
        self.assertEqual(len(profiles.listing(self.store)),2)
    def test_presets_and_legacy_none(self):
        a=self.save()
        self.assertEqual(a['effortLevels'],list(levels.PRESETS))
        old=levels.normalize(dict(model="local",endpoint=CUSTOM,effort="none"))
        self.assertIn('none',old['effortLevels'])
        self.assertEqual(levels.apply({},old),dict(reasoning_effort="none"))
    def test_bad_level_rejected(self):
        for data in [[''],['low','Low'],['a b'],['<b>'],[False],['x'*49],list(map(str,range(33))),"low"]:
            with self.assertRaises(ValueError):self.save(effortLevels=data)
        with self.assertRaises(ValueError):self.save(effortLevels=['off'],effort="high")
        self.assertFalse(profiles.listing(self.store))
    def test_cannot_override_official_levels(self):
        with self.assertRaises(ValueError):
            self.save(endpoint=DS,model='deepseek-flash',effortLevels=['ultra'],effort='ultra')
    def test_reject_bad_queue_before_interrupt(self):
        a=self.save(effort='low')
        key=self.store.create(blank("测试"));room=uid()
        def enqueue(effort,interrupt=None):
            ctx=dict(slide="p1",selection=[],apiEffort=effort)
            return agent_inbox.submit(self.store,dict(action='send',deck=key,room=room,channel="api:"+a['id'],base=self.store.state(key)['revision'],
                     context=ctx,request=uid(),message='one',interrupt=interrupt),a['id'])
        first=enqueue("max")
        with self.assertRaises(ValueError):enqueue("rogue",first['id'])
        items=self.store.state(key)["feedback"]
        self.assertEqual(len(items),1)
        self.assertEqual(items[0]['state'],"pending")
        self.assertEqual(items[0]['context']['apiEffort'],"max")
        self.assertEqual(profiles.listing(self.store)[0]['effort'],"low")
