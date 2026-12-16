"""Private single request. Credentials only enter through an anonymous input pipe."""
import json
import sys
import re
from pathlib import Path

if __name__=="__main__":
    sys.path.insert(0,str(Path(__file__).resolve().parent))
    import model_profiles
    config,payload=json.load(sys.stdin.buffer)
    if config.pop("display",False):
        def display(text):
            sys.stdout.buffer.write(json.dumps({"display":text},ensure_ascii=False).encode("utf8")+b"\n")
            sys.stdout.buffer.flush()
        def count(size,tools):
            sys.stdout.buffer.write(json.dumps({"count":[size,tools]}).encode("ascii")+b"\n")
            sys.stdout.buffer.flush()
        config["_display"]=display
        config["_count"]=count
    try:
        result=model_profiles.request(config,"/chat/completions",payload,timeout=300)
        if config.get("key") and config["key"] in json.dumps(result,ensure_ascii=False):
            raise ValueError("invalid response")
        out={"ok":result}
    except model_profiles.ContextExceeded as exc:
        out={"overflow":True,"error":str(exc)}
    except model_profiles.ServiceError as exc:
        out={"error":str(exc),"status":getattr(exc,"status",None),"wait":getattr(exc,"wait",0)}
    except Exception as exc:
        code=re.search(r"HTTP ([0-9]{3})",str(exc))
        out={"error":"模型接口返回 HTTP "+code[1] if code else "无法取得模型答复，请检查接口地址、网络和调用额度。"}
    sys.stdout.buffer.write(json.dumps(out,ensure_ascii=False,allow_nan=False).encode("utf8"))
