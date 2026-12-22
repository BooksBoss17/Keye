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

    def test_windows_htmlppt_registration_and_choice(self):
        desktop = Path(__file__).resolve().parents[1] / "desktop"
        script = (desktop / "setup/studio.iss").read_text("utf-8-sig")
        registry = script.split("[Registry]", 1)[1].split("[InstallDelete]", 1)[0]
        self.assertIn("ChangesAssociations=yes", script)
        self.assertNotIn("UserChoice", script)
        self.assertIn('Subkey: "Software\\RegisteredApplications"; ValueType: string; '
                      'ValueName: "{#Product}"; ValueData: "Software\\ClasspageStudio\\Capabilities"; '
                      'Flags: uninsdeletevalue', registry)
        by_app = [row for row in registry.splitlines() if r"\Capabilities\FileAssociations" in row]
        self.assertEqual(len(by_app), 1)
        self.assertIn('ValueName: ".htmlppt"; ValueData: "ClasspageStudio.Slide"', by_app[0])
        self.assertIn(r'\App Paths\Keye.exe"; ValueType: string; ValueData: "{app}\Keye.exe"', registry)
        for program in (r"Applications\Keye.exe", "ClasspageStudio.Slide"):
            self.assertIn(program + r'\shell\open\command"; ValueType: string; '
                          r'ValueData: """{app}\Keye.exe"" ""%1"""', registry)
        for ext in (".htmlppt", ".html", ".ppt", ".pptx"):
            self.assertIn(r'\Applications\Keye.exe\SupportedTypes"; ValueType: string; ValueName: "'
                          + ext + '"', registry)
            self.assertIn(ext + r'\OpenWithProgids"', registry)
        defaults = [row for row in registry.splitlines() if r'\Classes\.' in row and 'OpenWithProgids' not in row]
        self.assertEqual(len(defaults), 1)
        self.assertIn(r'\Classes\.htmlppt"', defaults[0])
        self.assertIn("Check: HtmlpptNeedsDefault", defaults[0])
        for hive in ("HKCU", "HKLM"):
            self.assertIn(f"RegValueExists({hive}, Key, '')", script)
        self.assertIn("Owner = 'ClasspageStudio.Slide'", script)

    def test_windows_default_settings_are_home_only(self):
        desktop = Path(__file__).resolve().parents[1] / "desktop"
        window = (desktop / "StudioWindow.cs").read_text("utf-8-sig")
        command = window.split('if (msg=="htmlppt-default-status"', 1)[1].split("return;", 1)[0]
        self.assertIn('msg=="htmlppt-default-settings"', command)
        self.assertIn("pendingSave==null && IsHome && e.Source==web.CoreWebView2.Source", command)
        self.assertIn("OpenDefaultSettings()", command)
        self.assertIn('AssocQueryStringW(0,executable,".htmlppt","open"', window)
        self.assertIn('"?registeredAppUser="+Uri.EscapeDataString("可页")', window)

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
