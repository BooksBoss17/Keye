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
import tomllib
import uuid

# The embedded interpreter uses an isolated ._pth file.
sys.path.insert(0, str(Path(__file__).resolve().parent))
import yaml

APP = Path(__file__).resolve().parent.parent
SPEC = {"command": str(APP / "runtime/python.exe"),
        "args": ["-B", "-X", "utf8", str(APP / "setup/service.py")]}
DSH_SPEC = {"transport": "stdio", **SPEC, "enabled": True}
HEAD = "[mcp_servers.classpage]"


def atomic(path, data, previous):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as file:
        temp = Path(file.name)
        file.write(data)
    try:
        if (path.read_bytes() if path.exists() else None) != previous:
            raise ValueError("配置文件同时被修改，请重新运行安装程序")
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


def entry_action(entry, remove):
    if entry is None:
        return "keep" if remove else "add"
    if isinstance(entry, dict) and all(entry.get(k) == v for k, v in SPEC.items()):
        return "remove" if remove else "keep"
    if remove:
        return "keep"
    raise ValueError("现有 classpage 指向另一项服务，请先在宿主中核对该项")


def codex(text, remove):
    original = tomllib.loads(text)
    servers = original.get("mcp_servers", {})
    action = entry_action(servers.get("classpage"), remove)
    if action == "keep":
        return text
    if action == "add":
        output = text.rstrip("\n") + "\n\n" + HEAD + "\n" + "".join(
            f"{k} = {json.dumps(v, ensure_ascii=False)}\n" for k, v in SPEC.items())
    else:
        match = re.search(r"(?m)^\[mcp_servers\.classpage\][^\n]*\n", text)
        if not match:
            raise ValueError("classpage 登记格式发生变化，请在 Codex 设置中移除")
        next_table = re.search(r"(?m)^\s*\[", text[match.end():])
        end = match.end() + next_table.start() if next_table else len(text)
        output = text[:match.start()] + text[end:]
    parsed = tomllib.loads(output)
    expected = dict(servers)
    if remove:
        expected.pop("classpage")
    else:
        expected["classpage"] = SPEC
    if parsed.get("mcp_servers", {}) != expected:
        raise ValueError("Codex 配置合并校验失败")
    return output


def workbuddy(text, remove):
    conf = json.loads(text) if text.strip() else {}
    servers = conf.setdefault("mcpServers", {})
    action = entry_action(servers.get("classpage"), remove)
    if action == "keep":
        return text
    if remove:
        del servers["classpage"]
    else:
        servers["classpage"] = SPEC
    return json.dumps(conf, ensure_ascii=False, indent=2) + "\n"


def registered_workbuddy():
    path = Path.home() / ".workbuddy/mcp.json"
    if path.is_file():
        servers = json.loads(path.read_text("utf-8-sig")).get("mcpServers", {})
        direct = servers.get("classpage")
        if isinstance(direct, dict) and all(direct.get(k) == v for k, v in SPEC.items()):
            if Path(SPEC["command"]).is_file() and Path(SPEC["args"][-1]).is_file():
                return "classpage"
        if education_ready(servers.get("education-knowledge-base")):
            return "education-knowledge-base"
    raise ValueError("WorkBuddy 尚未登记可用的可页服务")


def fields(node):
    if not isinstance(node, yaml.MappingNode):
        raise ValueError("DSH profile 的映射格式无法识别")
    data = {k.value: v for k, v in node.value}
    if len(data) != len(node.value):
        raise ValueError("DSH profile 存在重复键")
    return data


def dsh(text, remove):
    node = yaml.compose(text)
    if node is not None and not isinstance(node, yaml.SequenceNode):
        raise ValueError("DSH desktop profile 应当是补丁列表")
    rows = [] if node is None else node.value
    managers = [r for r in rows if getattr(fields(r).get("id"), "value", None) == "mcp-manager"]
    spec = json.dumps(DSH_SPEC, ensure_ascii=False)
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
        value = {"classpage": DSH_SPEC}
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
    action = entry_action(entry, remove)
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


def dsh_education_node(text):
    root = yaml.compose(text)
    for row in root.value if isinstance(root, yaml.SequenceNode) else ():
        data = fields(row)
        if getattr(data.get("id"), "value", "") != "mcp-manager":
            continue
        if getattr(data.get("disabled"), "value", "false").lower() != "false":
            return None
        config = data.get("config")
        servers = fields(config).get("servers") if config else None
        return fields(servers).get("education-knowledge-base") if servers else None
    return None


def education_entry(host, text):
    name = "education-knowledge-base"
    if host == "codex":
        return tomllib.loads(text).get("mcp_servers", {}).get(name)
    if host == "workbuddy":
        return (json.loads(text) if text.strip() else {}).get("mcpServers", {}).get(name)
    node = dsh_education_node(text)
    if node is not None:
        loader = yaml.SafeLoader("")
        try:
            return loader.construct_document(node)
        finally:
            loader.dispose()
    return None


def education_ready(entry):
    # Only the local Education launcher is probed. Custom transports, tool filters
    # and environment overrides stay under the user's host configuration.
    if not isinstance(entry, dict) or set(entry) - {"command", "args", "enabled", "disabled", "type", "transport"}:
        return False
    if entry.get("enabled", True) is not True or entry.get("disabled", False) is not False:
        return False
    if any(entry.get(key, "stdio") != "stdio" for key in ("transport", "type")):
        return False
    if not isinstance(entry.get("command"), str):
        return False
    python = Path(entry["command"])
    args = entry.get("args", [])
    if not python.is_absolute() or python.name.lower() != "python.exe" or not isinstance(args, list):
        return False
    if not all(isinstance(arg, str) for arg in args):
        return False
    script = next((i for i, arg in enumerate(args) if Path(arg).name.lower() == "launch.py"), None)
    if script is None or args[:script] not in ([], ["-I"], ["-I", "-X", "utf8"], ["-B", "-X", "utf8"]):
        return False
    launcher = Path(args[script])
    if not launcher.is_absolute():
        return False
    core = launcher.parent
    if core.parts[-2:] != ("TOOLS", "education_mcp"):
        return False
    options = args[script + 1:]
    if len(options) % 2 or any(x not in {"--workspace", "--mcp-root", "--input-root", "--runtime-python"} for x in options[::2]):
        return False
    metadata = core.parent / "slide_studio/plugin/tools.json"
    try:
        expected = {t["name"] for t in json.loads(metadata.read_bytes())}
        if len(expected) != 14 or "studio_session_reply" not in expected:
            return False
        calls = [("initialize", {"protocolVersion": "2025-11-25", "capabilities": {}, "clientInfo": {"name": "studio-setup", "version": "1.2"}}),
                 ("tools/list", {}), ("tools/call", {"name": "studio_catalog", "arguments": {"section": "transitions"}})]
        payload = "".join(json.dumps(dict(jsonrpc="2.0", id=i, method=m, params=p)) + "\n" for i, (m, p) in enumerate(calls))
        proc = subprocess.run([str(python), *args], input=payload.encode(), stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL, timeout=20, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        responses = {row["id"]: row["result"] for row in map(json.loads, proc.stdout.splitlines())}
        return (proc.returncode == 0 and expected <= {t["name"] for t in responses[1]["tools"]}
                and not responses[2].get("isError") and bool(responses[2]["content"]))
    except (OSError, ValueError, KeyError, TypeError, subprocess.TimeoutExpired):
        return False


def configure(host, remove, refresh=False):
    home = Path.home()
    path, edit = {
        "codex": (Path(os.environ.get("CODEX_HOME") or home/".codex")/"config.toml", codex),
        "dsh": (Path(os.environ.get("DSH_HOME") or home/".dsh")/"profiles/desktop/cordis.patch.yml", dsh),
        "workbuddy": (home/".workbuddy/mcp.json", workbuddy)
    }[host]
    receipt = Path(os.environ["LOCALAPPDATA"])/"ClasspageStudio"/("setup-"+host+".json")
    pending = receipt.with_name("verify-" + host + ".json")
    if refresh and (not pending.is_file() or json.loads(pending.read_bytes()).get("path") != str(path)):
        return
    ownership = json.loads(receipt.read_bytes()) if receipt.exists() else {}
    if remove:
        pending.unlink(missing_ok=True)
        if ownership.get("command") != SPEC["command"]:
            return
        path = Path(ownership["path"])
    raw = path.read_bytes() if path.exists() else None
    text = (raw or b"").decode("utf-8-sig")
    plain = text.replace("\r\n", "\n")
    preserve = False
    if not remove:
        entry = education_entry(host, plain)
        if education_ready(entry):
            preserve = ownership.get("command") != SPEC["command"] or Path(ownership.get("path", "")) != path
            remove = True
        elif refresh:
            return
        elif isinstance(entry, dict) and isinstance(entry.get("args"), list) and any(
            isinstance(arg, str) and Path(arg).parts[-3:] == ("TOOLS", "education_mcp", "launch.py")
            and (Path(arg).parents[1] / "slide_studio/plugin/tools.json").is_file()
            for arg in entry.get("args", [])
        ):
            atomic(pending, json.dumps({"path": str(path)}).encode(), pending.read_bytes() if pending.exists() else None)
    changed = plain if preserve else edit(plain, remove)
    if changed == plain:
        if remove:
            pending.unlink(missing_ok=True)
        if remove and not preserve:
            receipt.unlink(missing_ok=True)
        return
    if not preserve and edit(changed, remove) != changed:
        raise ValueError("配置回读校验失败")
    if raw and b"\r\n" in raw:
        changed = changed.replace("\n", "\r\n")
    enc = "utf-8-sig" if raw and raw.startswith(codecs.BOM_UTF8) else "utf8"
    if not remove:
        recorded = json.dumps({"path":str(path),"command":SPEC["command"]}).encode()
        atomic(receipt, recorded, receipt.read_bytes() if receipt.exists() else None)
    atomic(path, changed.encode(enc), raw)
    if remove:
        pending.unlink(missing_ok=True)
    if remove and not preserve:
        receipt.unlink(missing_ok=True)


def dsh_delivery(database, remove=False):
    """Add only the verified-session delivery plugin to the user's desktop overlay."""
    module = APP / "app/dsh_wake.cjs"
    if not remove and not module.is_file():
        raise ValueError("可页安装缺少 DSH 投递插件")
    path = Path(os.environ.get("DSH_HOME") or Path.home()/".dsh")/"profiles/desktop/cordis.patch.yml"
    raw = path.read_bytes() if path.exists() else None
    text = (raw or b"").decode("utf-8-sig")
    rows = yaml.safe_load(text) or []
    if not isinstance(rows, list):
        raise ValueError("DSH desktop profile 不是补丁列表")
    for index,row in enumerate(rows):
        additions = row.get("insert") if isinstance(row,dict) else None
        for item in additions if isinstance(additions,list) else []:
            if not isinstance(item,dict) or item.get("id")!="keye-session-delivery":
                continue
            config=item.get("config",{})
            if remove and item.get("name")!=str(module): return
            if (item.get("name")!=str(module) or (not remove and config.get("database")!=str(database))
                    or not re.fullmatch(r"[0-9a-f]{32}",config.get("route",""))):
                raise ValueError("已有 DSH 投递插件使用其他路径或资料库")
            if not remove:return
            # Remove our own standalone patch without reserializing the rest of the user's YAML.
            if set(row)!={"insert"} or len(additions)!=1:return
            lines=text.splitlines(keepends=True)
            node=yaml.compose(text).value[index]
            start=node.start_mark.line
            if not lines[start].lstrip().startswith("- insert:"):return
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
            atomic(path,new.encode("utf-8-sig" if raw.startswith(codecs.BOM_UTF8) else "utf8"),raw)
            return
    if remove:return
    item=dict(id="keye-session-delivery", name=str(module), config=dict(database=str(database),route=uuid.uuid4().hex))
    addition="- insert: "+json.dumps([item],ensure_ascii=False)+"\n"
    root=yaml.compose(text)
    if root is not None and root.flow_style and not rows:
        new=text[:root.start_mark.index]+addition+text[root.end_mark.index:]
    else:
        new=text.rstrip()+"\n"+addition
    if yaml.safe_load(new)!=rows+[{"insert":[item]}]:
        raise ValueError("DSH 投递配置无法无损合并")
    if raw and b"\r\n" in raw:new=new.replace("\r\n","\n").replace("\n","\r\n")
    atomic(path,new.encode("utf-8-sig" if raw and raw.startswith(codecs.BOM_UTF8) else "utf8"),raw)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("operation", choices=["install", "remove", "refresh","connect","status"])
    parser.add_argument("hosts", nargs="+", choices=["codex","dsh","workbuddy"])
    args = parser.parse_args()
    failures = []
    for host in args.hosts:
        try:
            if args.operation=="status":
                if host!="workbuddy":
                    raise ValueError("此状态查询只适用于 WorkBuddy")
                print(registered_workbuddy())
                continue
            configure(host, args.operation == "remove", args.operation == "refresh")
            if host=="workbuddy" and args.operation=="connect":
                print(registered_workbuddy())
            if args.operation in ("connect","remove") and host=="dsh":
                home=Path(os.environ.get("CLASSPAGE_STUDIO_HOME") or Path(os.environ["LOCALAPPDATA"])/"ClasspageStudio")
                dsh_delivery((home/"studio.sqlite").resolve(),remove=args.operation=="remove")
        except (OSError, ValueError, yaml.YAMLError, TypeError, AttributeError) as exc:
            failures.append(host + ": " + (str(exc) if type(exc) is ValueError else type(exc).__name__))
    if failures:
        if args.operation=="status":
            sys.exit(1)
        log = Path(os.environ["LOCALAPPDATA"])/"ClasspageStudio/agent-setup-error.txt"
        log.parent.mkdir(parents=True, exist_ok=True)
        log.write_text("\n".join(failures), encoding="utf8")
        sys.exit(1)
