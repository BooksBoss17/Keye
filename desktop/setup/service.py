"""Launch the MCP using the same library selection as the desktop app."""
import os
import json
import threading
import tomllib
import time
from pathlib import Path
import runpy
import sys

app = Path(__file__).resolve().parents[1] / "app"
if sys.argv[1:2]==["--managed"]:
    host,key=sys.argv[2:]
    if host not in ("workbuddy","dsh","claude","codex"):
        raise SystemExit(1)
    receipt=Path(os.environ["LOCALAPPDATA"])/"ClasspageStudio"/("setup-"+host+".json")
    # An in-place update keeps the launch command and any host-side trust intact.
    # Do not let a previously imported version keep handling future requests.
    watched=(Path(__file__),app/"studio.py",app/"session_link.py")
    initial=tuple(p.stat().st_mtime_ns for p in watched)

    def active():
        try:
            owner=json.loads(receipt.read_bytes())
            return (owner.get("key")==key and Path(owner["command"])==Path(sys.executable)
                    and tuple(p.stat().st_mtime_ns for p in watched)==initial)
        except (OSError, ValueError, KeyError, TypeError):
            return False

    def monitor():
        # Only terminate this dedicated stdio server. A host may cache its tool list.
        while True:
            time.sleep(1)
            if not active():
                time.sleep(.25)
                if not active():
                    os._exit(0)

    if not active():
        raise SystemExit(1)
    threading.Thread(target=monitor,daemon=True).start()
    if host in ("workbuddy","claude") and os.name=="nt":
        sys.path.insert(0,str(Path(__file__).resolve().parent))
        sys.path.insert(0,str(app))
        import agents
        import mcp_stdio
        def listed():
            if not active():
                return
            if host=="workbuddy":
                agents.mark_workbuddy_loaded(key)
            agents.tools_event(key,publish=True)
        mcp_stdio.on_tools_list=listed
    if host=="codex":
        try:
            owner=json.loads(receipt.read_bytes())
            if owner.get("receiveTimeout")==660:
                config=Path(owner["path"])
                entry=tomllib.loads(config.read_text("utf-8-sig"))["mcp_servers"]["classpage"]
                if (entry["tool_timeout_sec"]==660 and Path(entry["command"])==Path(sys.executable)
                        and entry["args"]==["-B","-X","utf8",str(Path(__file__).resolve()),"--managed",host,key]):
                    sys.path.insert(0, str(app))
                    import chat_delivery
                    chat_delivery.MAX_WAIT=chat_delivery.EXTENDED
        except (OSError, ValueError, KeyError, TypeError):
            pass  # Honor the standard short timeout if not explicitly configured.
home = os.environ.get("CLASSPAGE_STUDIO_HOME") or str(Path(os.environ["LOCALAPPDATA"]) / "ClasspageStudio")
sys.path.insert(0, str(app))
sys.argv = [str(app / "studio.py"), "--home", home, "mcp"]
runpy.run_path(sys.argv[0], run_name="__main__")
