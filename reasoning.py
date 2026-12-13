"""Model-specific Chat Completions controls. This table is the single source for UI and wire validation."""
import re
from urllib.parse import urlsplit
from deck import check

PRESETS = ("off", "minimal", "low", "medium", "high", "xhigh", "max")
MAX_LEVELS = 32
CUSTOM = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,47}\Z")
NAMES = {"none":"关闭 · Off","off":"关闭 · Off","on":"开启 · On","minimal":"极低 · Minimal",
         "low":"低 · Low","medium":"中 · Medium","high":"高 · High","xhigh":"极高 · XHigh","max":"最高 · Max"}
LADDER=("low","medium","high")
DASH_HOSTS={"dashscope.aliyuncs.com", "dashscope-intl.aliyuncs.com", "dashscope-us.aliyuncs.com",
            "dashscope.aliyuncs.com.cn"}
def vendor(endpoint):
    try:
        addr=urlsplit(endpoint.strip())
        host=(addr.hostname or "").lower().rstrip(".")
        if addr.scheme!="https" or addr.port not in (None,443) or addr.username or addr.password:return "custom"
    except (AttributeError,ValueError):return "custom"
    if host in DASH_HOSTS:return "qwen"
    return {"api.deepseek.com":"deepseek","api.openai.com":"openai",
            "generativelanguage.googleapis.com":"gemini"}.get(host,"custom")

def custom_levels(values):
    check(isinstance(values,list) and len(values)<=MAX_LEVELS,"每个自定义配置最多保存 32 个档位")
    check(all(isinstance(v,str) and CUSTOM.fullmatch(v) for v in values),
          "档位请用 1–48 个英文字母、数字、点、短横线或下划线，以字母或数字开头")
    check(len({v.lower() for v in values})==len(values),"思考强度档位不能重复")
    return list(values)

def options(endpoint,model,engine="direct",levels=None):
    host=vendor(endpoint)
    name=re.sub(r"-20\d\d-\d\d-\d\d$","",str(model).lower().strip().removeprefix("models/"))
    values=()
    hint=""
    field="reasoning_effort"
    if host=="custom":
        values=list(PRESETS) if levels is None else custom_levels(levels)
        hint="使用 reasoning_effort 原样发送所选值。若网关要求 none 代表关闭，可自行添加。"
    elif host=="deepseek":
        if name in ("deepseek-flash","deepseek-v4-flash","deepseek-v4-flash-vision-exp","deepseek-v4-pro"):
            values=("none","low","high","max")
            hint="DeepSeek · 模型默认开启思考，强度为 High。"
    elif host=="qwen":
        if name in ("qwen4-max","qwen4-35b-a3b"):
            values=("none","low","high","xhigh")
        elif name in ("qwen3.8-max","qwen3.8-max-0902","qwen3.8-flash","qwen3.8-omni-flash",
                       "qwen3.8-2.4t-a95b","qwen3.8-27b","qwen3.6-flash"):
            values=("none","low","medium","xhigh")
        elif name in ("deepseek-v4-flash-0731","deepseek-v4-pro-0813","deepseek-v4.1-flash","deepseek-v4.1-flash-1017"):
            values=("none","low","high","max")
        elif name in ("glm-5.3","zhipu/glm-5.4","zhipu/glm-5.3","zhipu/glm-5.3-flash","zhipu/glm-5.3-flashx"):
            values=("low","high","max")
        elif name in ("minimax/minimax-m4","minimax/minimax-m3.1-flash"):
            values=LADDER+("xhigh","max")
        elif re.fullmatch(r"qwen(?:3-vl-(?:plus|flash)|3-omni-flash|3\.[567]-(?:max|plus|flash|omni-plus|omni-flash)|-plus|-flash)(?:-latest)?",name):
            values=("off","on")
            field="enable_thinking"
            hint="百炼 · 该模型使用思考开关。"
    elif host=="openai":
        if name in ("gpt-6.3-astra","gpt-6.2-astra","gpt-6.2-sol","gpt-6-astra","gpt-6.1-sol"):
            values=LADDER+("xhigh","max")
        elif name in ("gpt-6.1-terra","gpt-6-sol","gpt-6-luna","gpt-5.6","gpt-5.6-sol","gpt-5.6-terra"):
            values=("none",)+LADDER+("xhigh","max")
        elif re.fullmatch(r"gpt-5\.(?:2|4|5)(?:-mini|-nano)?",name):
            values=("none",)+LADDER+("xhigh",)
        elif name=="gpt-5.1":
            values=("none",)+LADDER
        elif name in ("gpt-5","gpt-5-mini","gpt-5-nano"):
            values=("minimal",)+LADDER
        elif name in ("o3","o3-mini","o4-mini","o1"):
            values=LADDER
        if engine=="native" and name in ("gpt-6-luna","gpt-6-sol"):
            values=("none",)
            hint="此模型通过 Chat Completions 调用工具需要关闭思考。"
        elif engine=="native" and name.startswith("gpt-6"):
            hint="此模型的工具调用可能需要 Responses API。当前接入使用 Chat Completions，请先测试连接。"
        if name.startswith(("gpt-4.","gpt-4o","gpt-3.5")):
            hint="该型号不提供思考强度。可切换到支持推理的模型。"
    elif host=="gemini":
        if re.fullmatch("gemini-4-(neon|hydrogen)(-preview)?",name):values=LADDER+("xhigh",)
        elif re.fullmatch("gemini-4-(carbon|argon)(-preview)?",name):values=LADDER
        elif name.startswith(("gemini-3.8-flash","gemini-3.1-pro")):values=LADDER
        elif name.startswith("gemini-3-pro"):values=("low","high")
        elif name.startswith("gemini-3.1-flash-lite-image"):values=("minimal","high")
        elif name.startswith(("gemini-3-flash","gemini-3.1-flash-lite","gemini-3.5-flash","gemini-3.6-flash")):
            values=("minimal",)+LADDER
        elif re.fullmatch(r"gemini-2\.5-flash(?:-lite)?(?:-preview[-.0-9]*)?",name):values=("none",)+LADDER
        elif name=="gemini-2.5-pro":values=LADDER
        if values and "none" not in values:hint="此 Gemini 型号不能关闭思考。"
    if not values and host!="custom" and not hint:hint="此型号没有已核实的可选档位，使用服务商默认值。"
    if not hint:hint="只列出该型号实际生效的档位。模型默认不发送强度参数。"
    return dict(provider=host,field=field,hint=hint,custom=host=="custom",levels=list(values),
                labels={v:v if host=="custom" else NAMES[v] for v in values},presets=list(PRESETS) if host=="custom" else [])

def normalize(config):
    """For 1.18.0 profiles keep the effective setting. No in-place DB migration."""
    config=dict(config)
    host=vendor(config["endpoint"])
    value=config.get("effort","")
    if config.get("effortSchema")!=1:
        if host=="deepseek":
            value="none" if config.get("engine")=="native" else {"minimal":"low","medium":"high","xhigh":"high"}.get(value,value)
        if host=="custom":
            levels=list(PRESETS)
            if value and value not in levels:levels.append(value)
            config['effortLevels']=levels
        elif value not in policy(config)["levels"]:
            value=""
    config["effort"]=value
    config["effortSchema"]=1
    return config

def policy(config):
    return options(config["endpoint"],config.get("model",""),config.get("engine","direct"),config.get("effortLevels"))

def validate(config,value):
    check(isinstance(value,str) and (value=="" or value in policy(config)["levels"]),"该模型不支持所选思考强度，请重新选择")
    return value

def picker(config):
    active=normalize(config)
    spec=policy(active)
    return {**spec,"value":validate(active,active["effort"])}

def apply(payload,config):
    value=validate(config,config.get("effort",""))
    spec=policy(config)
    if spec["provider"]=="openai" and "max_tokens" in payload and re.match(r"^(?:gpt-[56]|o[134])",config["model"],re.I):
        payload["max_completion_tokens"]=payload.pop("max_tokens")
    if not value:return payload
    if spec["field"]=="enable_thinking":
        payload["enable_thinking"]=value=="on"
    elif spec["provider"]=="deepseek":
        payload["thinking"]={"type":"disabled" if value=="none" else "enabled"}
        if value!="none":payload["reasoning_effort"]=value
    else:
        payload["reasoning_effort"]=value
    return payload
