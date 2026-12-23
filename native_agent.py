"""Private ACP worker. DSH owns the durable conversation, Keye owns the authorized draft and queue."""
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

def profile(path,port,window=None,output=None,retries=1):
    url=f'http://127.0.0.1:{port}/v1'
    capacity=window or 131072
    reserve=min(output or 32000,max(1,capacity//2))
    headroom=max(1,min(65536,capacity//8))
    provider=dict(retryPolicy=dict(mode="normal",maxRetries=retries),defaultInput=["text","image"],defaultMaxTokens=reserve,displayName='Keye',apiKeyEnv="KEYE_GATEWAY",api="openai-completions",baseURL=url,
                  models=[dict(id="keye",name="Keye",input=["text","image"],contextWindow=capacity,maxTokens=reserve)])
    rows=[dict(id=n,disabled=True) for n in OMIT.split()]
    rows.extend([dict(id=n,disabled=True) for n in ("working-directory-context","upstream-skills")])
    rows.extend([dict(id="compaction-basic",config=dict(headroomTokens=headroom,maxTokens=min(8192,headroom))),
                 dict(id="system-prompt",config=dict(personaPrefix="You assist with the current Keye slide deck.")),
                 dict(id="llm-deepseek",config=dict(baseURL=url,thinking="disabled")),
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
    import native_loop
    import reasoning
    from model_profiles import retry_count
    profile(path,port,turn.window,reasoning.output_limit(turn.config),retry_count(turn.config))
    runtime_dir=runtime()
    cmd=[runtime_dir/"node.exe",runtime_dir/CLI,"--profile","acp","--patch",path]
    env=environment(home,turn)
    env.update(KEYE_HOST_PORT=str(port),KEYE_HOST_KEY=turn.host_key,KEYE_SKILLS=compact(native_loop.SKILLS))
    proc=subprocess.Popen(cmd,cwd=home,env=env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,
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
        self.deadline=time.monotonic()+900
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
            # A gateway failure can arrive while the ACP queue is blocked.
            if self.turn.failure:raise self.turn.failure
            if msg is None:raise NativeError("内置 Agent 意外退出，请重新连接。")
            if "method"in msg:
                if "id"in msg:
                    if msg['method']=='session/request_permission':
                        self.send(dict(id=msg["id"],result=dict(outcome=dict(outcome="cancelled"))))
                    else:self.send(dict(id=msg["id"],error=dict(code=-32601,message="Unavailable")))
                continue
            if msg.get("id")!=self.counter or "error"in msg:
                if self.turn.failure:raise self.turn.failure
                if getattr(self.turn,"pressure_error",None):raise self.turn.pressure_error
                if method=="session/prompt":
                    if self.turn.rounds==0 and "image" in str(msg.get("error","")).lower():
                        raise NativeError("内置 Agent 无法读取会话图片，请检查图片格式及安装包中的图片组件。")
                    raise NativeError(f"内置 Agent 会话中断（第 {self.turn.rounds} 轮）。请重试或拆分任务。")
                raise NativeError("内置 Agent 连接失败，请重新连接。")
            return msg.get("result",{})

    def run(self,home,port):
        state=self.call("initialize",dict(protocolVersion=1,clientCapabilities={},clientInfo=dict(name="keye",version="1.18.0")))
        if state.get("protocolVersion")!=1:raise NativeError("内置 Agent 协议不兼容。")
        import native_loop
        saved=getattr(self.turn,"session_store",None)
        cwd=saved.work if saved and not saved.private else home/'work'
        cwd.mkdir(parents=True,exist_ok=True)
        server=dict(name="keye",command=sys.executable,args=["-I","-B","-X","utf8",str(HERE/"native_mcp.py")],
                    env=[dict(name="KEYE_SESSION_PORT",value=str(port)),dict(name="KEYE_SESSION_KEY",value=self.turn.tool_key)])
        params=dict(cwd=str(cwd.resolve()),mcpServers=[server])
        session=saved.restore(home) if saved else None
        if session:
            self.call("session/resume",dict(params,sessionId=session))
            saved.resumed=True
        else:
            session=self.call("session/new",params)["sessionId"]
        try:
            result=self.call("session/prompt",dict(sessionId=session,prompt=native_loop.acp_prompt(self.turn)),900)
            if result.get("stopReason")!='end_turn' or not self.turn.final or self.turn.pending:
                if getattr(self.turn,"pressure_error",None):raise self.turn.pressure_error
                raise NativeError("内置 Agent 未完成本次操作，草稿未提交。")
        except Exception:
            try:self.send(dict(method="session/cancel",params=dict(sessionId=session)))
            except OSError:pass
            raise
        self.call("session/close",dict(sessionId=session),20)
        if saved:saved.collect(home,session)

def execute(turn):
    import native_loop
    native_loop.bind(turn)
    with tempfile.TemporaryDirectory(prefix="keye-agent-") as folder:
        home=Path(folder)
        with Service(turn)as port,launch(turn,home,port)as proc:
            Driver(proc,turn).run(home,port)
    return turn.final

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
    view=config.get("_view")
    def progress(label,args):
        active()
        if view:
            pid=args.get("page")
            suffix=""
            if isinstance(pid,str) and pid in draft.doc["order"]:
                suffix=f" · 第 {draft.doc['order'].index(pid)+1} 页"
            elif type(args.get("file")) is int and type(pid) is int:
                suffix=f" · 附件 {args['file']}，第 {pid} 页"
            view.event(label+suffix)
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
    draft=Draft(deck,ctx,readonly=advisory,preview=preview)
    meta=dict(slide=ctx['slide'],selection=ctx.get("selection",[]),region=ctx.get("region"),
              scope="选区" if draft.limited else "整稿" if draft.deck_scope else "当前页",
              canvas=[deck['width'],deck['height']],request=feedback['message'])
    if draft.limited:meta['selection']=sorted(draft.allowed)
    if ctx.get('mark'):meta['mark']=ctx['mark']
    items=list(ctx.get("documentAttachments") or [])
    images=agent_worker.visual_parts(store,deck['slides'][ctx['slide']],ctx)
    from authoring import SCOPE_GUIDES,ADAPTIVE_GUIDE,delivery_scope
    meta["guidance"]=ADAPTIVE_GUIDE if ctx.get("adaptive") else SCOPE_GUIDES[ctx.get("scope","page")]
    if draft.deck_scope and not ctx.get("adaptive"):
        meta["scopeInfo"]=delivery_scope(deck,ctx)
    elif draft.limited:
        meta["guidance"]="仅处理本次选区，保持其他内容不变。"
    elif ctx.get("adaptive"):
        meta["scope"]="自适应"
    from native_attachments import prepare
    with prepare(store,items or None,active,progress) as files:
        if files:
            meta["attachments"],parts=draft.attach(files)
            images=parts+images
        from native_session import Session
        saved=Session(store,key,ctx,identity,draft,bool(items or ctx.get("imageAttachments")))
        recovery=None
        if search(r"^/continue(?:\s*【附件 [^】]+】)*$",feedback["message"].strip()):
            try:recovery=saved.resume_draft(draft)
            except ValueError as exc:raise NativeError("没有该范围内可恢复的已验证草稿。") from exc
            meta.update(request=recovery["request"],resume=dict(batches=recovery["batches"],
                        pages=draft.call("list_slides",{}),instruction="已恢复暂存草稿。先核对页面，继续未完成部分，勿重复操作。"))
        turn=Turn(config,draft,meta,images,[],active,progress)
        turn.session_store=saved
        if recovery:
            turn.batches=recovery["batches"]
            turn.more=recovery["more"]
            if view:view.staged(draft.doc,draft.edits,turn.batches)
        try:reply=execute(turn)
        except NativeError as exc:
            if saved.checkpointed:
                note="请重新添加相同附件并发送 /continue 继续。" if saved.upload else "可发送 /continue 继续。"
                raise NativeError(str(exc)+" 已暂存通过检查的草稿，"+note) from None
            raise
        finally:
            if config.get("_loop"):
                config["_loop"].public.update(question=None,phase=None,plan=[])
    active()
    if view:view.event("核对修改，准备写入文稿" if draft.edits else "整理答复")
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
        saved.write(db)
        stats=dict(resumed=saved.resumed,recoveredDraft=bool(recovery),summaries=getattr(turn,"summaries",0),
                   rounds=turn.rounds,edits=len(draft.edits),tokens=turn.usage,
                   batches=getattr(turn,"batches",0),recoveries=getattr(turn,"recoveries",0),
                   attachments=len(items)+len(ctx.get("imageAttachments",[])),
                   previews=sum(1 for n,ok in turn.observed if ok and n=="preview_slide"),
                   tools=[n for n,ok in turn.observed if ok])
        db.execute("UPDATE feedback SET context=json_set(context,'$.nativeResult',json(?)) WHERE deck=? AND id=?",
                   (compact(stats),key,task))
        return result
