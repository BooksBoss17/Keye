"""Rebuild the Keye icon family from its editable SVG layers. See README.md."""
import argparse
import base64
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
SOURCE = HERE.parents[1]
PROFILES = {"": 4096, "-16-24": 384, "-32-48": 768}
TARGETS = (
    "desktop/artwork/primary.png", "desktop/artwork/secondary.png",
    "desktop/studio.ico", "ui/htmlppt.ico",
    "ui/studio-mark.png", "ui/studio-symbol.png",
    "desktop/setup/wizard-brand.bmp", "desktop/setup/wizard-symbol.bmp",
    "site/assets/icon.png",
)


def render(out, inkscape):
    proofs = out / "proof"
    proofs.mkdir()
    for name in ("primary", "secondary"):
        for suffix, width in PROFILES.items():
            art = (HERE / "small" if suffix else HERE) / f"{name}{suffix}.svg"
            png = proofs / f"{name}{suffix}-render.png"
            subprocess.run([
                inkscape, str(art), "--export-area-page", "--export-background-opacity=0",
                "-w", str(width), "-o", str(png),
            ], check=True)
    subprocess.run(["node", str(HERE / "pack_icons.cjs"), str(out)], check=True)


def site_examples(out):
    # The demo's four scenes include their own copy of the product mark.
    # Limit replacement to these two bundled examples. Never change user decks.
    for name in ("first-presentation.html", "lesson.html"):
        relative = "site/assets/" + name
        body = (SOURCE / relative).read_bytes()
        for asset, count in (("ui/studio-mark.png", 1), ("site/assets/icon.png", 4 if name == "lesson.html" else 0)):
            old = base64.b64encode((SOURCE / asset).read_bytes())
            if body.count(old) != count:
                raise ValueError(f"Review embedded branding in {name} before rebuilding {asset}")
            body = body.replace(old, base64.b64encode((out / asset).read_bytes()))
        (out / relative).write_bytes(body)
        yield relative


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Compare files without writing to the source tree")
    parser.add_argument("--inkscape", default=os.getenv("INKSCAPE") or shutil.which("inkscape.com") or "inkscape")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="keye-icons-") as directory:
        out = Path(directory)
        render(out, args.inkscape)
        targets = [*TARGETS, *site_examples(out)]
        changed = [name for name in targets if (out / name).read_bytes() != (SOURCE / name).read_bytes()]
        if args.check and changed:
            raise SystemExit("Generated files differ: " + ", ".join(changed))
        for name in changed:
            shutil.copyfile(out / name, SOURCE / name)
        print(f"Checked {len(targets)} resources, updated {len(changed)}.")


if __name__ == "__main__":
    main()

