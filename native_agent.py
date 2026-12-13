"""Private, pinned ACP worker. One process and draft per request; Keye owns the queue and durable context."""
from contextlib import contextmanager
import ctypes
import json
import os
from pathlib import Path
import queue
import subprocess
import sys
import tempfile
import threading
import time
from deck import Conflict, uid
from native_tools import Draft,compact
from native_gateway import Service,Turn,NativeError,FLAGS
import agent_activity

HERE=Path(__file__).resolve().parent
CLI="node_modules/@deepseek-ai/dsh/lib/bin.js"
OMIT=("tool-bash tool-pwsh tool-jobs tool-fs tool-fs-search tool-skill tool-agent-team tool-subagent-control "
      "tool-subagent tool-subagent-fork tool-workflow tool-todo tool-goal tool-web mcp-resources agent-instructions skill-filesystem")

def runtime():
    root=HERE.parent/'native'
    if (HERE/'desktop/setup').is_dir() and os.environ.get('KEYE_DEV_NATIVE'):
        root=Path(os.environ['KEYE_DEV_NATIVE']).resolve()
    if not (root/'node.exe').is_file() or not (root/CLI).is_file():
        raise NativeError("缺少可页内置 Agent 运行时，请修复安装或选择直接编辑。")
    return root

def environment(home,turn):
    names={'SYSTEMROOT','WINDIR','PATHEXT','COMSPEC','PROCESSOR_ARCHITECTURE','PROGRAMDATA',
           'PROGRAMFILES','PROGRAMFILES(X86)','NUMBER_OF_PROCESSORS','SYSTEMDRIVE','OS','PUBLIC','COMMONPROGRAMFILES'}
    env={k:v for k,v in os.environ.items() if k.upper() in names}
    for k in ('USERPROFILE','HOME','TEMP','TMP','APPDATA','LOCALAPPDATA','DSH_HOME','XDG_CACHE_HOME','XDG_CONFIG_HOME'):
        p=home/('home' if k in ('USERPROFILE','HOME') else k)
        p.mkdir(exist_ok=True);env[k]=str(p)
    env.update(PATH=str(Path(os.environ.get('SystemRoot',"/"))/'System32'),NO_PROXY='127.0.0.1,localhost',
               HTTP_PROXY='http://127.0.0.1:1',HTTPS_PROXY='http://127.0.0.1:1',DISABLE_TELEMETRY='1',
               NO_COLOR='1',KEYE_GATEWAY=turn.model_key)
    return env

def profile(path,port):
    url=f'http://127.0.0.1:{port}/v1'
    provider=dict(displayName='Keye',apiKeyEnv="KEYE_GATEWAY",api="openai-completions",baseURL=url,
                  models=[dict(id="keye",name="Keye",contextWindow=131072)])
    rows=[dict(id=n,disabled=True) for n in OMIT.split()]
    rows.extend([dict(id="llm-deepseek",config=dict(baseURL=url,thinking="disabled")),
                 dict(id="llm-pi-ai",config=dict(providers={"keye":provider})),
                 dict(id="acp",config=dict(provider="keye",model="keye"))])
    path.write_text(compact(rows),encoding="utf8")

def own_job(proc):
    """Windows closes this process tree if the editor goes away during an MCP call."""
    if os.name!='nt':return lambda:None
    lib=ctypes.WinDLL("kernel32",use_last_error=True)
    h=ctypes.c_void_p
    lib.CreateJobObjectW.restype=h
    job=lib.CreateJobObjectW(None,None)
    if not job:raise NativeError("无法创建本次任务的进程组。")
    def close():lib.CloseHandle(h(job))
    # JOBOBJECT_EXTENDED_LIMIT_INFORMATION (the desktop build is Windows x64).
    limits=ctypes.create_string_buffer(144)
    ctypes.c_uint32.from_buffer(limits,16).value=0x2000
    if not (lib.SetInformationJobObject(h(job),9,limits,len(limits)) and
            lib.AssignProcessToJobObject(h(job),h(int(proc._handle)))):
        close()
        raise NativeError("系统无法隔离内置 Agent 进程。请检查宿主限制。")
    return close

@contextmanager
def launch(turn,home,port):
    path=home/"profile.yml"
    profile(path,port)
    runtime_dir=runtime()
    cmd=[runtime_dir/"node.exe",runtime_dir/CLI,"--profile","acp","--patch",path]
    proc=subprocess.Popen(cmd,cwd=home,env=environment(home,turn),stdin=subprocess.PIPE,stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL,creationflags=FLAGS)
    close=lambda:None
    try:
        close=own_job(proc)
        yield proc
    finally:
        turn.finished.set()
        try:proc.stdin.close()
        except OSError:pass
        try:proc.wait(timeout=1.2 if turn.final else .3)
        except subprocess.TimeoutExpired:
            proc.kill();proc.wait(timeout=4)
        finally:
            close()
            proc.stdout.close()

class Driver:
    def __init__(self,proc,turn):
        self.proc,self.turn=proc,turn
        self.results=queue.Queue(maxsize=128)
        self.counter=0
        self.deadline=time.monotonic()+300
        def consume():
            try:
                for line in proc.stdout:
                    value=json.loads(line)
                    if value.get("method")!="session/update":self.results.put(value,timeout=2)
            except (ValueError,OSError,queue.Full):pass
            finally:
                try:self.results.put_nowait(None)
                except queue.Full:pass
        threading.Thread(target=consume,daemon=True).start()

    def send(self,data):
        self.proc.stdin.write((compact(dict(jsonrpc="2.0",**data))+"\n").encode())
        self.proc.stdin.flush()

    def call(self,method,params,timeout=35):
        self.counter+=1
        self.send(dict(id=self.counter,method=method,params=params))
        until=min(time.monotonic()+timeout,self.deadline)
        while True:
            self.turn.check()
            if self.turn.failure:raise self.turn.failure
            if time.monotonic()>until:raise NativeError("内置 Agent 等待超时，草稿未提交。")
            try:msg=self.results.get(timeout=.12)
            except queue.Empty:continue
            if msg is None:raise NativeError("内置 Agent 意外退出，请重新连接。")
            if "method"in msg:
                if "id"in msg:
                    if msg['method']=='session/request_permission':
                        self.send(dict(id=msg["id"],result=dict(outcome=dict(outcome="cancelled"))))
                    else:self.send(dict(id=msg["id"],error=dict(code=-32601,message="Unavailable")))
                continue
            if msg.get("id")!=self.counter or "error"in msg:
                raise NativeError(f"内置 Agent 无法完成 {method}，草稿未提交。")
            return msg.get("result",{})

    def run(self,home,port):
        state=self.call("initialize",dict(protocolVersion=1,clientCapabilities={},clientInfo=dict(name="keye",version="1.18.0")))
        if state.get("protocolVersion")!=1:raise NativeError("内置 Agent 协议不兼容。")
        cwd=home/'work';cwd.mkdir()
        server=dict(name="keye",command=sys.executable,args=["-I","-B","-X","utf8",str(HERE/"native_mcp.py")],
                    env=[dict(name="KEYE_SESSION_PORT",value=str(port)),dict(name="KEYE_SESSION_KEY",value=self.turn.tool_key)])
        session=self.call("session/new",dict(cwd=str(cwd),mcpServers=[server]))["sessionId"]
        try:
            result=self.call("session/prompt",dict(sessionId=session,prompt=[dict(type="text",text="Process the current authorized Keye task.")]),300)
            if result.get("stopReason")!='end_turn' or not self.turn.final or self.turn.pending:
                raise NativeError("内置 Agent 未完成本次操作，草稿未提交。")
        except Exception:
            try:self.send(dict(method="session/cancel",params=dict(sessionId=session)))
            except OSError:pass
            raise
        self.call("session/close",dict(sessionId=session),10)

def execute(turn):
    with tempfile.TemporaryDirectory(prefix="keye-agent-") as folder:
        home=Path(folder)
        with Service(turn)as port,launch(turn,home,port)as proc:
            Driver(proc,turn).run(home,port)
    return turn.final

def memory(store,key,task,ctx):
    # Do not pull unrelated external chats or cancelled/unsent messages into the prompt.
    if not ctx.get("apiProfile"):return []
    with store.db()as db:
        rows=db.execute("""SELECT message,reply,context FROM feedback WHERE deck=? AND state='resolved'
         AND rowid<(SELECT rowid FROM feedback WHERE deck=? AND id=?)
         AND json_extract(context,'$.apiProfile')=? ORDER BY rowid DESC LIMIT 12""",
         (key,key,task,ctx["apiProfile"])).fetchall()
    result=[]
    for row in reversed(rows):
        before=json.loads(row["context"])
        if all(before.get(k)==ctx.get(k)for k in ("slide","selection","region","scope","adaptive","profileRevision")):
            result.extend([dict(role="user",content=row['message'][:1200]),dict(role='assistant',content=row['reply'][:1800])])
    return result[-8:]

def process(store,key,feedback,config,identity,stop):
    import agent_worker,model_profiles
    ctx=feedback["context"];task=feedback["id"]
    agent_activity.preparing(store,key,task,api=True)
    heartbeat=0
    def active():
        nonlocal heartbeat
        if stop is not None and stop.is_set():raise agent_worker.WorkerStopped()
        pulse=time.monotonic()>=heartbeat
        agent_activity.check_pending(store,key,task,heartbeat=pulse)
        if pulse:heartbeat=time.monotonic()+10
        if not model_profiles.is_verified(store,identity):raise Conflict("API 配置已变化")
    def progress(label,args):
        active()
        edits=args.get("edits")
        target={"label":label,"slide":args.get("page")or ctx["slide"],"objects":ctx.get("selection",[])}
        if edits:
            try:target=agent_activity.describe(edits)
            except Exception:pass
        with store.db()as db:
            db.execute("BEGIN IMMEDIATE")
            agent_activity.transition(db,key,task,"editing" if edits else "processing",target=target)
    active()
    progress("启动内置 Agent",{})
    with store.db()as db:
        base=ctx.get("base",db.execute("SELECT revision FROM decks WHERE id=?",(key,)).fetchone()[0])
        deck=store.version(db,key,base)
    if ctx.get("profileRevision")!=identity["revision"]:
        raise NativeError("此消息的 API 配置已变更，请检查后重新提交。")
    def preview(doc,pid):
        from snapshot import render_image
        active()
        subset=dict(doc,order=[pid],slides={pid:doc["slides"][pid]})
        with store.db() as db:
            refs=store.pack_deck(db,subset)["assets"]
        width=min(1100,max(1,round(1100*doc["width"]/doc["height"])))
        height=max(1,round(width*doc["height"]/doc["width"]))
        image=render_image(subset,refs,None,width,height)
        active()
        if len(image)>6*1024*1024:raise ValueError("预览超过大小上限")
        return model_profiles.image_part("image/png",image)
    from re import search
    advisory=bool(search(r"(?:不要|不用|无需|不许|请勿|禁止)(?:直接|实际|帮我)?(?:修改|改动|改稿|编辑|写入)|只(?:需|要)?(?:给(?:出)?建议|分析|回答|读不写)",feedback["message"]))
    draft=Draft(deck,ctx,config.get('readOnly',False) or advisory,preview if config.get("vision") else None)
    meta=dict(slide=ctx['slide'],selection=ctx.get("selection",[]),region=ctx.get("region"),
              scope="选区" if draft.limited else "整稿" if draft.deck_scope else "当前页",
              canvas=[deck['width'],deck['height']],request=feedback['message'])
    if draft.limited:meta['selection']=sorted(draft.allowed)
    if not config.get('vision') and ctx.get("imageAttachments"):
        raise NativeError("该模型未验证图片输入，请使用支持图片的配置。")
    images=agent_worker.visual_parts(store,deck['slides'][ctx['slide']],ctx) if config.get("vision") else []
    from authoring import SCOPE_GUIDES,ADAPTIVE_GUIDE
    meta["guidance"]=ADAPTIVE_GUIDE if ctx.get("adaptive") else SCOPE_GUIDES[ctx.get("scope","page")]
    turn=Turn(config,draft,meta,images,memory(store,key,task,ctx),active,progress)
    reply=execute(turn)
    active()
    agent_activity.preview(store,key,task,draft.edits)
    active()
    with store.db()as db:
        db.execute('BEGIN IMMEDIATE')
        if not db.execute("SELECT 1 FROM model_profiles WHERE id=? AND revision=? AND verified=1",(identity['id'],identity['revision'])).fetchone():
            raise Conflict("配置已更改，未提交草稿。")
        # Enqueuing a comment itself records a version, even when no slide changed.
        latest=db.execute("SELECT revision FROM decks WHERE id=?",(key,)).fetchone()[0]
        if latest!=base and store.version(db,key,latest)!=deck:
            raise Conflict("文稿已变化")
        if stop and stop.is_set():raise agent_worker.WorkerStopped()
        command=dict(op="edit" if draft.edits else "reply",actor="agent",feedbackId=task,request=uid(),base=latest,reply=reply)
        if draft.edits:command["edits"]=draft.edits
        result=store.transact(key,command,connection=db,authored=True)
        stats=dict(rounds=turn.rounds,edits=len(draft.edits),tokens=turn.usage,
                   previews=sum(1 for n,ok in turn.observed if ok and n=="preview_slide"),
                   tools=[n for n,ok in turn.observed if ok])
        db.execute("UPDATE feedback SET context=json_set(context,'$.nativeResult',json(?)) WHERE deck=? AND id=?",
                   (compact(stats),key,task))
        return result
