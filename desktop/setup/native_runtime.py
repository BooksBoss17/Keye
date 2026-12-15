"""Assemble the verified, offline-ready Windows ACP runtime from published inputs."""
import hashlib
import io
import json
import os
from pathlib import Path
import sys
import tarfile
import tempfile
import time
import urllib.request
import zipfile


def digest(data):
    return hashlib.sha256(data).hexdigest()


def fetch(spec, cache):
    path = cache / spec["file"]
    if path.is_file():
        data = path.read_bytes()
    else:
        for attempt in range(3):
            try:
                with urllib.request.urlopen(spec["url"], timeout=90) as response:
                    data = response.read()
                break
            except OSError:
                if attempt == 2:
                    raise
                time.sleep(2 ** attempt)
        if digest(data) != spec["archive_sha256"]:
            raise ValueError("Download failed integrity check: " + path.name)
        with tempfile.NamedTemporaryFile(dir=cache, delete=False) as temp:
            temp.write(data)
        os.replace(temp.name, path)
    if digest(data) != spec["archive_sha256"]:
        raise ValueError("Cache integrity check failed: " + path.name)
    if spec["member"]:
        with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as package:
            item = package.getmember(spec["member"])
            if not item.isfile():
                raise ValueError("Expected a regular file: " + item.name)
            data = package.extractfile(item).read()
    if digest(data) != spec["sha256"]:
        raise ValueError("Platform file mismatch: " + spec["path"])
    return data


PLUGIN_HASH = "57b6aecf1f2be745af47ae56e1f88a24550ee64d04971e8c429e25ca36a25760"
ACP_HASH = "724a2e3858eb7c89be61f83e2f93d746e8174e5a0304f8501f6ba9d815281289"

def install_loop(target):
    """Complete the scoped ACP runtime with the pinned MIT agent plugins."""
    setup=Path(__file__).parent
    plugins=setup/"dsh_plugins"
    source=(plugins/"manifest.json").read_bytes()
    if hashlib.sha256(source).hexdigest()!=PLUGIN_HASH:
        raise ValueError("Unrecognized DSH plugin manifest")
    libs=target/"node_modules/@deepseek-ai"
    manifest=target/"PACKAGES.json"
    inventory=json.loads(manifest.read_bytes())
    notices=(target/"THIRD_PARTY.txt").read_bytes()
    for name,digest in json.loads(source).items():
        data=(plugins/name).read_bytes()
        if hashlib.sha256(data).hexdigest()!=digest:
            raise ValueError("DSH module drift: "+name)
        path=libs/name
        if path.exists():raise FileExistsError(name)
        path.parent.mkdir(exist_ok=True,parents=True)
        path.write_bytes(data)
        if path.name=="package.json":
            meta=json.loads(data)
            inventory["node_modules/"+meta["name"]]=[meta[k] for k in ("name","version","license")]
            notices+=("\n"+meta["name"]+" "+meta["version"]+"  MIT\n").encode()
        if path.name=="LICENSE":notices+=data+b"\n"
    # Keep the ACP SDK, dispatcher, persistence, command and compaction logic upstream.
    acp=libs/"dsh-acp/lib/index.js"
    if hashlib.sha256(acp.read_bytes()).hexdigest()!=ACP_HASH:
        raise ValueError("Unexpected ACP module")
    content=acp.read_text(encoding="utf8")
    a="async function composeAgent(agentCtx, options) {"
    b='if (this.inflight !== void 0) throw invalidParams$1("a prompt is already in flight for this session");'
    if content.count(a)!=1 or content.count(b)!=1:raise ValueError("ACP integration points changed")
    content='import {mountKeye,runKeyeCommand,settleKeyeGoal} from "./keye.mjs";\n'+content.replace(a,a+"\n\tawait mountKeye(agentCtx);")
    content=content.replace(b,b+'\n\t\tif(params.prompt.length===1 && params.prompt[0].type==="text" && params.prompt[0].text==="/compact") return runKeyeCommand(this.ctx,this.agent,"/compact",requestSignal);')
    point='this.settleAfterQuiescence(inflight);\n\t\t\treturn { stopReason: await completion.promise };'
    if content.count(point)!=1:raise ValueError("ACP goal handoff changed")
    content=content.replace(point,'''this.settleAfterQuiescence(inflight);
            const stopReason=await completion.promise;
            if(stopReason==="end_turn")await settleKeyeGoal(this.ctx,this.agent,requestSignal);
            return {stopReason};''')
    acp.write_bytes(content.encode("utf8"))
    (acp.parent/"keye.mjs").write_bytes((setup/"keye_acp.mjs").read_bytes())
    manifest.write_bytes((json.dumps(inventory,ensure_ascii=False,indent=1)+"\n").encode())
    (target/"THIRD_PARTY.txt").write_bytes(notices+b"\nKeye ACP bindings for scoped skills, questions and manual compaction.\n")


def install_imaging(target, cache, packages, write):
    inventory = json.loads((target / "PACKAGES.json").read_bytes())
    notices = (target / "THIRD_PARTY.txt").read_bytes()
    for spec in packages:
        data = fetch(dict(spec, member="", sha256=spec["archive_sha256"]), cache)
        with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as package:
            for name, expected in spec["files"].items():
                item = package.getmember("package/" + name)
                if not item.isfile():
                    raise ValueError("Expected a regular file: " + name)
                content = package.extractfile(item).read()
                if digest(content) != expected:
                    raise ValueError("Imaging component mismatch: " + name)
                write(spec["path"] + name, content)
        folder = target / spec["path"]
        meta = json.loads((folder / "package.json").read_bytes())
        name = meta["name"]
        if spec["path"] != "node_modules/" + name + "/":
            raise ValueError("Unexpected package name")
        inventory["node_modules/" + name] = [meta[k] for k in ("name", "version", "license")]
        notices += ("\n" + name + "\n").encode() + next(folder.glob("LICENSE*")).read_bytes()
        if name == "@img/sharp-win32-x64":
            notices += b"\n" + (folder / "README.md").read_bytes()
    if len(inventory) != 239:
        raise ValueError("Missing Keye runtime packages")
    (target / "PACKAGES.json").write_bytes((json.dumps(inventory, ensure_ascii=False, indent=1)+"\n").encode())
    (target / "THIRD_PARTY.txt").write_bytes(notices)


def assemble(payload, cache):
    source = Path(__file__).resolve().parent
    manifest = json.loads((source / "native_packages.json").read_bytes())
    archive = source / manifest["resources"]
    if digest(archive.read_bytes()) != manifest["resources_sha256"]:
        raise ValueError("Bundled ACP resources failed verification")
    cache.mkdir(parents=True, exist_ok=True)
    binaries = [(item["path"], fetch(item, cache)) for item in manifest["binaries"]]
    target = payload.resolve() / "native"
    target.mkdir()

    def write(name, data):
        dest = (target / name).resolve()
        if not dest.is_relative_to(target) or dest.exists():
            raise ValueError("Invalid or duplicate resource: " + name)
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)

    with zipfile.ZipFile(archive) as package:
        if len(package.infolist()) != manifest["files"]:
            raise ValueError("Incomplete ACP resources")
        for entry in package.infolist():
            write(entry.filename, package.read(entry))
    for name, data in binaries:
        write(name, data)
    packages = json.loads((target / "PACKAGES.json").read_bytes())
    if len(packages) != 230 or not all((target / key).is_file() for key in (
        "THIRD_PARTY.txt", "NODE-LICENSE", "node.exe", "node_modules/@deepseek-ai/dsh/lib/bin.js"
    )):
        raise ValueError("Incomplete ACP runtime")
    install_loop(target)
    install_imaging(target, cache, manifest["imaging"], write)


if __name__ == "__main__":
    assemble(Path(sys.argv[1]), Path(sys.argv[2]))
