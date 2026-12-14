import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from urllib.request import Request, urlopen
from urllib.parse import urlsplit


class DesktopLifetime(unittest.TestCase):
    def test_install_location_is_selectable_on_first_install_and_upgrade(self):
        source = Path(__file__).resolve().parents[1]
        script = (source / "desktop/setup/studio.iss").read_text("utf-8-sig")
        settings = dict(row.split("=", 1) for row in
                        script.split("[Setup]", 1)[1].split("[Tasks]", 1)[0].splitlines()
                        if "=" in row and not row.lstrip().startswith(";"))
        self.assertEqual(settings["DisableDirPage"], "no")
        self.assertEqual(settings["UsePreviousAppDir"], "yes")
        self.assertEqual(settings["DefaultDirName"], r"{userdesktop}\可页")
        self.assertIn('Filename: "{app}\\Keye.exe"', script)
        self.assertIn('Name: "{app}\\转换文件"', script)
        self.assertIn(r'ValueData: """{app}\Keye.exe"" ""%1"""', script)

    def test_about_uses_the_installer_version(self):
        import re
        source = Path(__file__).resolve().parents[1]
        setup = (source / "desktop/setup/studio.iss").read_text("utf-8-sig")
        version = re.search(r"^AppVersion=([0-9.]+)$", setup, re.M).group(1)
        about = (source / "ui/home.html").read_text("utf-8-sig")
        self.assertIn(f'data-scope="版本 {version}"', about)
        self.assertIn(f'AssemblyFileVersion("{version}.0")',
                      (source / "desktop/Program.cs").read_text("utf-8-sig"))

    def test_desktop_pipe_owns_service_and_preserves_existing_session(self):
        studio = (Path(__file__).resolve().parents[1]) / "studio.py"
        with tempfile.TemporaryDirectory() as temp:
            session = Path(temp) / "session.json"
            original = b'{"pid": 123, "url":"existing browser session"}'
            session.write_bytes(original)
            with subprocess.Popen(
                [sys.executable, "-B", "-X", "utf8", str(studio), "--home", temp, "--desktop"],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                text=True, encoding="utf8",
            ) as proc:
                try:
                    message = json.loads(proc.stdout.readline())
                    url = urlsplit(message["url"])
                    host = "http://" + url.netloc
                    self.assertEqual(url.hostname, "127.0.0.1")
                    self.assertIsNone(message["deck"])
                    token = url.fragment.removeprefix("access=")
                    req = Request(host + "/api/library", headers={"Authorization": "Bearer " + token})
                    with urlopen(req, timeout=5) as reply:
                        deck = json.load(reply)[0]["id"]
                    for suffix in ("/", "/?desktop&deck=&slide="):
                        with urlopen(host + suffix, timeout=5) as reply:
                            self.assertIn(b"/home.js", reply.read())
                    with urlopen(host + "/?deck=" + deck, timeout=5) as reply:
                        self.assertIn(b"/editor.js", reply.read())
                    history = Request(host + "/api/home", headers={"Authorization": "Bearer " + token})
                    with urlopen(history, timeout=5) as reply:
                        self.assertIsNone(json.load(reply)[0]["opened_ms"])
                    opened = Request(host + "/api/open/" + deck, data=b"{}",
                                     headers={"Authorization": "Bearer " + token})
                    with urlopen(opened, timeout=5) as reply:
                        self.assertEqual(json.load(reply)["id"], deck)
                    with urlopen(history, timeout=5) as reply:
                        self.assertIsInstance(json.load(reply)[0]["opened_ms"], int)
                    with urlopen(host + "/show.html", timeout=5) as reply:
                        self.assertIn(b"/show.js", reply.read())
                    self.assertEqual(session.read_bytes(), original)
                    proc.stdin.close()
                    self.assertEqual(proc.wait(timeout=8), 0)
                    self.assertEqual(session.read_bytes(), original)
                finally:
                    if proc.poll() is None:
                        proc.kill()
