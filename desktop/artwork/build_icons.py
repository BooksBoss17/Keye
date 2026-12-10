"""Regenerate Keye's app icons, document icon and installer artwork (Pillow)."""
from pathlib import Path

from PIL import Image

HERE = Path(__file__).resolve().parent
DESKTOP = HERE.parent
UI = DESKTOP.parent / "ui"
SIZES = (16, 20, 24, 32, 40, 48, 64, 96, 128, 256)


def export(master, browser_image, windows_icon, wizard_file, size, mark_size, background):
    with Image.open(HERE / master) as art:
        def resized(edge):
            return art.resize((edge, edge), Image.Resampling.LANCZOS)

        resized(128).save(UI / browser_image, optimize=True)
        resized(256).save(windows_icon, sizes=[(edge, edge) for edge in SIZES])
        canvas = Image.new("RGB", size, background)
        mark = resized(mark_size)
        canvas.paste(mark, ((size[0] - mark_size) // 2, (size[1] - mark_size) // 2), mark)
        canvas.save(DESKTOP / "setup" / wizard_file)


if __name__ == "__main__":
    export("primary.png", "studio-mark.png", DESKTOP / "studio.ico",
           "wizard-brand.bmp", (328, 628), 214, "#edf5ff")
    export("secondary.png", "studio-symbol.png", UI / "htmlppt.ico",
           "wizard-symbol.bmp", (110, 110), 96, "white")

