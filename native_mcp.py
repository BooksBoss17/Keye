"""A single disposable stdio MCP capability for a single draft, with no library handle."""
import json
import os
import sys
from http.client import HTTPConnection

def ask(name,arguments):
    connection=HTTPConnection("127.0.0.1",int(os.environ["KEYE_SESSION_PORT"]),timeout=30)
    try:
        connection.request("POST","/tools",json.dumps([name,arguments]).encode(),
                           {"Authorization":"Bearer "+os.environ["KEYE_SESSION_KEY"]})
        response=connection.getresponse()
        if response.status!=200:raise RuntimeError("expired")
        return json.loads(response.read())
    finally:connection.close()

def run():
    for line in sys.stdin.buffer:
        data=json.loads(line)
        if "id" not in data:continue
        method=data.get("method")
        params=data.get("params",{})
        frame=dict(jsonrpc="2.0",id=data["id"])
        try:
            if method=="initialize":
                result=dict(protocolVersion=params["protocolVersion"],serverInfo=dict(name="keye-draft",version="1.18.0"),capabilities=dict(tools={}))
            elif method=="tools/list":
                result=dict(tools=ask(None,{}))
            elif method=="tools/call":
                reply=ask(params["name"],params.get("arguments",{}))
                images=reply.pop("_blocks",[])
                result=dict(isError=not reply["ok"],content=[dict(type="text",text=json.dumps(reply,ensure_ascii=False)),*images])
            elif method=="ping":result={}
            else:result=None
            if result is not None:frame["result"]=result
            else:frame["error"]=dict(code=-32601,message="Unknown method")
        except Exception:
            frame["error"]=dict(code=-32603,message="Task expired")
        print(json.dumps(frame),flush=True)

if __name__=="__main__":run()
