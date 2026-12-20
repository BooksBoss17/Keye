"""Loopback integration for the actual Windows updater. No production network or credentials."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


HERE = Path(__file__).resolve().parent
DESKTOP = HERE.parent / "desktop"
PACKAGE = bytes(1024 * 1024)
SHA = hashlib.sha256(PACKAGE).hexdigest()
FAKE = "d" * 48


class LocalSite(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass  # No request lines.

    def reply(self, status, body=b"", *, mime="application/octet-stream", length=None,
              head=None, truncate=False):
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Cache-Control", "no-store")
        if length != "chunked":
            self.send_header("Content-Length", str(len(body) if length is None else length))
        self.send_header("Connection", "close")
        for k, v in (head or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if body:
            self.wfile.write(body)
        if not truncate:
            self.wfile.flush()
        self.close_connection = True

    def handle_request(self):
        state = self.server.state
        route = self.path.lstrip("/")
        assert route in ("ticket", "feed", "direct", "github", "mirror", "edge", "github-feed", "mirror-feed")
        assert self.command == ("POST" if route == "ticket" else "GET")
        assert self.headers.get("User-Agent") == ("Keye-Windows-Update/2" if route in ("ticket", "edge")
                                                    else "Keye-Windows-Update/1")
        for private in ("Authorization", "Cookie", "Referer", "Origin", "Sec-Fetch-Site", "X-Keye-Client"):
            assert not self.headers.get(private)
        span = self.headers.get("Range")
        if span:
            assert re.fullmatch(r"bytes=[1-9][0-9]*-", span)
        offset = int(span[6:-1]) if span else 0
        state.calls.append((route, offset))
        if self.headers.get("Expect") and self.headers["Expect"] != "100-continue":
            raise AssertionError("invalid expect")
        queue = state.plan.setdefault(route, [])
        instruction = queue.pop(0) if queue else None
        if route == "ticket":
            assert not span and self.headers.get_content_type() == "application/json"
            data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            assert set(data) == {"version", "sha256", "bytes", "offset", "kind", "transfer", "client"}
            assert data["version"] in ("1.1.0", "1.2.0") and data["sha256"] == SHA
            assert data["bytes"] == len(PACKAGE) and 0 <= data["offset"] < len(PACKAGE)
            assert data["kind"] in ("auto", "manual")
            assert re.fullmatch("[a-f0-9]{32}", data["client"])
            assert re.fullmatch("[a-f0-9]{32}", data["transfer"])
            assert data["client"] != data["transfer"]
            state.attempts.append(data)
            grant = {"sha256": SHA, "offset": data["offset"], "k": 4882, "t": FAKE, "ttl": 300}
            if instruction == "late-grant":
                grant["ttl"] = 1
                time.sleep(1.1)
            if isinstance(instruction, dict):
                grant.update(instruction)
            body = json.dumps(grant, separators=(",", ":")).encode()
            if instruction == "stall":
                time.sleep(6)
            if instruction == "duplicate":
                body = body[:-1] + b',"k":4882}'
            if instruction == "oversize":
                body += b" " * 6000
            if instruction == "raw":
                body = b'{"value": NaN}'
            if instruction == "missing":
                body = body.replace(b'"ttl":300', b'"rate":300')
            if instruction == "wrong-type":
                return self.reply(200, body, mime="text/html")
            if instruction == "chunked-oversize":
                return self.reply(200, body + b" " * 6000, mime="application/json", length="chunked")
            if not isinstance(instruction, int) and instruction != "redirect":
                return self.reply(200, body, mime="application/json")
        if instruction == "redirect":
            return self.reply(302, head={"Location": "https://github.com/BooksBoss17/Keye/releases/download/v1.1.0/Keye-Setup-x64.exe"})
        if isinstance(instruction, int):
            return self.reply(instruction)
        if route.endswith("feed"):
            stub = instruction if instruction in ("same", "newer", "newest", "older") else "same"
            data = (state.work / stub).read_bytes()
            if instruction == "tamper":
                data = data[:21] + b"?" + data[22:]
            return self.reply(200, data, mime="application/json")
        if route == "edge":
            assert state.attempts[-1]["offset"] == offset
            # Bypass the local URL cache without forcing revalidation on the shared edge.
            assert "no-cache" not in self.headers.get("Cache-Control", "").lower()
            assert "no-store" not in self.headers.get("Cache-Control", "").lower()
            assert "no-cache" not in self.headers.get("Pragma", "").lower()
        if instruction == "ignore-range":
            return self.reply(200, PACKAGE)
        content = PACKAGE[offset:]
        head = {}
        if offset:
            head["Content-Range"] = f"bytes {offset}-{len(PACKAGE)-1}/{len(PACKAGE)}"
        if instruction == "wrong-range":
            head["Content-Range"] = f"bytes {offset+1}-{len(PACKAGE)-1}/{len(PACKAGE)}"
        if instruction == "encoded":
            head["Content-Encoding"] = "gzip"
        if instruction == "damaged":
            content = b"X" * len(content)
        if instruction == "short":
            content = content[:-11]
        if instruction == "drop":
            return self.reply(206 if offset else 200, content[:54321], length=len(content), head=head, truncate=True)
        if instruction == "hang":
            self.reply(200, content[:125], length=len(content))
            time.sleep(6)
            return
        return self.reply(206 if offset else 200, content, head=head)

    def do_GET(self):
        try:
            self.handle_request()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass
        except Exception as exc:
            self.server.state.failures.append(type(exc).__name__)
            self.close_connection = True

    do_POST = do_GET


@unittest.skipUnless(os.name == "nt", "Windows .NET Framework")
class CdnTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory(prefix="keye-cdn-")
        cls.addClassCleanup(cls.temp.cleanup)
        cls.work = Path(cls.temp.name)
        cls.exe = cls.work / "Keye.exe"
        cls.folder = cls.work / "updates"
        cls.package = cls.folder / f"Keye-{SHA}.exe"
        cls.part = cls.package.with_suffix(".exe.part")
        cls.attempt_file = cls.folder / "download-attempt.txt"
        # Only a disposable protocol copy is modified. Download and UI code are compiled verbatim.
        source = (DESKTOP / "UpdateProtocol.cs").read_text("utf-8-sig")
        source = source.replace("const string Modulus =", "static string Modulus =")
        source = source.replace('Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"ClasspageStudio",',
                                "AppDomain.CurrentDomain.BaseDirectory,")
        start = source.index("    internal static string InstallRoot()")
        end = source.index("    internal static Version Number", start)
        source = source[:start] + r"""    internal static string InstallRoot(){
        return AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
    }
""" + source[end:]
        copy = cls.work / "Protocol.cs"
        copy.write_text(source, "utf-8")
        csc = Path(os.environ["WINDIR"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
        compile_cmd = [csc, "/nologo", "/utf8output", "/codepage:65001", "/platform:x64",
                       "/reference:System.Web.Extensions.dll", "/reference:System.Windows.Forms.dll",
                       "/out:" + str(cls.exe), copy, DESKTOP / "UpdateDownload.cs",
                       DESKTOP / "Updates.cs", HERE / "CdnWorker.cs"]
        p = subprocess.run(compile_cmd, cwd=cls.work, timeout=45, capture_output=True)
        if p.returncode:
            raise AssertionError(p.stdout.decode("utf-8", "replace")[-1000:])

    def setUp(self):
        self.calls, self.attempts, self.failures, self.plan = [], [], [], {}
        self.folder.mkdir(exist_ok=True)
        for item in self.folder.iterdir():
            if item.is_file():
                item.unlink()
        httpd = ThreadingHTTPServer(("127.0.0.1", 0), LocalSite)
        httpd.state = self
        self.port = str(httpd.server_port)
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)
        threading.Thread(target=httpd.serve_forever, args=(0.025,), daemon=True).start()

    @property
    def routes(self):
        return [route for route, _ in self.calls]

    def run_download(self, mode="manual", expected="ready"):
        p = subprocess.run([self.exe, self.port, mode], cwd=self.work, timeout=32, capture_output=True)
        self.assertEqual(p.returncode, 0, p.stderr.decode("ascii", "ignore")[:110])
        self.assertFalse(self.failures)
        self.assertEqual(p.stdout.split(b"|")[0], expected.encode(), self.routes)
        self.assertNotIn(FAKE.encode(), p.stdout + p.stderr)
        for path in self.folder.iterdir():
            if path.is_file() and path.stat().st_size < 4096:
                self.assertNotIn(FAKE.encode(), path.read_bytes())
                self.assertNotIn(b"?k=", path.read_bytes())
        if expected == "ready":
            self.assertEqual(self.package.read_bytes(), PACKAGE)
            self.assertFalse(self.part.exists())
        else:
            self.assertFalse(self.package.exists())
        return p.stdout

    def test_full_and_cache(self):
        self.run_download("auto")
        self.assertEqual(self.routes, ["ticket", "edge"])
        self.assertEqual(self.attempts[0]["kind"], "auto")
        self.run_download()
        self.assertEqual(self.routes, ["ticket", "edge"])

    def test_ui_kinds(self):
        for mode in ("ui-auto", "ui-manual"):
            with self.subTest(mode=mode):
                self.calls.clear()
                self.package.unlink(missing_ok=True)
                self.run_download(mode)
                self.assertEqual(self.routes, ["feed", "ticket", "edge"])
                self.assertEqual(self.attempts[-1]["kind"], mode[3:])

    def test_disconnected_and_resume(self):
        self.plan = {"edge": ["drop", 403, None]}
        self.run_download("auto")
        self.assertEqual(self.calls, [("ticket", 0), ("edge", 0),
                                     ("ticket", 0), ("edge", 54321), ("ticket", 0), ("edge", 54321)])
        self.assertEqual([i["offset"] for i in self.attempts], [0, 54321, 54321])
        self.assertEqual(len({i["transfer"] for i in self.attempts}), 1)
        self.assertEqual(len({i["client"] for i in self.attempts}), 1)

    def test_existing_partial_and_expiry(self):
        self.part.write_bytes(PACKAGE[:32800])
        self.plan = {"edge": [401, 410, 403]}
        self.run_download()
        self.assertEqual(self.routes, ["ticket","edge"] * 3 + ["direct"])
        self.assertEqual(self.calls[-1], ("direct", 32800))
        self.assertEqual([a["offset"] for a in self.attempts], [32800] * 3)
        self.assertEqual(len({i["transfer"] for i in self.attempts}), 1)

    def test_credential_expired_in_transit_is_renewed_before_use(self):
        self.plan = {"ticket": ["late-grant", None]}
        self.run_download()
        self.assertEqual(self.routes, ["ticket", "ticket", "edge"])
        self.assertEqual(len({i["transfer"] for i in self.attempts}), 1)

    def test_refresh_and_interrupt_share_one_attempt_limit(self):
        self.plan = {"ticket": ["late-grant", None, None], "edge": ["drop", 401]}
        self.run_download()
        self.assertEqual(self.routes, ["ticket", "ticket", "edge", "ticket", "edge", "direct"])
        self.assertEqual(self.calls[-1], ("direct", 54321))
        self.assertEqual(len({i["transfer"] for i in self.attempts}), 1)

    def test_partial_refresh_budget_loss_keeps_new_offset(self):
        self.plan = {"ticket": [None, 429], "edge": ["drop"]}
        self.run_download("auto")
        self.assertEqual(self.routes, ["ticket", "edge", "ticket", "direct"])
        self.assertEqual(self.calls[-1], ("direct", 54321))
        self.assertEqual([a["offset"] for a in self.attempts], [0, 54321])
        self.assertEqual(len({i["transfer"] for i in self.attempts}), 1)
        self.assertEqual({i["kind"] for i in self.attempts}, {"auto"})

    def test_transfer_boundaries(self):
        self.run_download("auto")
        first = self.attempts[-1]
        self.package.unlink()
        self.run_download()
        again = self.attempts[-1]
        self.assertNotEqual(first["transfer"], again["transfer"])
        self.assertEqual(first["client"], again["client"])
        self.assertEqual([a["kind"] for a in self.attempts], ["auto","manual"])
        self.package.unlink()
        # An old or corrupted local attribution file must never influence the package identity.
        record = self.attempt_file.read_text("ascii").split("\n")
        record[1] = "1"
        self.attempt_file.write_bytes("\n".join(record).encode())
        self.run_download()
        self.assertNotEqual(again["client"], self.attempts[-1]["client"])
        self.package.unlink()
        self.attempt_file.write_bytes(b"X"*900)
        self.run_download()
        self.assertEqual(self.routes, ["ticket","edge"]*4)

    def test_no_ticket_if_complete_part(self):
        self.part.write_bytes(PACKAGE)
        self.run_download()
        self.assertEqual(self.calls, [])
        self.package.write_bytes(b"broken")
        self.run_download()
        self.assertEqual(self.routes, ["ticket","edge"])

    def test_cancel_before_network(self):
        self.run_download("cancel-before", "cancelled")
        self.assertFalse(self.calls)
        self.assertFalse(self.attempt_file.exists())

    def test_brief_local_contention_does_not_skip_edge(self):
        for mode in ("busy-meta", "busy-part"):
            with self.subTest(mode=mode):
                self.package.unlink(missing_ok=True)
                self.calls.clear()
                self.run_download(mode)
                self.assertEqual(self.routes, ["ticket", "edge"])

    def test_persistent_attribution_lock_is_bounded(self):
        self.run_download("busy-long")
        self.assertEqual(self.routes, ["direct"])
        self.assertEqual(self.attempts, [])

    def test_cancel_during_attribution_lock_never_requests_a_ticket(self):
        self.run_download("busy-cancel", "cancelled")
        self.assertEqual(self.routes, [])
        self.assertEqual(self.attempts, [])

    def test_pause_and_cross_process_continuation(self):
        self.run_download("pause","cancelled")
        n = self.part.stat().st_size
        self.assertTrue(0 < n < len(PACKAGE))
        self.assertEqual(self.routes, ["ticket","edge"])
        self.run_download("auto")
        self.assertEqual(self.calls[-1], ("edge", n))
        self.assertEqual(self.attempts[-1]["kind"], "manual")
        self.assertEqual(len({i["transfer"] for i in self.attempts}), 1)

    def test_cancel_during_grant(self):
        self.plan = {"ticket": ["stall"]}
        self.run_download("cancel-ticket", "cancelled")
        self.assertEqual(self.routes, ["ticket"])

    def test_cancel_during_read(self):
        self.plan = {"edge": ["hang"]}
        self.run_download("cancel-read","cancelled")
        self.assertEqual(self.routes, ["ticket","edge"])
        self.assertIn(self.part.stat().st_size, (0,125))

    def test_budget_disabled_and_unready(self):
        for instruction in (204, 404, 429, 503, "redirect", "wrong-type"):
            with self.subTest(grant=instruction):
                self.package.unlink(missing_ok=True)
                self.calls.clear()
                self.plan = {"ticket": [instruction]}
                self.run_download()
                self.assertEqual(self.routes, ["ticket", "direct"])

    def test_bad_grants_never_reach_edge(self):
        for name, value in (
            ("wrong-release", {"sha256": "0" * 64}), ("wrong-offset", {"offset": 1}),
            ("bad-tier", {"k": 9999}), ("negative-tier", {"k": -1}),
            ("string-tier", {"k": "4882"}), ("bad-hex", {"t": "X" * 48}),
            ("extra-query", {"t": FAKE + "&p=1"}), ("extra-host", {"url":"https://example.invalid"}),
            ("bad-lifetime", {"ttl":0}), ("too-long", {"ttl":1801}), ("fraction", {"offset":0.2}),
            ("boolean", {"offset": False}), ("missing", "missing"), ("invalid", "raw"),
            ("duplicate", "duplicate"), ("oversize", "oversize"), ("oversize-stream", "chunked-oversize"),
        ):
            with self.subTest(case=name):
                self.package.unlink(missing_ok=True)
                self.calls.clear()
                self.plan = {"ticket": [value]}
                self.run_download()
                self.assertEqual(self.routes, ["ticket", "direct"])

    def test_wrong_range_keeps_valid_prefix(self):
        for response in ("ignore-range", "wrong-range", "short", "encoded", 416, "redirect"):
            with self.subTest(case=response):
                self.package.unlink(missing_ok=True)
                self.part.write_bytes(PACKAGE[:555])
                self.calls.clear()
                self.plan = {"edge": [response]}
                self.run_download()
                self.assertEqual(self.calls, [("ticket",0), ("edge",555), ("direct",555)])

    def test_opt_in_mirror_last(self):
        self.plan = {"edge":[503], "direct":[503], "github":[503]}
        self.run_download()
        self.assertEqual(self.routes, ["ticket","edge","direct","github","mirror"])
        self.package.unlink()
        self.calls.clear()
        self.plan = {"ticket":[429], "direct":[503], "github":[503]}
        self.run_download("no-mirror","unavailable")
        self.assertEqual(self.routes, ["ticket","direct","github"])

    def test_invalid_package_never_ready(self):
        self.plan = {"edge":["damaged"], "direct":["damaged"], "github":["damaged"], "mirror":["damaged"]}
        self.run_download("manual","invalid")
        self.assertEqual(self.routes, ["ticket","edge","direct","feed","github","mirror"])
        self.assertFalse(self.part.exists())

    def test_repair_corrupt_prefix(self):
        self.part.write_bytes(b"corrupt")
        self.run_download()
        self.assertEqual(self.calls, [("ticket",0),("edge",7),("direct",0)])

    def test_rotate_only_after_authentication(self):
        self.plan = {"ticket":[409], "feed":["newer"]}
        self.run_download("auto","rotated")
        self.assertEqual(self.routes, ["ticket","feed"])
        for feed in ("older", "same", "tamper", 503):
            with self.subTest(feed=feed):
                self.package.unlink(missing_ok=True)
                self.calls.clear()
                self.plan = {"ticket":[409],"feed":[feed]}
                self.run_download()
                self.assertEqual(self.routes, ["ticket","feed","direct"])

    def test_midstream_release_change(self):
        self.plan = {"edge":[404],"feed":["newer"]}
        self.run_download("auto","rotated")
        self.assertEqual(self.routes, ["ticket","edge","feed"])

    def test_ui_automatic_rotation_with_signed_floor(self):
        self.plan = {"feed":["same","newer"], "ticket":[409, None]}
        self.run_download("ui-auto")
        self.assertEqual(self.routes, ["feed", "ticket", "feed", "ticket", "edge"])
        self.assertEqual([d["version"] for d in self.attempts], ["1.1.0","1.2.0"])
        self.assertEqual(json.loads((self.folder / "preferences.json").read_bytes())["highest"], "1.2.0")

    def test_bounded_rotation_retains_highest_seen(self):
        self.plan = {"feed":["same","newer","newest"],"ticket":[409,409]}
        self.run_download("ui-moving", "available")
        self.assertEqual(self.routes, ["feed","ticket","feed","ticket","feed"])
        self.assertEqual(json.loads((self.folder / "preferences.json").read_bytes())["highest"], "1.3.0")

    def test_edge_ticket_timeout_preserves_direct(self):
        self.plan = {"ticket":["stall"]}
        started = time.monotonic()
        self.run_download()
        self.assertLess(time.monotonic()-started, 12)
        self.assertEqual(self.routes, ["ticket","direct"])

    def test_server_redirect_does_not_cross_origins(self):
        self.plan = {"ticket":[204], "direct":["redirect"], "feed":["same"]}
        self.run_download()
        self.assertEqual(self.routes, ["ticket","direct","feed","github"])

    def test_damaged_edge_recovers_on_original_site(self):
        self.plan = {"edge":["damaged"]}
        self.run_download()
        self.assertEqual(self.routes, ["ticket","edge","direct"])
