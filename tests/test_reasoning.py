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
class ProviderChecks(unittest.TestCase):
    def test_ten_presets_are_bound_to_official_hosts(self):
        with patch.object(profiles,"request",side_effect=AssertionError("no external request")):
            rows=profiles.change(None,{"action":"providers"})
        self.assertEqual(len(rows),10)
        self.assertEqual({r["id"] for r in rows},
                         {"deepseek","qwen","minimax","glm","kimi","stepfun","openai","gemini","anthropic","meta"})
        self.assertEqual(len({r["endpoint"] for r in rows}),10)
        for r in rows:
            url=r["endpoint"]
            self.assertEqual(profiles.endpoint_url(url),url)
            self.assertEqual(levels.vendor(url),r["id"])
            self.assertEqual(levels.vendor(url.replace("https://","https://fake.")),"custom")
            self.assertEqual(levels.vendor(url.replace("https://","http://")),"custom")
            self.assertTrue(levels.options(CUSTOM,r["model"])["custom"])

    def test_default_effort_and_payload_in_both_engines(self):
        expected=dict(minimax="low medium high xhigh max",glm="low high max",kimi="low high max",
                      stepfun="low medium high",meta="minimal low medium high xhigh max",anthropic="")
        for r in levels.provider_presets():
            config=dict(endpoint=r["endpoint"],model=r["model"],effort="",output=3000)
            opts=levels.options(config["endpoint"],config["model"],"native")
            self.assertFalse(opts["custom"])
            if r["id"] in expected:
                self.assertEqual(opts["levels"],expected[r["id"]].split())
            for value in ["",*opts["levels"]]:
                config["effort"]=value
                req=gateway.payload_for(config,[],[])
                with patch.object(profiles,"request",return_value={"choices":[{"message":{"content":"ok"}}]}) as http:
                    profiles.chat(config,[],5)
                self.assertEqual({k:v for k,v in req.items() if k!="tools"},http.call_args.args[2])
                key="max_completion_tokens" if r["id"] in ("minimax","meta") else "max_tokens"
                self.assertEqual(req[key],3000)
                if not value:self.assertNotIn("reasoning_effort",req)
                elif r["id"] in expected:self.assertEqual(req["reasoning_effort"],value)
                self.assertNotIn("endpoint",req)
            if r["id"] in expected:
                with self.assertRaises(ValueError):
                    gateway.payload_for(dict(config,effort="ultra"),[],[])

    def test_claude_models_limit_is_provider_specific(self):
        source={"data":[dict(id="demo",max_tokens=80000,max_input_tokens=600000)]}
        with patch.object(profiles,"request",return_value=source):
            for address in [levels.PROVIDERS["anthropic"][1],CUSTOM]:
                item=profiles.model_catalog(dict(endpoint=address))["demo"]
                self.assertEqual(levels.catalog_output(item),80000 if address!=CUSTOM else None)
                self.assertEqual(levels.context_window(item),600000 if address!=CUSTOM else None)

    def test_key_cannot_follow_a_change_of_provider(self):
        with tempfile.TemporaryDirectory() as folder:
            store=Store(Path(folder)/"db.sqlite")
            base=dict(name="sample",action="save",model="MiniMax-M4",endpoint=levels.PROVIDERS["minimax"][1])
            with patch.object(profiles,"protect",side_effect=lambda data,decode=False:data):
                profiles.change(store,dict(base,key="fake-key"))
                row=profiles.listing(store)[0]
                self.assertNotIn("fake-key",str(row))
                for op in ("discover","save","save_test"):
                    with patch.object(profiles,"request") as http,self.assertRaisesRegex(ValueError,"更换 API 地址"):
                        profiles.change(store,dict(row,action=op,endpoint=levels.PROVIDERS["glm"][1]))
                    http.assert_not_called()
                self.assertEqual(row,profiles.listing(store)[0])

    def test_previously_custom_profiles_keep_their_own_settings(self):
        with tempfile.TemporaryDirectory() as folder:
            store=Store(Path(folder)/"db.sqlite")
            for name in ("minimax","glm","kimi","stepfun","anthropic","meta"):
                label,endpoint,model=levels.PROVIDERS[name]
                profiles.change(store,dict(name=label,model=model,endpoint=endpoint,action="save",
                                     effort="ultra",effortLevels=["ultra"]))
            rows=profiles.listing(store)
            self.assertEqual(len(rows),6)
            for row in rows:
                self.assertEqual(levels.picker(row)["levels"],["ultra"])
                self.assertEqual(levels.apply({},row),{"reasoning_effort":"ultra"})

    def test_private_tool_replay(self):
        import native_loop
        from deck import blank
        for key in ("kimi","minimax"):
            _,url,model=levels.PROVIDERS[key]
            config=dict(endpoint=url,model=model,key="",engine="native")
            draft=Draft(blank("sample"),dict(slide="p1",selection=[],scope="deck"))
            turn=gateway.Turn(config,draft,dict(request="test"),[],[],lambda:None,lambda *_:None)
            native_loop.bind(turn)
            args='{ "page" : "p1" }'
            original=dict(id="opaque_id",type="function",function=dict(name=gateway.PREFIX+"read_slide",arguments=args))
            first={"choices":[{"message":dict(content="before",reasoning_content="fixture",tool_calls=[original])}]}
            source=[dict(role="user",content="test")]
            with patch.object(gateway,"request",return_value=first):
                local,_=turn.model(dict(tools=turn.specs,messages=source))
            self.assertNotIn("opaque_id",str(local))
            self.assertNotIn("fixture",str(local))
            local_id=local[0]["id"]
            turn.invoke("read_slide",{"page":"p1"})
            source.extend([dict(role="assistant",content="",tool_calls=local),
                           dict(role="tool",tool_call_id=local_id,content="ok")])
            with patch.object(gateway,"request",return_value={"choices":[{"message":{"content":"done"}}]}) as api:
                turn.model(dict(tools=turn.specs,messages=source))
            sent=api.call_args.args[1]["messages"]
            self.assertEqual(sent[-2]["tool_calls"],[original])
            self.assertEqual(sent[-2]["reasoning_content"],"fixture")
            self.assertEqual(sent[-1]["tool_call_id"],original["id"])
            self.assertEqual(source[-1]["tool_call_id"],local_id)
            self.assertNotIn("fixture",str(source))

class AdaptiveOutputChecks(unittest.TestCase):
    def setUp(self):
        work=tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.store=Store(Path(work.name)/"db.sqlite")
        self.base=dict(endpoint=CUSTOM,model="demo",name="Demo",action="save")

    def row(self):
        return profiles.listing(self.store)[0]

    def test_output_fields_do_not_infer_from_context(self):
        for key in ("max_output_tokens","max_completion_tokens","outputTokenLimit","output_token_limit",
                    "maxCompletionTokens","maxOutputTokens"):
            self.assertEqual(levels.catalog_output({key:80000}),80000)
        self.assertEqual(levels.catalog_output(dict(max_output_tokens=40000,top_provider={"max_completion_tokens":12000})),12000)
        for value in (-1,0,"12000",True,1.5,2**54,{},[]):
            self.assertIsNone(levels.catalog_output({"max_output_tokens":value}))
        self.assertIsNone(levels.catalog_output(dict(context_length=128000,max_tokens=1000)))
        self.assertIsNone(levels.catalog_output(dict(context_length=128000,max_completion_tokens=200000)))

    def test_discover_switch_and_reopen(self):
        data=[dict(id="demo",context_length=608000,top_provider={"max_completion_tokens":128000}),
              dict(id="other",max_output_tokens=8192),dict(id="unknown",context_window=50000)]
        with patch.object(profiles,"request",return_value={"data":data}):
            info=profiles.change(self.store,dict(self.base,action="discover"))
        self.assertEqual(info["outputs"],{"demo":128000,"other":8192})
        self.assertEqual(info["windows"],{"demo":608000,"unknown":50000})
        for change in (dict(model="other"),dict(endpoint=DS)):
            profiles.change(self.store,dict(self.base,catalogOutput=128000,catalogWindow=608000))
            row=next(r for r in profiles.listing(self.store) if r["model"]=="demo" and r["endpoint"]==CUSTOM)
            self.assertEqual(levels.picker(row)["defaultOutput"],128000)
            profiles.change(self.store,dict(self.base,id=row["id"],revision=row["revision"],**change))
            after=next(r for r in profiles.listing(self.store) if r["id"]==row["id"])
            self.assertNotIn("catalogOutput",after)
            self.assertNotIn("catalogWindow",after)

    def test_auto_manual_and_reset(self):
        input=dict(self.base,catalogOutput=20000)
        with self.assertRaisesRegex(ValueError,"20,000"):
            profiles.change(self.store,dict(input,output=20001))
        profiles.change(self.store,dict(input,output=5000))
        row=self.row()
        self.assertEqual(levels.output_limit(row),5000)
        profiles.change(self.store,dict(self.base,id=row["id"],revision=row["revision"],output=None))
        self.assertEqual(levels.output_limit(self.row()),20000)

    def test_both_requests_and_openai_field(self):
        for endpoint,model,key in ((CUSTOM,"demo","max_tokens"),(OPENAI,"gpt-5.4","max_completion_tokens")):
            config=dict(endpoint=endpoint,model=model,catalogOutput=67000,effort="")
            self.assertEqual(gateway.payload_for(config,[],[])[key],67000)
            result={"choices":[{"message":{"content":"ok"}}]}
            with patch.object(profiles,"request",return_value=result) as request:
                self.assertEqual(profiles.chat(config,[],90),"ok")
                self.assertEqual(request.call_args.args[2][key],67000)
                self.assertEqual(request.call_count,1)
            self.assertEqual(gateway.payload_for(dict(config,output=8000),[],[])[key],8000)

    def test_recheck_refresh_and_failure(self):
        response={"data":[dict(id="demo",max_output_tokens=32768,context_window=256000)]}
        with patch.object(profiles,"vision_test"),patch.object(profiles,"request",return_value=response) as req:
            profiles.change(self.store,dict(self.base,action="save_test"))
            self.assertEqual(req.call_args.args[1],"/models")
            self.assertEqual(req.call_args.args[0]["retries"],0)
            self.assertEqual(levels.output_limit(self.row()),32768)
            response["data"][0]["max_output_tokens"]=65536
            profiles.change(self.store,dict(self.row(),action="test"))
            self.assertEqual(levels.output_limit(self.row()),65536)
            req.side_effect=profiles.ServiceError("unsupported")
            profiles.change(self.store,dict(self.row(),action="test"))
            self.assertEqual(levels.output_limit(self.row()),65536)

    def test_refresh_optional_and_atomic(self):
        with patch.object(profiles,"vision_test") as vision,patch.object(profiles,"request") as req:
            req.return_value={"error":{}}
            profiles.change(self.store,dict(self.base,action="save_test"))
            self.assertIsNone(levels.output_limit(self.row()))
            before=self.row()
            req.return_value={"data":[dict(id="demo",max_output_tokens=16384)]}
            vision.side_effect=ValueError("failed")
            with self.assertRaisesRegex(ValueError,"failed"):
                profiles.change(self.store,dict(before,action="save_test"))
            self.assertEqual(before,self.row())

    def test_model_limits_and_aliases(self):
        for model in ("deepseek-flash","deepseek-v4-flash","deepseek-v4-flash-vision-exp","deepseek-v4-pro"):
            config=dict(endpoint=DS,model=model)
            self.assertEqual(levels.output_limit(config),393216)
            self.assertEqual(levels.output_limit(dict(config,catalogOutput=400000)),400000)
            self.assertIsNone(levels.output_limit(dict(config,endpoint=CUSTOM)))
            self.assertEqual(levels.output_limit(dict(config,output=8000)),8000)

class ContextMeterChecks(unittest.TestCase):
    def setUp(self):
        self.status={"contextUsage":None,"contextWindow":608000}
        self.config={"_usage_target":self.status}

    def sample(self,**usage):
        levels.record_context(self.config,dict(usage=usage))
        return self.status["contextUsage"]

    def test_latest_round_not_cumulative_or_double_counted(self):
        self.sample(total_tokens=300000)
        result=self.sample(prompt_tokens=185000,completion_tokens=6000,total_tokens=191000,
                           completion_tokens_details={"reasoning_tokens":5000})
        self.assertEqual(result,dict(used=191000,window=608000,inputOnly=False))
        self.assertEqual(self.sample(total_tokens=0)["used"],0)

    def test_no_fabricated_usage_when_report_is_missing(self):
        self.sample(total_tokens=560)
        for invalid in (True,-1,"47",None,3.1,2**53):
            self.assertIsNone(self.sample(total_tokens=invalid)["used"])
        levels.record_context(self.config,{})
        self.assertIsNone(self.status["contextUsage"]["used"])

    def test_usage_variants_and_unknown_window(self):
        self.status["contextWindow"]=None
        self.assertEqual(self.sample(input_tokens=120,output_tokens=30),dict(used=150,window=None,inputOnly=False))
        self.assertEqual(self.sample(prompt_tokens=15,context_length=900),dict(used=15,window=900,inputOnly=True))
        self.assertIsNone(levels.context_window({"max_output_tokens":2048,"context_window":False}))
        self.assertEqual(levels.context_window({"max_model_len":98304}),98304)

    def test_window_is_distinct_from_output_and_does_not_change_payload(self):
        c=dict(endpoint=DS,model="deepseek-flash",engine="native",effort="high",output=1000,effortSchema=1)
        self.assertEqual(levels.picker(c)["contextWindow"],1048576)
        self.assertEqual(levels.picker(dict(c,endpoint=CUSTOM,catalogWindow=60000))["contextWindow"],60000)
        self.assertEqual(gateway.payload_for(c,[],[]),gateway.payload_for(dict(c,**self.config),[],[]))

    def test_saved_catalog_capacity_bound_to_model_and_endpoint(self):
        with tempfile.TemporaryDirectory() as work:
            store=Store(Path(work)/"db.sqlite")
            a=dict(name="test",model="abc",endpoint=CUSTOM,action="save")
            profiles.change(store,dict(a,catalogWindow=608000))
            def row():return profiles.listing(store)[0]
            self.assertEqual(row()["catalogWindow"],608000)
            for override in (dict(model="xyz"),dict(endpoint=DS)):
                before=row()
                profiles.change(store,dict(a,id=before["id"],revision=before["revision"],**override))
                self.assertNotIn("catalogWindow",row())
                profiles.change(store,dict(a,id=row()["id"],revision=row()["revision"],catalogWindow=608000))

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
