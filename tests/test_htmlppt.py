"""Native HTMLPPT profile, both public export formats and legacy interoperability."""

from concurrent.futures import CancelledError
import hashlib
from http.client import HTTPConnection
import io
import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch
from urllib.parse import quote
import warnings
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from deck import Conflict, add_element, blank, element, uid
import htmlppt
from htmlppt import read_htmlppt, stream_htmlppt
from portable import offline, read_html
from recycle import verify_source
from save_as import refresh_working_file, save_working_file
from store import Store
import studio


def encode(value):
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False).encode()


def repack(entries):
    out = io.BytesIO()
    with warnings.catch_warnings(), zipfile.ZipFile(out, "w") as package:
        warnings.simplefilter("ignore", UserWarning)  # deliberate duplicate test
        for name, raw in entries:
            package.writestr(name, raw)
    return out.getvalue()


def unpack(raw):
    with zipfile.ZipFile(io.BytesIO(raw)) as package:
        return {name: package.read(name) for name in package.namelist()}


class NativeDocument(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.store = Store(self.root / "source.sqlite")
        self.other = Store(self.root / "target.sqlite")
        self.path = self.root / "示例.HTMLPPT"
        self.deck = blank("示例")
        page = self.deck["slides"]["p1"]
        page["notes"] = "LaTeX ∫ 中文 👋\n</script>\r\n"
        self.media = {}
        for i, mime in enumerate(("image/gif", "video/mp4", "audio/wav", "image/png",
                                  "application/octet-stream", "application/octet-stream")):
            blob = bytes([i, 0, 255]) + b"\n\r\x1a\x00\xfePK\x03\x04" * (70000 if not i else 80)
            self.media[self.store.asset(mime, blob)] = blob
        gif, movie, audio, poster, original, font = self.media
        self.font = font
        add_element(page, element("image", asset=gif))
        add_element(page, element("video", asset=movie, poster=poster, pptOriginalMedia=original))
        add_element(page, element("audio", asset=audio))
        self.deck["pptFonts"] = [dict(family="Example", bold=False, italic=False, asset=font)]
        self.key = self.store.create(self.deck)

    def native(self, ident=None):
        out = io.BytesIO()
        with self.store.db() as db:
            digest = stream_htmlppt(out, db, self.deck, ident)
        raw = out.getvalue()
        self.assertEqual(hashlib.sha256(raw).hexdigest(), digest)
        return raw

    def assert_empty(self):
        with self.other.db() as db:
            for table in ("assets", "decks", "working_files", "versions", "opened_sources", "disk_locations"):
                self.assertEqual(db.execute("SELECT count(*) FROM " + table).fetchone()[0], 0, table)

    def test_native_zip_is_deterministic_and_preserves_bytes(self):
        raw = self.native()
        self.assertEqual(raw, self.native())
        self.assertNotEqual(raw, self.native(uid()))
        self.assertLess(len(raw), len(offline(self.store, self.key).encode()))
        with zipfile.ZipFile(io.BytesIO(raw)) as package:
            self.assertIsNone(package.testzip())
            self.assertEqual(package.namelist(), ["manifest.json", "deck.json"] +
                             ["assets/" + aid for aid in sorted(self.media)])
            self.assertEqual(json.loads(package.read("deck.json")), self.deck)
            for aid, data in self.media.items():
                entry = package.getinfo("assets/" + aid)
                self.assertEqual(entry.compress_type, zipfile.ZIP_DEFLATED if aid == self.font else zipfile.ZIP_STORED)
                self.assertEqual(package.read(entry), data)
        self.assertEqual(read_htmlppt(io.BytesIO(raw)), self.store.portable(self.key))
        self.path.write_bytes(raw)
        for _ in range(2):  # both initial and already-resident blobs must be verified
            key = studio.import_path(self.other, self.path)
            self.assertEqual(self.other.portable(key), self.store.portable(self.key))

    def test_already_compressed_fonts_are_not_recompressed(self):
        # Synthetic EOT header: TTEMBED_TTCOMPRESSED at offset 12, magic at 34.
        for header in (bytes(12) + b"\x04" + bytes(21) + b"LP", b"wOFF", b"wOF2"):
            font = header + (b"fixture" * 100)
            aid = self.store.asset("application/octet-stream", font)
            self.deck["pptFonts"][0]["asset"] = aid
            with zipfile.ZipFile(io.BytesIO(self.native())) as package:
                entry = package.getinfo("assets/" + aid)
                self.assertEqual(entry.compress_type, zipfile.ZIP_STORED)
                self.assertEqual(package.read(entry), font)

    def test_legacy_read_is_non_destructive_and_save_follows_suffix(self):
        for ext in (".html", ".htmlppt"):
            path = self.root / ("旧版" + ext)
            legacy = b"\xef\xbb\xbf" + offline(self.store, self.key).encode()
            path.write_bytes(legacy)
            key = studio.import_path(self.other, path, reopen=True)
            self.assertEqual(self.other.portable(key), self.store.portable(self.key))
            self.assertEqual(path.read_bytes(), legacy)
            edit = dict(op="edit", base=0, request=uid(), actor="test",
                        edits=[dict(path=["slides", "p1", "notes"], value="edited")])
            studio.agent_call(self.other, "edit", dict(id=key, command=edit))
            save_working_file(self.other, key, 1)
            self.assertEqual(studio.import_path(self.other, path, reopen=True), key)
            self.assertEqual(path.read_bytes().startswith(htmlppt.MAGIC), ext == ".htmlppt")
            fresh = studio.import_path(self.store, path)
            self.assertEqual(self.store.state(fresh)["deck"]["slides"]["p1"]["notes"], "edited")
            with self.other.db() as db:
                fps = {r[0] for r in db.execute("SELECT fingerprint FROM opened_sources WHERE deck=?", (key,))}
            verify_source(path, fps)
            if ext == ".html":
                self.assertIn("Classpage.playOffline()", path.read_text("utf8"))

    def test_legacy_missing_assets_rejected_in_both_warm_and_empty_stores(self):
        from portable import offline_json
        complete = offline(self.store, self.key)
        assets = self.store.portable(self.key)["assets"]
        for aid in assets:
            partial = {k:v for k,v in assets.items() if k != aid}
            changed = complete.replace(offline_json(assets), offline_json(partial))
            for store in (self.store, self.other):
                with self.subTest(id=aid), self.assertRaises(ValueError):
                    read_html(store, changed, "legacy.htmlppt")
        broken = complete.replace(assets[list(assets)[-1]], "data:image/png;base64,YQ==")
        with self.assertRaises(ValueError):
            read_html(self.other, broken, "legacy.html")
        self.assert_empty()

    def test_binary_must_not_be_silently_rewritten_as_html(self):
        bad = self.path.with_suffix(".html")
        bad.write_bytes(self.native())
        with self.assertRaisesRegex(ValueError, "htmlppt"):
            studio.import_path(self.other, bad, reopen=True)
        self.assert_empty()

    def test_mcp_export_idempotence_html_default_conflict_and_interop(self):
        args = dict(id=self.key, directory=str(self.root))
        html = Path(studio.agent_call(self.store, "export", args)["file"])
        self.assertEqual(html.suffix, ".html")
        loaded = read_html(self.other, html.read_text("utf8"), html.name)
        self.assertEqual(self.other.portable(loaded), self.store.portable(self.key))
        args["format"] = "htmlppt"
        dest = Path(studio.agent_call(self.store, "export", args)["file"])
        expected = self.native()
        self.assertEqual(dest.read_bytes(), expected)
        studio.agent_call(self.store, "export", args)
        self.assertEqual(dest.read_bytes(), expected)
        dest.write_bytes(b"external")
        with self.assertRaises(ValueError):
            studio.agent_call(self.store, "export", args)
        self.assertEqual(dest.read_bytes(), b"external")
        self.assertEqual(list(self.root.glob(".keye-*")), [])

    def test_agent_edit_undo_redo_and_save_then_open_in_an_empty_library(self):
        self.path.write_bytes(self.native())
        key = studio.agent_call(self.other, "import", {"path": str(self.path)})["id"]
        for rev, op in enumerate(("edit", "undo", "redo")):
            cmd = dict(op=op, request=uid(), actor="agent", base=rev)
            if not rev:
                cmd["edits"] = [dict(path=["slides", "p1", "title"], value="new title")]
            args = dict(id=key, command=cmd)
            result = studio.agent_call(self.other, "edit", args)
            self.assertEqual(result["revision"], rev + 1)
            self.assertEqual(studio.agent_call(self.other, "edit", args), result)
            self.assertEqual(self.other.state(key)["deck"]["slides"]["p1"]["title"] == "new title", rev != 1)
        dest = self.root / "saved.htmlppt"
        copy = save_working_file(self.other, key, 3, dest)
        restored = Store(self.root / "fresh.sqlite")
        other = studio.import_path(restored, dest, reopen=True)
        self.assertEqual(restored.portable(other), self.other.portable(copy["id"]))
        self.assertEqual(self.path.read_bytes(), self.native())

    def test_component_library_must_be_present_even_when_already_cached(self):
        deck = blank("interactive")
        add_element(deck["slides"]["p1"], element("component", html="<canvas></canvas>",
                    parameters={}, actions=[], dependencies=["three"]))
        key = self.store.create(deck)
        doc = self.store.state(key)["deck"]
        self.assertEqual(doc["format"], "classpage/2")
        with self.store.db() as db, self.path.open("wb") as out:
            stream_htmlppt(out, db, doc)
        second = studio.import_path(self.other, self.path)
        self.assertEqual(self.other.portable(second), self.store.portable(key))
        entries = unpack(self.path.read_bytes())
        aid = next(iter(self.other.portable(second)["assets"]))
        del entries["assets/" + aid]
        self.path.write_bytes(repack(entries.items()))
        with self.assertRaises(ValueError):
            studio.import_path(self.other, self.path)
        self.assertEqual(len(self.other.library()), 1)

    def test_invalid_packages_rollback_every_entry(self):
        raw = self.native()
        entries = unpack(raw)
        manifest = json.loads(entries["manifest.json"])
        last = "assets/" + sorted(self.media)[-1]
        def changed_manifest(**args):
            return {**entries, "manifest.json":encode({**manifest, **args})}
        mime = dict(manifest["assets"])
        mime[self.font] = "text/javascript"
        cases = {
            "version": changed_manifest(format="keye-htmlppt/2"),
            "mime": changed_manifest(assets=mime),
            "bad document": {**entries, "deck.json": b"{}"},
            "last asset": {**entries, last: b"wrong"},
            "missing": {k:v for k,v in entries.items() if k != last},
            "undeclared": {**entries, "assets/" + "1"*64: b"x"},
            "path": {**entries, "../invalid": b"x"},
            "duplicate key": {**entries, "manifest.json": b'{"assets":{},' + entries["manifest.json"][1:]},
        }
        packages = {label:repack(data.items()) for label, data in cases.items()}
        packages.update(duplicate=repack([*entries.items(), ("deck.json", b"{}")]),
                        truncated=raw[:-1], trailing=raw + b"junk", bad_header=raw[:10])
        needle = next(iter(self.media.values()))
        packages["crc"] = raw.replace(needle, b"?" + needle[1:], 1)
        for case, bad in packages.items():
            with self.subTest(case=case), self.assertRaises(ValueError):
                self.path.write_bytes(bad)
                studio.import_path(self.other, self.path, reopen=True)
            self.assert_empty()

    def test_limits_and_cancellation_rollback(self):
        raw = self.native()
        for field in ("MAX_TOTAL", "MAX_ASSETS", "MAX_MANIFEST", "MAX_DECK", "MAX_ASSET"):
            with self.subTest(field=field), patch.object(htmlppt, field, 1):
                with self.assertRaises(ValueError):
                    read_htmlppt(io.BytesIO(raw))
                with self.assertRaises(ValueError):
                    self.native()
        calls = []
        def cancel():
            calls.append(1)
            if len(calls) == 2:
                raise CancelledError()
        with self.assertRaises(CancelledError):
            htmlppt.read_document(self.other, io.BytesIO(raw), self.path.name, poll=cancel)
        self.assert_empty()

    def test_file_changed_during_open_rolls_back_assets(self):
        raw = self.native()
        self.path.write_bytes(b"replaced")
        with self.assertRaises(Conflict):
            htmlppt.read_document(self.other, io.BytesIO(raw), self.path.name, reopen=True,
                                  working_file=(self.path, hashlib.sha256(raw).hexdigest()))
        self.assert_empty()

    def test_damaged_file_or_resident_asset_cannot_hide_corruption(self):
        self.path.write_bytes(self.native())
        key = studio.import_path(self.other, self.path, reopen=True)
        before = self.other.state(key)
        self.path.write_bytes(self.path.read_bytes()[:-5])
        self.assertIn("已保留库内版本", refresh_working_file(self.other, key))
        self.assertEqual(self.other.state(key), before)
        self.path.write_bytes(self.native())
        with self.other.db() as db:
            db.execute("UPDATE assets SET content=zeroblob(length(content)) WHERE id=?", (self.font,))
        with self.assertRaises(ValueError):
            studio.import_path(self.other, self.path)
        self.assertEqual(len(self.other.library()), 1)

    def test_missing_or_tampered_source_never_publishes(self):
        dest = self.root / "partial.htmlppt"
        with self.store.db() as db:
            db.execute("UPDATE assets SET content=? WHERE id=?", (b"changed", self.font))
        with self.assertRaises(ValueError):
            save_working_file(self.store, self.key, 0, dest)
        self.assertFalse(dest.exists())
        self.assertEqual(len(self.store.library()), 1)
        self.assertEqual(list(self.root.glob(".keye-*")), [])

    def test_knowledge_plugin_export_and_import_preserve_native_bytes_and_grants(self):
        from plugin.kb_files import Access, export_document, import_documents
        folder = self.root / "granted"
        folder.mkdir()
        access = Access(folder, [folder])
        args = dict(id=self.key, directory=".", format="htmlppt")
        dest = Path(export_document(self.store, access, args)["file"])
        self.assertEqual(dest.read_bytes(), self.native())
        self.assertEqual(export_document(self.store, access, args)["file"], str(dest))
        key = import_documents(self.other, access, {"path":dest.name})["id"]
        self.assertEqual(self.other.portable(key), self.store.portable(self.key))
        html = Path(export_document(self.store, access, {**args, "format":"html"})["file"])
        self.assertIn("Classpage.playOffline()", html.read_text("utf8"))
        dest.write_bytes(b"\xffexternal")
        with self.assertRaisesRegex(ValueError, "内容不同"):
            export_document(self.store, access, args)
        self.assertEqual(dest.read_bytes(), b"\xffexternal")
        with self.assertRaises(ValueError):
            export_document(self.store, access, {**args, "directory":".."})
        self.assertEqual(list(folder.glob(".keye-*")), [])

    def test_http_upload_download_and_browser_save_receipts(self):
        server = studio.WorkspaceHTTPServer(("127.0.0.1", 0), studio.HTTP)
        server.token, server.store, server.worker_model = uid(), self.store, None
        worker = threading.Thread(target=server.serve_forever, args=(0.02,), daemon=True)
        worker.start()
        self.addCleanup(server.server_close)
        self.addCleanup(worker.join, 5)
        self.addCleanup(server.shutdown)

        def request(path, payload=None, status=200):
            headers = {"Authorization": "Bearer " + server.token}
            if isinstance(payload, bytes):
                headers.update({"Content-Type":"application/octet-stream", "X-Filename":quote(self.path.name),
                                "X-Studio-Open":"1"})
            elif payload is not None:
                headers["Content-Type"] = "application/json"
                payload = encode(payload)
            conn = HTTPConnection(*server.server_address, timeout=10)
            try:
                conn.request("POST" if payload is not None else "GET", path, payload, headers)
                response = conn.getresponse()
                body = response.read()
                self.assertEqual(response.status, status, body[:160])
                self.assertEqual(int(response.getheader("Content-Length")), len(body))
                return response.getheader("Content-Type"), body
            finally:
                conn.close()

        mime, data = request("/api/export/" + self.key + "?format=htmlppt")
        self.assertEqual(mime, "application/octet-stream")
        self.assertEqual(data, self.native())
        self.assertIn("text/html", request("/api/export/" + self.key)[0])
        request("/api/import-html", data[:-1], 400)
        key = json.loads(request("/api/import-html", data, 201)[1])["id"]
        self.assertEqual(json.loads(request("/api/import-html", data, 201)[1])["id"], key)
        self.assertEqual(self.store.portable(key), self.store.portable(self.key))
        copy = dict(id=key, revision=0, format="htmlppt", title="副本")
        body = request("/api/browser-copy", copy)[1]
        self.assertEqual(read_htmlppt(io.BytesIO(body))["deck"]["title"], "副本")
        body = request("/api/browser-copy", {**copy, "working":True})[1]
        receipt = dict(id=key, revision=0, name=self.path.name, digest="0"*64)
        request("/api/browser-saved", receipt, 400)
        receipt["digest"] = hashlib.sha256(body).hexdigest()
        request("/api/browser-saved", receipt)
        request("/api/browser-copy", {**copy, "revision":7}, 409)
        html = json.loads(request("/api/browser-copy", {**copy, "format":"html", "working":True})[1])["html"]
        request("/api/browser-saved", {**receipt, "name":"saved.html", "digest":hashlib.sha256(html.encode()).hexdigest()})
