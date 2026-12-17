"""Register the installed Keye stdio service in per-user agent profiles."""
import argparse
import codecs
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
import tomllib
import uuid

# The embedded interpreter uses an isolated ._pth file.
sys.path.insert(0, str(Path(__file__).resolve().parent))
import yaml

APP = Path(__file__).resolve().parent.parent
SPEC = {"command": str(APP / "runtime/python.exe"),
        "args": ["-B", "-X", "utf8", str(APP / "setup/service.py")]}
HEAD = "[mcp_servers.classpage]"


def atomic(path, data, previous):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as file:
        temp = Path(file.name)
        file.write(data)
    try:
        # A Windows reader can briefly deny replacement. Recheck the original
        # bytes after every delay so a concurrent profile edit always wins.
        delays = (0.04, 0.10, 0.20, 0.40)
        for attempt in range(len(delays) + 1):
            try:
                if (path.read_bytes() if path.exists() else None) != previous:
                    raise ValueError("配置文件同时被修改，请重新运行安装程序")
                os.replace(temp, path)
                return
            except OSError as exc:
                if getattr(exc, "winerror", None) not in (5, 32, 33) or attempt == len(delays):
                    raise
                time.sleep(delays[attempt])
    finally:
        temp.unlink(missing_ok=True)


def entry_action(entry, remove, spec=None):
    spec = spec or SPEC
    if entry is None:
        return "keep" if remove else "add"
    if isinstance(entry, dict) and all(entry.get(k) == v for k, v in spec.items()):
        return "remove" if remove else "keep"
    if remove:
        return "keep"
    raise ValueError("现有 classpage 指向另一项服务，请先在宿主中核对该项")


def codex(text, remove, spec=None):
    """Edit only the named table. Codex can expand args into a multiline array."""
    spec = spec or SPEC
    original = tomllib.loads(text)
    servers = original.get("mcp_servers", {})
    action = entry_action(servers.get("classpage"), remove, spec)
    if action == "keep":
        return text
    expected = dict(servers)
    if action == "add":
        before = text + ("\n" if text and not text.endswith("\n") else "")
        output = before + HEAD + "\n" + "".join(
            f"{k} = {json.dumps(v, ensure_ascii=False)}\n" for k, v in spec.items())
        expected["classpage"] = spec
    else:
        header = re.compile(r"""(?m)^[ \t]*\[\s*(?:mcp_servers|"mcp_servers"|'mcp_servers')\s*\.\s*(?:classpage|"classpage"|'classpage')\s*\][ \t]*(?:#.*)?\n""")
        tables = list(header.finditer(text))
        if len(tables) != 1:
            raise ValueError("classpage 登记格式发生变化，请在 Codex 设置中核对")
        table = tables[0]
        end = table.end()
        # Stop at the last complete assignment, preserving trailing comments,
        # whitespace and the next table. Never remove unrelated TOML sections.
        for line in text[end:].splitlines(keepends=True):
            end += len(line)
            try:
                parsed = tomllib.loads(text[table.end():end])
            except tomllib.TOMLDecodeError:
                continue
            if parsed == servers["classpage"]:
                break
        else:
            raise ValueError("不能安全识别 Codex 的可页登记")
        output = text[:table.start()] + text[end:]
        expected.pop("classpage")
    parsed = tomllib.loads(output)
    if (parsed.get("mcp_servers", {}) != expected or
            {k:v for k,v in parsed.items() if k!="mcp_servers"} !=
            {k:v for k,v in original.items() if k!="mcp_servers"}):
        raise ValueError("Codex 配置合并校验失败")
    return output


def workbuddy(text, remove, spec=None):
    spec = spec or SPEC
    conf = json.loads(text) if text.strip() else {}
    servers = conf.setdefault("mcpServers", {})
    action = entry_action(servers.get("classpage"), remove, spec)
    if action == "keep":
        return text
    if remove:
        del servers["classpage"]
    else:
        servers["classpage"] = spec
    return json.dumps(conf, ensure_ascii=False, indent=2) + "\n"


def claude_config():
    override = os.environ.get("CLAUDE_CONFIG_DIR")
    if override:
        directory = Path(override).expanduser()
        if not directory.is_absolute():
            raise ValueError("请为 CLAUDE_CONFIG_DIR 指定绝对路径")
        return directory / ".claude.json"
    return Path.home() / ".claude.json"


def claude(text, remove, spec=None):
    spec = spec or SPEC
    # Claude Code local sessions and the CLI share user-scoped MCP servers.
    def unique(pairs):
        result = dict(pairs)
        if len(result) != len(pairs):
            raise ValueError("Claude Code 配置有重复键，请先检查配置")
        return result

    conf = json.loads(text, object_pairs_hook=unique) if text.strip() else {}
    if not isinstance(conf, dict) or not isinstance(conf.get("mcpServers", {}), dict):
        raise ValueError("Claude Code 的 mcpServers 配置格式无效")
    servers = conf.setdefault("mcpServers", {})
    plain = spec
    spec = {"type": "stdio", **plain}
    if "classpage" in servers:
        current = servers["classpage"]
        if current != spec and current != plain:
            if remove:
                return text
            raise ValueError("Claude Code 已有其他 classpage 配置，请先核对")
        if not remove:
            return text
        del servers["classpage"]
    elif remove:
        return text
    else:
        servers["classpage"] = spec
    return json.dumps(conf, ensure_ascii=False, indent=2, allow_nan=False) + "\n"


def registered_workbuddy():
    path = Path.home() / ".workbuddy/mcp.json"
    if path.is_file():
        servers = json.loads(path.read_text("utf-8-sig")).get("mcpServers", {})
        direct = servers.get("classpage")
        if matches(direct, SPEC) or inspect_host("workbuddy")["state"]=="managed":
            if Path(SPEC["command"]).is_file() and Path(SPEC["args"][-1]).is_file():
                return "classpage"
    raise ValueError("WorkBuddy 尚未登记可用的可页服务")


def fields(node):
    if not isinstance(node, yaml.MappingNode):
        raise ValueError("DSH profile 的映射格式无法识别")
    data = {k.value: v for k, v in node.value}
    if len(data) != len(node.value):
        raise ValueError("DSH profile 存在重复键")
    return data


def dsh(text, remove, spec=None):
    spec = spec or SPEC
    node = yaml.compose(text)
    if node is not None and not isinstance(node, yaml.SequenceNode):
        raise ValueError("DSH desktop profile 应当是补丁列表")
    rows = [] if node is None else node.value
    managers = [r for r in rows if getattr(fields(r).get("id"), "value", None) == "mcp-manager"]
    launch = spec
    registration = {"transport": "stdio", **launch, "enabled": True}
    spec = json.dumps(registration, ensure_ascii=False)
    if not managers:
        if remove:
            return text
        row = "- id: mcp-manager\n  config:\n    servers:\n      classpage: " + spec + "\n"
        if rows and node.flow_style:
            raise ValueError("DSH profile 使用了非空行内列表，请通过 DSH 设置添加服务")
        if node is not None and not rows:
            return text[:node.start_mark.index] + row + text[node.end_mark.index:]
        return text.rstrip("\n") + "\n" + row
    if len(managers) != 1:
        raise ValueError("发现多份 mcp-manager 配置，请核对生效的 desktop profile")
    manager = managers[0]
    config = fields(manager).get("config")
    servers = fields(config).get("servers") if config else None
    if servers is None:
        if remove:
            return text
        parent = config or manager
        value = {"classpage": registration}
        key = "servers" if config else "config"
        if not config:
            value = {"servers": value}
        return insert_mapping(text, parent, key, json.dumps(value, ensure_ascii=False))
    item = fields(servers).get("classpage")
    loader = yaml.SafeLoader("")
    try:
        entry = loader.construct_document(item) if item else None
    finally:
        loader.dispose()
    action = entry_action(entry, remove, launch)
    if action == "keep":
        return text
    if action == "add":
        return insert_mapping(text, servers, "classpage", spec)
    pairs = servers.value
    n = next(i for i, (k, _) in enumerate(pairs) if k.value == "classpage")
    k, v = pairs[n]
    if len(pairs) == 1:
        return text[:servers.start_mark.index] + "{}\n" + text[servers.end_mark.index:]
    if servers.flow_style:
        start = k.start_mark.index if n+1<len(pairs) else pairs[n-1][1].end_mark.index
        end = pairs[n+1][0].start_mark.index if n+1<len(pairs) else v.end_mark.index
    else:
        start = k.start_mark.index-k.start_mark.column
        end = v.end_mark.index
        if n+1<len(pairs):
            end = pairs[n+1][0].start_mark.index-pairs[n+1][0].start_mark.column
        elif v.end_mark.column and not text[end:].startswith("\n"):
            return text[:start]+text[end-v.end_mark.column:]
    return text[:start] + text[end:]


def insert_mapping(text, node, key, value):
    fields(node)
    pos = node.start_mark.index
    if node.flow_style:
        return text[:pos+1] + key + ": " + value + (", " if node.value else "") + text[pos+1:]
    return text[:pos] + key + ": " + value + "\n" + " "*node.start_mark.column + text[pos:]


def profile(host):
    home = Path.home()
    if host == "claude":
        path, edit = claude_config(), claude
    else:
        path, edit = {
            "codex": (Path(os.environ.get("CODEX_HOME") or home/".codex")/"config.toml", codex),
            "dsh": (Path(os.environ.get("DSH_HOME") or home/".dsh")/"profiles/desktop/cordis.patch.yml", dsh),
            "workbuddy": (home/".workbuddy/mcp.json", workbuddy)
        }[host]
    receipt = Path(os.environ["LOCALAPPDATA"])/"ClasspageStudio"/("setup-"+host+".json")
    return path, edit, receipt


def matches(entry, spec):
    return (isinstance(entry, dict) and all(entry.get(k)==v for k,v in spec.items())
            and entry.get("transport","stdio")=="stdio" and entry.get("type","stdio")=="stdio"
            and entry.get("enabled",True) is True and entry.get("disabled",False) is False
            and not set(entry)-({"type","transport","command","args","enabled","disabled"} | set(spec)))


def launch_spec(host, command, key=None):
    if command==SPEC["command"]:
        spec=SPEC
    else:
        binary=Path(command)
        if not binary.is_absolute() or binary.parts[-2:]!=("runtime","python.exe"):
            raise ValueError("旧版服务路径无法确认，请先核对配置")
        spec=dict(command=command,args=["-B","-X","utf8",str(binary.parents[1]/"setup/service.py")])
    if key is None:
        return spec
    if not re.fullmatch("[0-9a-f]{32}",key):
        raise ValueError("可页登记信息损坏")
    return dict(spec,args=[*spec["args"],"--managed",host,key])


def profile_entries(host,text):
    if host=="codex":
        servers=tomllib.loads(text).get("mcp_servers",{})
        if not isinstance(servers,dict):
            raise ValueError("Codex 的 mcp_servers 必须为配置表")
        return servers,None
    if host=="dsh":
        # Validate mapping keys before modifying a receipt-owned entry.
        root=yaml.compose(text)
        for node in root.value if isinstance(root,yaml.SequenceNode) else ():
            data=fields(node)
            if getattr(data.get("id"),"value","")=="mcp-manager" and "config" in data:
                servers=fields(data["config"]).get("servers")
                if servers:
                    entry=fields(servers).get("classpage")
                    if entry:fields(entry)
        rows=yaml.safe_load(text) or []
        managers=[r for r in rows if r.get("id")=="mcp-manager"]
        if len(managers)>1:
            raise ValueError("发现多个 MCP 管理器")
        plugins=[i for row in rows for i in row.get("insert",[]) if isinstance(i,dict)
                 and i.get("id")=="keye-session-delivery"]
        if len(plugins)>1:
            raise ValueError("存在重复的可页通知插件，请在 Harness 中核对")
        return (managers[0].get("config",{}).get("servers",{}) if managers else {}), (plugins or [None])[0]
    def unique(pairs):
        if len(dict(pairs))!=len(pairs):
            raise ValueError("配置包含重复键，请先核对")
        return dict(pairs)
    data=json.loads(text,object_pairs_hook=unique) if text.strip() else {}
    return data.get("mcpServers",{}),None


def registration(host,path,text,ownership):
    servers,plugin=profile_entries(host,text)
    entry=servers.get("classpage")
    if "classpage" in servers and not isinstance(entry,dict):
        raise ValueError("现有 classpage 配置格式不正确")
    old=None
    if ownership and Path(ownership["path"])==path:
        recorded=launch_spec(host,ownership["command"],ownership.get("key"))
        if host=="codex" and ownership.get("receiveTimeout")==660:
            recorded=dict(recorded,tool_timeout_sec=660)
        if matches(entry,recorded):
            old=recorded
    if old:
        state="managed" if old["command"]==SPEC["command"] else "stale"
    elif entry is not None:
        state="external" if matches(entry,SPEC) else "conflict"
    else:
        state="absent"
    return state,old,plugin


def tools_event(key, *, publish=False):
    """Local process-lifetime hint only. Pairing still needs a valid one-use code."""
    if os.name!="nt" or not isinstance(key,str) or not re.fullmatch("[0-9a-f]{32}",key):
        return None
    import ctypes
    import hashlib
    from ctypes import wintypes as w
    name="Local\\KeyeTools-"+hashlib.sha256(key.encode("ascii")).hexdigest()
    system=ctypes.WinDLL("kernel32")
    if publish:
        system.CreateEventW.restype=w.HANDLE
        system.CreateEventW.argtypes=(w.LPVOID,w.BOOL,w.BOOL,w.LPCWSTR)
        # Held by the dedicated stdio process. Windows closes it on exit.
        return system.CreateEventW(None,True,True,name)
    system.OpenEventW.restype=w.HANDLE
    system.OpenEventW.argtypes=(w.DWORD,w.BOOL,w.LPCWSTR)
    event=system.OpenEventW(0x00100000,False,name)
    if event:
        system.CloseHandle.argtypes=(w.HANDLE,)
        system.CloseHandle(event)
    return bool(event)

def mark_workbuddy_loaded(key):
    """Record one genuine tools/list for this registration, even after idle exit."""
    _,_,receipt=profile("workbuddy")
    try:
        raw=receipt.read_bytes()
        owner=json.loads(raw)
        if (key and owner.get("key")==key and owner.get("awaitTools") is True
                and owner.get("command")==SPEC["command"]):
            del owner["awaitTools"]
            atomic(receipt,json.dumps(owner).encode(),raw)
    except (OSError,ValueError,AttributeError):
        # A replaced/removed receipt must never be recreated by an old worker.
        return


def inspect_host(host):
    path,_,receipt=profile(host)
    text=path.read_text("utf-8-sig") if path.exists() else ""
    owner=json.loads(receipt.read_bytes()) if receipt.is_file() else {}
    state,old,plugin=registration(host,path,text,owner)
    own_plugin=bool(plugin and plugin.get("name")==str(APP/"app/dsh_wake.cjs"))
    result=dict(state=state,delivery=own_plugin,managed=bool(old or own_plugin))
    if state=="managed" and host in ("workbuddy","claude"):
        result["toolsLoaded"]=tools_event(owner.get("key"))
        if host=="workbuddy" and owner.get("key"):
            import hashlib
            result["registrationId"]=hashlib.sha256(owner["key"].encode("utf8")).hexdigest()
            result["awaitTools"]=owner.get("awaitTools") is True and not result["toolsLoaded"]
    return result


def configure(host, remove, refresh=False, *, track=False, upgrade=False, delivery=False, extended=False):
    path,edit,receipt=profile(host)
    pending = receipt.with_name("verify-" + host + ".json")
    if refresh:
        # Retire old verification requests without probing other MCPs.
        if pending.is_file() and json.loads(pending.read_bytes()).get("path")==str(path):
            pending.unlink(missing_ok=True)
        return
    previous_receipt=receipt.read_bytes() if receipt.is_file() else None
    ownership=json.loads(previous_receipt) if previous_receipt else {}
    if upgrade and not ownership:
        return
    if ownership and Path(ownership["path"])!=path:
        raise ValueError("用户配置位置已变更，请先核对原配置")
    raw = path.read_bytes() if path.exists() else None
    text = (raw or b"").decode("utf-8-sig")
    plain = text.replace("\r\n", "\n")
    state,old,plugin=registration(host,path,plain,ownership)
    if upgrade and not old:
        if state=="absent":
            receipt.unlink(missing_ok=True)
            return
        raise ValueError("原服务已被修改，未自动覆盖")
    if remove and ownership and not old and state in ("external","conflict"):
        raise ValueError("服务已被修改，保留原配置，请在客户端核对")
    key=None
    changed=plain
    if not remove and state=="conflict":
        raise ValueError("现有 classpage 非可页管理，请先在客户端核对")
    if not remove and state!="external":
        if track:
            key=(ownership.get("key") if state=="managed" else None) or uuid.uuid4().hex
        desired=launch_spec(host,SPEC["command"],key)
        # Only an explicit Connect action opts a receipt-owned Codex entry into
        # longer waits. A plain installation or upgrade keeps existing settings.
        if host=="codex" and key and (extended or ownership.get("receiveTimeout")==660):
            desired=dict(desired,tool_timeout_sec=660)
    else:
        desired=None
    if old and old!=desired:
        changed=edit(changed,True,old)
        if host=="codex":
            # The legacy writer appended a separate blank line before its table.
            # Only trim that separator for an exact, owned, trailing registration.
            prefix,sep,body=plain.rpartition(HEAD+"\n")
            suffix="".join(f"{k} = {json.dumps(v,ensure_ascii=False)}\n" for k,v in old.items())
            if sep and body==suffix and changed==prefix:
                if not ownership.get("key") and prefix.endswith("\n\n"):
                    changed=prefix[:-2] + ("\n" if prefix[:-2] else "")
                elif ownership.get("addedSeparator") and prefix.endswith("\n"):
                    changed=prefix[:-1]
    added_separator=host=="codex" and desired and old!=desired and changed and not changed.endswith("\n")
    if desired and old!=desired:
        changed=edit(changed,False,desired)
    if host=="dsh" and (delivery or (old and plugin)):
        home=Path(os.environ.get("CLASSPAGE_STUDIO_HOME") or Path(os.environ["LOCALAPPDATA"])/"ClasspageStudio")
        prior=Path(old["command"]).parents[1] if old else APP
        changed=delivery_text(changed,(home/"studio.sqlite").resolve(),remove,prior)
    if host=="dsh" and remove and old and ownership.get("createdManager"):
        rows=yaml.safe_load(changed) or []
        empty={"id":"mcp-manager","config":{"servers":{}}}
        if empty in rows:
            i=rows.index(empty)
            node=yaml.compose(changed).value[i]
            lines=changed.splitlines(keepends=True)
            first=node.start_mark.line
            last=node.end_mark.line
            if lines[first].startswith("- id: mcp-manager") and not any("#" in line for line in lines[first:last]):
                proposed="".join(lines[:first]+lines[last:])
                if (yaml.safe_load(proposed) or [])==rows[:i]+rows[i+1:]:
                    changed=proposed
    servers,_=profile_entries(host,changed)
    before,_=profile_entries(host,plain)
    if (desired and not matches(servers.get("classpage"),desired)
          or (remove and old and "classpage" in servers)
          or {k:v for k,v in before.items() if k!="classpage"}!={k:v for k,v in servers.items() if k!="classpage"}):
        raise ValueError("服务登记回读校验失败")
    if host=="dsh" and not remove and any(r.get("disabled") for r in (yaml.safe_load(changed) or []) if r.get("id")=="mcp-manager"):
        raise ValueError("请先在 Harness 中启用 MCP 管理器")
    if changed==plain:
        if remove:
            pending.unlink(missing_ok=True)
            receipt.unlink(missing_ok=True)
        return
    if raw and b"\r\n" in raw:
        changed = changed.replace("\n", "\r\n")
    enc = "utf-8-sig" if raw and raw.startswith(codecs.BOM_UTF8) else "utf8"
    record=not remove and state!="external"
    if record:
        item={"path":str(path),"command":SPEC["command"]}
        if key:item["key"]=key
        # Existing registrations stay usable when WorkBuddy unloads an idle tool.
        if host=="workbuddy" and key and (state!="managed" or ownership.get("awaitTools")):
            item["awaitTools"]=True
        if host=="codex" and desired.get("tool_timeout_sec")==660:
            item["receiveTimeout"]=660
        if added_separator:item["addedSeparator"]=True
        if host=="dsh" and (ownership.get("createdManager") or
                not any(r.get("id")=="mcp-manager" for r in (yaml.safe_load(plain) or []))):
            item["createdManager"]=True
        recorded=json.dumps(item).encode()
        atomic(receipt, recorded, previous_receipt)
    try:
        atomic(path, changed.encode(enc), raw)
    except (OSError, ValueError):
        if record and receipt.read_bytes() == recorded:
            if previous_receipt is None:
                receipt.unlink()
            else:
                atomic(receipt, previous_receipt, recorded)
        raise
    if remove:
        pending.unlink(missing_ok=True)
        receipt.unlink(missing_ok=True)


def dsh_delivery(database, remove=False):
    path=profile("dsh")[0]
    raw=path.read_bytes() if path.exists() else None
    text=(raw or b"").decode("utf-8-sig")
    new=delivery_text(text,database,remove,APP)
    if new!=text:
        atomic(path,new.encode("utf-8-sig" if raw and raw.startswith(codecs.BOM_UTF8) else "utf8"),raw)


def delivery_text(text,database,remove,prior):
    module=APP/"app/dsh_wake.cjs"
    if not remove and not module.is_file():
        raise ValueError("可页安装缺少 DSH 投递插件")
    rows = yaml.safe_load(text) or []
    if not isinstance(rows, list):
        raise ValueError("DSH desktop profile 不是补丁列表")
    for index,row in enumerate(rows):
        additions = row.get("insert") if isinstance(row,dict) else None
        for item in additions if isinstance(additions,list) else []:
            if not isinstance(item,dict) or item.get("id")!="keye-session-delivery":
                continue
            config=item.get("config",{})
            if item.get("name") not in {str(module),str(prior/"app/dsh_wake.cjs")}:
                if remove:return text
                raise ValueError("已有 DSH 投递插件使用其他路径")
            if (set(item)!={"id","name","config"} or set(config)!={"database","route"}
                    or not re.fullmatch(r"[0-9a-f]{32}",config.get("route",""))
                    or (not remove and config.get("database")!=str(database))):
                raise ValueError("已有 DSH 投递插件已修改或使用其他资料库")
            if not remove and item.get("name")==str(module):return text
            # Remove our own standalone patch without reserializing the rest of the user's YAML.
            if set(row)!={"insert"} or len(additions)!=1:raise ValueError("DSH 投递项已合并，请手动核对")
            lines=text.splitlines(keepends=True)
            node=yaml.compose(text).value[index]
            start=node.start_mark.line
            if not lines[start].lstrip().startswith("- insert:"):raise ValueError("DSH 投递项格式已改变")
            # DSH can expand our original one-line JSON insert into block YAML.
            # Block end markers can include unrelated blank lines and comments.
            def content_end(n):
                if isinstance(n,yaml.ScalarNode) or n.flow_style:
                    return n.end_mark.index
                children=(c for entry in n.value for c in (entry if isinstance(entry,tuple) else (entry,)))
                return max((content_end(child) for child in children),default=n.start_mark.index)
            end=len(text[:content_end(node)].rstrip())
            line_end=text.find("\n",end)
            new="".join(lines[:start])+text[(line_end+1 if line_end>=0 else len(text)):]
            if (yaml.safe_load(new) or [])!=rows[:index]+rows[index+1:]:
                raise ValueError("DSH 投递配置无法无损移除")
            if remove:return new
            item["name"]=str(module)
            return new.rstrip()+"\n- insert: "+json.dumps([item],ensure_ascii=False)+"\n"
    if remove:return text
    item=dict(id="keye-session-delivery", name=str(module), config=dict(database=str(database),route=uuid.uuid4().hex))
    addition="- insert: "+json.dumps([item],ensure_ascii=False)+"\n"
    root=yaml.compose(text)
    if root is not None and root.flow_style and not rows:
        new=text[:root.start_mark.index]+addition+text[root.end_mark.index:]
    else:
        new=text.rstrip()+"\n"+addition
    if yaml.safe_load(new)!=rows+[{"insert":[item]}]:
        raise ValueError("DSH 投递配置无法无损合并")
    return new.replace("\r\n","\n").replace("\n","\r\n") if "\r\n" in text else new


def disconnect_host(host):
    if not inspect_host(host)["managed"]:
        raise ValueError("没有可页管理的独立服务，未更改其他配置")
    import sqlite3
    from contextlib import closing
    sys.path.insert(0,str(APP/"app"))
    import session_link
    label={"dsh":"DSH","workbuddy":"WorkBuddy","claude":"Claude Code","codex":"Codex"}[host]
    home=Path(os.environ.get("CLASSPAGE_STUDIO_HOME") or Path(os.environ["LOCALAPPDATA"])/"ClasspageStudio")
    dbfile=home/"studio.sqlite"
    if not dbfile.is_file():
        configure(host,True,delivery=True)
        return 0
    with closing(sqlite3.connect(dbfile,timeout=5)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        # The activity and inbox code consumes named fields, as in Store.db().
        db.row_factory=sqlite3.Row
        count=session_link.revoke_host(db,label)
        configure(host,True,delivery=True)
        return count


def reload_codex():
    """Best effort only. Attach to an existing local Codex server, never start one."""
    if not (APP/"app/codex_wake.cjs").is_file():
        return False
    try:
        import codex_notify
        return codex_notify.invoke("reload", "") == "reloaded"
    except (ImportError,OSError,ValueError):
        return False


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("operation", choices=["install", "remove", "refresh","connect","status","inspect","disconnect","upgrade"])
    parser.add_argument("--ui", action="store_true")
    parser.add_argument("hosts", nargs="+", choices=["codex","dsh","workbuddy","claude"])
    args = parser.parse_args()
    failures = []
    for host in args.hosts:
        try:
            if args.operation=="status":
                if host=="workbuddy":
                    print(registered_workbuddy())
                else:
                    state=inspect_host(host)["state"]
                    if state in ("external","managed"):
                        print("classpage")
                    else:
                        raise ValueError(host+" 尚未登记可用的可页服务")
                continue
            if args.operation=="inspect":
                print(json.dumps(inspect_host(host)))
                continue
            if args.operation=="disconnect":
                print(disconnect_host(host))
                if host=="codex":
                    reload_codex()
                continue
            if args.operation=="remove":
                receipt=profile(host)[2]
                if receipt.is_file() and json.loads(receipt.read_bytes()).get("command")!=SPEC["command"]:
                    continue  # An older uninstaller must not remove a newer installation.
            marker=profile(host)[2] if host=="codex" else None
            before=marker.read_bytes() if marker and marker.exists() else None
            configure(host, args.operation=="remove", args.operation=="refresh",
                      track=True,upgrade=args.operation=="upgrade",
                      extended=host=="codex" and args.operation=="connect",
                      delivery=host=="dsh" and args.operation in ("connect","install","remove"))
            if host in ("claude","dsh") and args.operation=="connect":
                if inspect_host(host)["state"] not in ("external","managed"):
                    raise ValueError("未找到可用的 classpage 登记")
                print("classpage")
            if host=="workbuddy" and args.operation=="connect":
                print(registered_workbuddy())
            if host=="codex":
                after=marker.read_bytes() if marker.exists() else None
                reloaded=False
                if before!=after or (args.operation=="connect" and after):
                    reloaded=reload_codex()
                if args.operation=="connect":
                    state=inspect_host(host)["state"]
                    if state not in ("external","managed"):
                        raise ValueError("Codex 未成功登记可页服务")
                    print("reload" if args.ui and before!=after and not reloaded else "classpage")
        except (OSError, ValueError, yaml.YAMLError, TypeError, AttributeError, KeyError) as exc:
            failures.append(host + ": " + (str(exc) if type(exc) is ValueError else type(exc).__name__))
    if failures:
        if args.operation in ("status","inspect"):
            sys.exit(1)
        print("\n".join(failures))
        log = Path(os.environ["LOCALAPPDATA"])/"ClasspageStudio/agent-setup-error.txt"
        log.parent.mkdir(parents=True, exist_ok=True)
        log.write_text("\n".join(failures), encoding="utf8")
        sys.exit(1)
