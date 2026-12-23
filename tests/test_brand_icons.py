"""Exercise the checked-in artwork without requiring the vector drawing tools."""
import base64
import struct
import sys
import unittest
from pathlib import Path
from xml.etree import ElementTree


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from deck import blank
from portable import offline_pack

ART = ROOT / "desktop/artwork"
UI = ROOT / "ui"
SIZES = (16, 20, 24, 32, 40, 48, 64, 96, 128, 256)


class BrandIcons(unittest.TestCase):
    def test_windows_frames_and_ui_share_the_same_artwork(self):
        for icon, mark in (("desktop/studio.ico", "studio-mark.png"),
                           ("ui/htmlppt.ico", "studio-symbol.png")):
            data = (ROOT / icon).read_bytes()
            self.assertEqual(struct.unpack_from("<HHH", data), (0, 1, len(SIZES)))
            for index, size in enumerate(SIZES):
                with self.subTest(icon=icon, pixels=size):
                    w, h, _, _, planes, depth, length, offset = struct.unpack_from(
                        "<BBBBHHII", data, 6 + index * 16
                    )
                    self.assertEqual((w or 256, h or 256, planes, depth), (size, size, 1, 32))
                    frame = data[offset:offset + length]
                    self.assertEqual(len(frame), length)
                    self.assertEqual(frame[:8], b"\x89PNG\r\n\x1a\n")
                    self.assertEqual(struct.unpack_from(">II", frame, 16), (size, size))
                    if size == 128:
                        self.assertEqual(frame, (UI / mark).read_bytes())

    def test_editable_masters_and_small_screen_profiles(self):
        for name in ("primary", "secondary"):
            for prefix, suffix in (("", ""), ("small", "-16-24"), ("small", "-32-48")):
                root = ElementTree.parse(ART / prefix / f"{name}{suffix}.svg").getroot()
                self.assertEqual(root.get("viewBox"), "0 0 1024 1024")
                self.assertIsNone(root.find(".//{*}image"))
                ids = {node.get("id") for node in root.findall("{*}g")}
                self.assertTrue({"cover", "play", "orbit", "star"} <= ids)
                self.assertEqual("tile" in ids, name == "primary")

    def test_icons_on_each_application_page_and_offline_export(self):
        for name in ("home", "index", "show", "agent-guide"):
            page = (UI / (name + ".html")).read_text(encoding="utf8")
            self.assertRegex(page, r'<link [^>]*rel="icon"[^>]*href="/studio-mark\.png"')
            if name == "home":
                self.assertIn('src="/studio-symbol.png"', page)
            if name == "index":
                toolbar = page.split('<header class="appbar">', 1)[1].split("</header>", 1)[0]
                self.assertNotIn('src="/studio-symbol.png"', toolbar)
                self.assertNotIn('class="brand"', toolbar)
                self.assertRegex(toolbar, r'^\s*<div class="quick-group"[^>]*>\s*<button id="returnHome"')
                self.assertNotIn('id="docname"', toolbar)
                self.assertIn('aria-describedby="saved"', toolbar)
        self.assertIn('src="/studio-mark.png"', (UI / "home.html").read_text(encoding="utf8"))
        exported = offline_pack({"deck": blank("Icon check"), "assets": {}})
        expected = base64.b64encode((UI / "studio-mark.png").read_bytes()).decode("ascii")
        self.assertIn("href='data:image/png;base64," + expected + "'", exported)
