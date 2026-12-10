"""Publish the latest official Windows installer to the static site after verification."""
import argparse
import hashlib
import json
import os
import re
import shutil
import tempfile
from pathlib import Path
from urllib.request import Request, urlopen

REPO = "BooksBoss17/Keye"
API = f"https://api.github.com/repos/{REPO}"
INSTALLER = "Keye-Setup-x64.exe"
SUMS = "SHA256SUMS.txt"


def request(url, accept):
    return urlopen(Request(url, headers={"Accept": accept, "User-Agent": "Keye-Site"}), timeout=60)


def verify(folder, assets):
    for name in (INSTALLER, SUMS):
        path = folder / name
        with path.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        if path.stat().st_size != assets[name]["size"] or "sha256:" + digest != assets[name]["digest"]:
            raise ValueError(f"Release asset mismatch: {name}")
    expected = assets[INSTALLER]["digest"].removeprefix("sha256:")
    lines = (folder / SUMS).read_text("utf-8-sig").splitlines()
    entries = [parts for line in lines if len(parts := line.split()) == 2 and parts[1].lstrip("*") == INSTALLER]
    if len(entries) != 1 or entries[0][0].lower() != expected:
        raise ValueError("Installer does not match the published SHA256SUMS.txt")
    return expected


def sync(site, source):
    # Native schedulers serialize this job. Refuse a second concurrent site writer.
    lock = site.parent / ".classpage-site-sync.lock"
    with lock.open("a+b") as handle:
        if os.name == "nt":
            import msvcrt
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        with request(API + "/releases/latest", "application/vnd.github+json") as response:
            release = json.load(response)
        tag = release["tag_name"]
        if release["draft"] or release["prerelease"] or not re.fullmatch(r"v\d+\.\d+\.\d+", tag):
            raise ValueError("Expected a stable version tag")
        assets = {asset["name"]: asset for asset in release["assets"]}
        downloads = site / "downloads"
        downloads.mkdir(exist_ok=True)
        target = downloads / tag
        with tempfile.TemporaryDirectory(dir=site.parent, prefix=".classpage-release-") as tmp:
            stage = Path(tmp)
            if target.exists():
                digest = verify(target, assets)
            else:
                folder = stage / tag
                folder.mkdir()
                for name in (INSTALLER, SUMS):
                    if source:
                        shutil.copyfile(source / name, folder / name)
                    else:
                        url = API + "/releases/assets/" + str(int(assets[name]["id"]))
                        with request(url, "application/octet-stream") as incoming, (folder / name).open("wb") as out:
                            shutil.copyfileobj(incoming, out)
                digest = verify(folder, assets)
                folder.rename(target)
            metadata = {
                "tag": tag, "bytes": assets[INSTALLER]["size"], "sha256": digest,
                "file": f"downloads/{tag}/{INSTALLER}", "url": f"https://github.com/{REPO}/releases/tag/{tag}",
                "date": release["published_at"][:10], "notes": (release["body"] or "").strip().replace("课件", "幻灯片"),
            }
            manifest = stage / "release.js"
            manifest.write_text("window.classpageRelease = " + json.dumps(metadata, ensure_ascii=True, indent=2) + ";\n", encoding="utf8")
            os.replace(manifest, site / "release.js")
        print(f"{tag}  {digest}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--site", type=Path, default=Path(__file__).resolve().parents[1] / "site")
    parser.add_argument("--asset-dir", type=Path, help="Verify locally fetched official assets before publishing")
    args = parser.parse_args()
    sync(args.site.resolve(), args.asset_dir)
