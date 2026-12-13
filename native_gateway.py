"""Per-turn loopback transport. Only validated, host-built context is sent upstream."""
import json
import secrets
import subprocess
import sys
import threading
import time
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from native_tools import compact, SYSTEM
import reasoning

PREFIX="mcp__keye__"
LIMIT=10
MAX_CONTEXT=480000
BASE=Path(__file__).resolve().parent
FLAGS=getattr(subprocess,"CREATE_NO_WINDOW",0)

class NativeError(Exception):
    """Safe to display, contains no provider body or credentials."""

def request(config,payload,active):
    safe={k:config[k] for k in ('endpoint','key','retry') if k in config}
    blob=compact([safe,payload]).encode()
    with subprocess.Popen([sys.executable,"-I","-B","-X","utf8",str(BASE/'native_provider.py')],
            stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,creationflags=FLAGS)as child:
        try:
            cutoff=time.monotonic()+220
            while True:
                active()
                if time.monotonic()>cutoff:raise NativeError("模型请求超时，草稿未提交。")
                try:
                    data=child.communicate(blob,timeout=.18)[0]
                    break
                except subprocess.TimeoutExpired:
                    blob=None
        finally:
            if child.poll() is None:child.kill()
            child.wait()
    if child.returncode or not data:raise NativeError("模型请求异常结束。")
    result=json.loads(data)
    if 'error'in result:raise NativeError(result['error'])
    return result['ok']

def payload_for(config,messages,tools):
    output=min(config.get('output') or 6000,32000)
    payload=dict(model=config['model'],messages=messages,max_tokens=output,tools=tools)
    return reasoning.apply(payload,config)

def verify_model(config):
    tools=[dict(type="function",function=dict(name="page_info",description="查询页面宽高",parameters={
        "type":"object","properties":{"page":{"type":"string"}},"required":["page"]}))]
    req=payload_for(config,[dict(role='user',content='请调用 page_info 工具查询 p1 尺寸。只调用一次。')],tools)
    limit="max_completion_tokens" if "max_completion_tokens"in req else "max_tokens"
    req[limit]=min(req[limit],4096 if config.get("effort") not in ("off","none") else 512)
    result=request(config,req,lambda:None)
    try:
        call=result["choices"][0]["message"]["tool_calls"][0]["function"]
        if call["name"]=="page_info" and json.loads(call["arguments"])["page"]=="p1":return
    except (LookupError,TypeError,ValueError):pass
    raise ValueError('模型未通过工具调用测试，请核对模型能力或使用直接编辑。')

class Turn:
    def __init__(self,config,draft,content,images,history,active,progress):
        self.config=config
        self.draft=draft
        self.active=active
        self.progress=progress
        self.rounds=0
        self.pending=[]
        self.names={PREFIX+tool["name"]:tool for tool in draft.tools}
        self.specs=[dict(type='function',function=dict(name=n,description=tool['description'],parameters=tool['inputSchema']))
                    for n,tool in self.names.items()]
        self.observed=[]
        self.final=None
        self.failure=None
        self.finished=threading.Event()
        self.gate=threading.Lock()
        self.tool_key=secrets.token_urlsafe(32)
        self.model_key=secrets.token_urlsafe(32)
        self.messages=[dict(role='system',content=SYSTEM+("\n本次只读，仅可分析，不得修改。"if draft.readonly else ""))]
        self.messages.extend(history)
        user=compact(content)
        self.messages.append(dict(role='user',content=[dict(type="text",text=user),*images]if images else user))
        self.image_size=sum(len(p.get("image_url",{}).get("url",""))for p in images)
        self.usage=0

    def check(self):
        if self.finished.is_set():raise NativeError("任务已停止")
        self.active()

    def invoke(self,name,args):
        self.check()
        if name is None:return self.draft.tools
        if not self.pending:raise NativeError("收到未授权的工具调用。")
        pending=next((x for x in self.pending if x["function"]["name"]==PREFIX+name and json.loads(x["function"]["arguments"])==args),None)
        if not pending:raise NativeError("工具调用与模型请求不一致，已取消。")
        labels={"read_slide":"读取幻灯片","list_slides":"查看页面目录","check_draft":"检查草稿","edit_draft":"修改草稿","authoring_guide":"核对页面格式","preview_slide":"查看草稿预览"}
        self.progress(labels[name],args)
        try:
            data=self.draft.call(name,args)
            reply=dict(ok=True,result=data)
        except (LookupError,TypeError,ValueError,ArithmeticError,AssertionError) as exc:
            reply=dict(ok=False,error=str(exc)[:300] if isinstance(exc,ValueError) else "请检查编辑路径和参数类型。")
        self.check()
        self.messages.append(dict(role="tool",tool_call_id=pending["id"],content=compact(reply)))
        self.observed.append((name,reply["ok"]))
        self.pending.remove(pending)
        return reply

    def model(self,data):
        self.check()
        names=[o.get('function',{}).get("name")for o in data.get("tools",[])]
        if set(names)!=set(self.names) or len(names)!=len(self.names):
            raise NativeError("运行时的工具清单不符合授权范围，请检查可页安装。")
        if self.pending or self.final is not None:raise NativeError("上一轮工具调用尚未完成。")
        self.rounds+=1
        if self.rounds>LIMIT or self.usage>=140000:
            raise NativeError("已到达本轮调用上限，请将任务拆小。")
        self.progress("分析任务" if self.rounds==1 else f"核对结果 · 第 {self.rounds} 轮",{})
        if self.draft.images:
            self.image_size+=sum(len(p["image_url"]["url"]) for p in self.draft.images)
            self.messages.append(dict(role="user",content=[dict(type="text",text="以下是刚刚请求的草稿预览，只用于检查。"),*self.draft.images]))
            self.draft.images.clear()
        payload=payload_for(self.config,self.messages,self.specs)
        if len(compact(payload))>MAX_CONTEXT+self.image_size:
            raise NativeError("文稿上下文过长，请选择具体页或对象。")
        result=request(self.config,payload,self.check)
        self.check()
        self.usage+=int((result.get("usage") or {}).get('total_tokens') or 0)
        choice=result['choices'][0]
        if choice.get('finish_reason')in ('length','content_filter'):raise NativeError("模型输出未完整结束，未写入草稿。")
        message=choice['message']
        calls=message.get("tool_calls")or[]
        if calls:
            if len(calls)>8:raise NativeError("单次请求的工具操作过多。")
            normalized=[]
            for raw in calls:
                function=raw['function']
                name=function['name']
                args=json.loads(function['arguments'])
                if name not in self.names or not isinstance(args,dict):raise NativeError("模型请求了不支持的工具或参数。")
                normalized.append(dict(id="call_"+secrets.token_hex(10),type="function",
                                 function=dict(name=name,arguments=compact(args))))
            # Opaque provider state stays in this turn's upstream transcript only.
            # Never send it to the renderer, the draft tools or the DSH transcript.
            replay=[dict(item) for item in normalized]
            for original,item in zip(calls,replay):
                if isinstance(original.get("extra_content"),dict):
                    item["extra_content"]=original["extra_content"]
            previous=dict(role='assistant',content=message.get('content')or "",tool_calls=replay)
            for field in ("reasoning_content","reasoning_details","extra_content"):
                if isinstance(message.get(field),(str,list,dict)):
                    previous[field]=message[field]
            self.messages.append(previous)
            if len(normalized)>1 and any(v['function']['name']==PREFIX+'edit_draft' for v in normalized):
                # Never run draft writes in a concurrent tool batch.
                self.draft.rejected=True
                self.messages.extend(dict(role="tool",tool_call_id=o["id"],content="本组未执行。请拆成单次调用，编辑与检查按前后顺序分别执行。")for o in normalized)
                return self.model(data)
            self.pending=normalized.copy()
            return [dict(index=i,**call)for i,call in enumerate(normalized)],""
        reply=message.get('content')
        if not isinstance(reply,str) or not 0<len(reply.strip())<=16000:
            raise NativeError("模型答复为空或超过 16,000 字符。")
        if self.draft.rejected:raise NativeError("草稿校验失败，修改没有写入。")
        self.final=reply.strip()
        return [],self.final

class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args):pass
    def do_POST(self):
        turn=self.server.turn
        tools=self.path=='/tools'
        if not tools and self.path!='/v1/chat/completions':return self.send_error(404)
        expected=turn.tool_key if tools else turn.model_key
        if not secrets.compare_digest(self.headers.get("Authorization",""),"Bearer "+expected):
            return self.send_error(403)
        try:
            size=int(self.headers.get("Content-Length","-1"))
            if not 1<=size<=16*1024*1024:return self.send_error(413)
            self.connection.settimeout(15)
            data=json.loads(self.rfile.read(size))
            with turn.gate:
                if tools:
                    obj=turn.invoke(*data)
                    encoded=compact(obj).encode()
                    self.send_response(200);self.send_header("Content-Type","application/json");self.end_headers()
                    self.wfile.write(encoded)
                    return
                calls,answer=turn.model(data)
                self.send_response(200);self.send_header("Content-Type","text/event-stream");self.end_headers()
                packet="chatcmpl-"+secrets.token_hex(10)
                def send(delta,reason=None):
                    content=dict(id=packet,model=data.get("model"),created=int(time.time()),object="chat.completion.chunk",
                                 choices=[dict(index=0,delta=delta,finish_reason=reason)])
                    self.wfile.write(("data: "+compact(content)+"\n\n").encode())
                send(dict(role='assistant',content=""))
                send(dict(tool_calls=calls)if calls else dict(content=answer))
                send({},"tool_calls"if calls else "stop")
                self.wfile.write(b'data: [DONE]\n\n')
        except Exception as exc:
            if not turn.finished.is_set():
                turn.failure=exc if isinstance(exc,NativeError) else NativeError("内置 Agent 返回异常，请核对模型的工具调用能力。")
            try:self.send_error(400)
            except OSError:pass

class Service(ThreadingHTTPServer):
    daemon_threads=True
    def __init__(self,turn):
        super().__init__(("127.0.0.1",0),Handler)
        self.turn=turn
        self.host=threading.Thread(target=self.serve_forever,args=(.08,),daemon=True)
    def handle_error(self,*args):pass
    def __enter__(self):
        self.host.start()
        return self.server_port
    def __exit__(self,*args):
        self.turn.finished.set()
        self.shutdown()
        self.server_close()
        self.host.join(2)
        # Don't promote another message before the old upstream transport has closed.
        with self.turn.gate:pass
