"""Developer tool. Capture the six gallery covers with the app's own sandbox."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile

BUILD = Path(__file__).resolve().parent
ROOT = BUILD.parents[1]
sys.path.insert(0, str(ROOT))
import component_resources as catalog
from motion import player_script


def capture():
    with tempfile.TemporaryDirectory(dir=Path.cwd(), prefix="keye-posters-") as td:
        scratch = Path(td)
        for key in catalog.PREVIEWS:
            pack = catalog.preview_pack(key)
            pack["component"]["parameters"]["poster"] = True
            payload = json.dumps(pack).replace("<", "\\u003c")
            page = ("<!doctype html><meta charset=utf-8><style>body{margin:0;overflow:hidden}"
                    "iframe{border:0;width:100vw;height:100vh}</style><body><script>" +
                    player_script() + "</script><script>const payload=" + payload +
                    ";document.body.append(StudioComponent.create(payload.component,true,false,false,"
                    "null,id=>payload.assets[id]))</script>")
            (scratch / (key + ".html")).write_text(page, encoding="utf8")
        subprocess.run(["node", BUILD / "covers.cjs", scratch, *catalog.PREVIEWS], check=True)
        for key in catalog.PREVIEWS:
            filename = key + ".png"
            (scratch / filename).replace(ROOT / "ui" / "resource-previews" / filename)


if __name__ == "__main__":
    capture()
