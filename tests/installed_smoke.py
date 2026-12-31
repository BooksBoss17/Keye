"""Check the installed notices and the standalone Keye MCP."""
import json
import os
import re
from pathlib import Path
import subprocess
import sys
import tempfile

root=Path(sys.argv[1]).resolve(strict=True)
for name in ("LICENSE","NOTICE","THIRD_PARTY_NOTICES.md"):
    source=Path(__file__).resolve().parents[1]/name
    assert (root/name).read_bytes()==source.read_bytes(),name
for name in ("Keye.exe","runtime/LICENSE.txt",
             "WebView2-LICENSE.txt","WebView2-NOTICE.txt","setup/PyYAML-LICENSE.txt"):
    assert (root/name).is_file(),name
for item in ("setup/KeyeUpdate.exe","setup/installed.sha256","app/ui/updates.js","GUIDE.md","FORMAT.md","app/StudioVideo.exe","app/ppt_native.py","app/import_queue.py",
             "app/chat_delivery.py","app/ui/reply-reader.js","app/ui/imports.js","app/ui/vendor/mtx-decompressor/index.mjs"):
    assert (root/item).is_file(),item
import hashlib
inventory=(root/'setup/installed.sha256').read_text(encoding='utf8').splitlines()
assert len(inventory)>2000
for line in inventory:
    digest,relative=line.split('  ',1)
    f=(root/relative).resolve()
    assert f.is_relative_to(root.resolve()) and hashlib.sha256(f.read_bytes()).hexdigest()==digest.lower(),relative
assert not (root/"ClasspagePlayer.exe").exists(), "Expected a single desktop entry"
assert (root/"转换文件").is_dir()
assert 'id="conversionSettings"' in (root/"app/ui/home.html").read_text("utf-8-sig")
for name in ("GUIDE.md", "README.md", "THIRD_PARTY_NOTICES.md", "FORMAT.md"):
    links = re.findall(r"\]\(([^)]+)\)", (root/name).read_text("utf-8-sig"))
    for link in links:
        if link.startswith(("https:", "http:", "#")):
            continue
        target = (root / link.split("#")[0]).resolve()
        assert target.is_relative_to(root) and target.exists(), (name, link)
assert (root/"app/ui/vendor/mtx-decompressor/LICENSE").is_file()
assert (root/"app/htmlppt.py").is_file()
font_dir=root/"app/ui/fonts"
assert len(list(font_dir.glob("*.ttf")))==13
assert len(list(font_dir.glob("*-OFL.txt")))==7
assert (font_dir/"HarfBuzz-LICENSE.txt").is_file()
assert (font_dir/"open-fonts.json").is_file()
assert (root/"app/uharfbuzz-0.57.0.dist-info/licenses/LICENSE").is_file()

for name in ("native/node.exe", "native/THIRD_PARTY.txt", "native/NODE-LICENSE",
             "native/node_modules/@deepseek-ai/dsh/lib/bin.js","app/native_agent.py","app/reasoning.py"):
    assert (root/name).is_file(), name
assert len(json.loads((root/"native/PACKAGES.json").read_bytes())) == 239
for item in ("app/attachment_reader.py","app/native_attachments.py","app/native_loop.py","app/native_session.py",
             "native/node_modules/@deepseek-ai/dsh-acp/lib/keye.mjs","native/node_modules/@deepseek-ai/dsh-tool-todo/LICENSE"):
    assert (root/item).is_file(),item
assert "桌面测试版" not in (root/"app/ui/home.html").read_text("utf-8-sig")
subprocess.run([root/"runtime/python.exe","-B","-X","utf8","-c","import PIL.Image,pypdfium2,lxml.etree"],check=True)
subprocess.run([root/"native/node.exe","-e","const sharp=require('sharp'); if (!sharp.versions.vips) process.exit(1)"],cwd=root/"native",check=True)
assert subprocess.check_output([root/"native/node.exe", "--version"], text=True).strip()=="v24.22.3"
assert 'id="prefAutoSnap"' in (root/"app/ui/index.html").read_text("utf-8-sig")
editor = (root / "app/ui/index.html").read_text("utf-8-sig")
assert all(f'id="{name}"' in editor for name in ("designRibbon", "designBody", "chatTab", "chatPane", "feedbackLog"))
assert 'href="/ribbon.css"' in editor and (root / "app/ui/ribbon.css").is_file()
assert 'data-inspector="design"' not in editor and '处理记录' not in editor
sheet = (root / "app/ui/session-dock.js").read_text("utf-8-sig")
assert 'checkbox.id="privateChat"' in sheet and 'action("新建可打断专用会话"' not in sheet
assert 'name="allowAgentInterrupt"' in (root / "app/ui/settings-screen.js").read_text("utf-8-sig")
assert '--guide-wait' in sheet and '继续连接可页' not in sheet
assert 'list_mcp_resources' in sheet
assert 'copy-pairing' in sheet
assert 'db.row_factory=sqlite3.Row' in (root/'setup/agents.py').read_text('utf-8-sig')
assert '本轮最多打开一次引导' in sheet
player = (root / "app/ui/player.js").read_text("utf-8-sig")
settings = (root / "app/ui/settings-screen.js").read_text("utf-8-sig")
assert 'presenterDock' not in player and 'prefToolbarDock' not in settings
assert 'step-pair' in player and 'show-side-' in player and 'presenter-dark' in player
assert 'prefToolbarColor' in settings and 'darkToolbar' in settings
assert 'htmlpptDefaultSettings' in (root / "app/ui/home.html").read_text("utf-8-sig")
import winreg
with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\RegisteredApplications") as key:
    capabilities = winreg.QueryValueEx(key, "可页")[0]
    assert capabilities == r"Software\ClasspageStudio\Capabilities"
with winreg.OpenKey(winreg.HKEY_CURRENT_USER, capabilities + r"\FileAssociations") as key:
    assert winreg.QueryValueEx(key, ".htmlppt")[0] == "ClasspageStudio.Slide"
with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Classes\Applications\Keye.exe\SupportedTypes") as key:
    for ext in (".htmlppt", ".html", ".ppt", ".pptx"):
        assert winreg.QueryValueEx(key, ext)[0] == ""
with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Classes\Applications\Keye.exe\shell\open\command") as key:
    assert winreg.QueryValueEx(key, "")[0].casefold() == f'"{root / "Keye.exe"}" "%1"'.casefold()
with winreg.OpenKey(winreg.HKEY_CLASSES_ROOT, ".htmlppt") as key:
    assert winreg.QueryValueEx(key, "")[0] == "ClasspageStudio.Slide"
with winreg.OpenKey(winreg.HKEY_CLASSES_ROOT, r"ClasspageStudio.Slide\shell\open\command") as key:
    assert winreg.QueryValueEx(key, "")[0].casefold() == f'"{root / "Keye.exe"}" "%1"'.casefold()
with tempfile.TemporaryDirectory(prefix="studio-installed-smoke-") as folder:
    env=dict(os.environ,CLASSPAGE_STUDIO_HOME=folder)
    command=[root/"runtime/python.exe","-B","-X","utf8",root/"setup/service.py"]
    requests=[
        dict(jsonrpc="2.0",id=1,method="initialize",params={"protocolVersion":"2025-06-18"}),
        dict(jsonrpc="2.0",id=2,method="tools/list",params={}),
        dict(jsonrpc="2.0",id=4,method="tools/call",params={
            "name":"studio_catalog","arguments":{"section":"resources"}}),
        dict(jsonrpc="2.0",id=3,method="tools/call",params={
            "name":"studio_create","arguments":{"title":"Install test"}}),
    ]
    data="\n".join(json.dumps(request) for request in requests)+"\n"
    process=subprocess.run(command,input=data,encoding="utf8",capture_output=True,env=env,check=True,timeout=30)
    replies={reply["id"]:reply["result"] for reply in map(json.loads,process.stdout.splitlines())}
    assert len({tool["name"] for tool in replies[2]["tools"]})==14
    assert not replies[3].get("isError")
    result=json.loads(replies[3]["content"][0]["text"])
    assert result["id"] and "<m:f>" in result["authoring"]["formulaExample"]["omml"]
    assert "richTextEditing" in result["authoring"]
    for relative in ("app/richtext.py", "app/ppt_richtext.py", "app/ui/rich-text.js",
                     "app/ui/text-editor.js", "app/ui/text-editor.css", "app/ui/equation-editor.js"):
        assert (root/relative).is_file(),relative
    assert replies[1]["serverInfo"]["version"]=="1.26.43"
    assert not replies[4].get("isError")
    catalog=json.loads(replies[4]["content"][0]["text"])
    assert {r["id"].split("@")[0] for r in catalog}=={"three","orbit-controls","gltf-loader","echarts","matter-js","d3"}
    assert "dependencies" in result["authoring"]["instructions"]
    assert (root/"app/templates/可页上手指南.htmlppt").is_file()
    assert (root/"app/ui/resource-gallery.js").is_file()
    for name, spec in json.loads((root/"app/resource_manifest.json").read_bytes()).items():
        assert (root/"app/resources"/spec["file"]).stat().st_size==spec["bytes"]
        assert (root/"app/ui/resource-previews"/(name+".png")).is_file()
        assert (root/"app/ui/resource-previews"/(name+".js")).is_file()
print("Installed license notices, 14 studio tools and isolated create verified.")
