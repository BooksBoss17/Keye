"""Assemble the verified, offline-ready Windows ACP runtime from published inputs."""
import hashlib
import io
import json
import os
from pathlib import Path
import sys
import tarfile
import tempfile
import time
import urllib.request
import zipfile


def digest(data):
    return hashlib.sha256(data).hexdigest()


def fetch(spec, cache):
    path = cache / spec["file"]
    if path.is_file():
        data = path.read_bytes()
    else:
        for attempt in range(3):
            try:
                with urllib.request.urlopen(spec["url"], timeout=90) as response:
                    data = response.read()
                break
            except OSError:
                if attempt == 2:
                    raise
                time.sleep(2 ** attempt)
        if digest(data) != spec["archive_sha256"]:
            raise ValueError("Download failed integrity check: " + path.name)
        with tempfile.NamedTemporaryFile(dir=cache, delete=False) as temp:
            temp.write(data)
        os.replace(temp.name, path)
    if digest(data) != spec["archive_sha256"]:
        raise ValueError("Cache integrity check failed: " + path.name)
    if spec["member"]:
        with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as package:
            item = package.getmember(spec["member"])
            if not item.isfile():
                raise ValueError("Expected a regular file: " + item.name)
            data = package.extractfile(item).read()
    if digest(data) != spec["sha256"]:
        raise ValueError("Platform file mismatch: " + spec["path"])
    return data


def assemble(payload, cache):
    source = Path(__file__).resolve().parent
    manifest = json.loads((source / "native_packages.json").read_bytes())
    archive = source / manifest["resources"]
    if digest(archive.read_bytes()) != manifest["resources_sha256"]:
        raise ValueError("Bundled ACP resources failed verification")
    cache.mkdir(parents=True, exist_ok=True)
    binaries = [(item["path"], fetch(item, cache)) for item in manifest["binaries"]]
    target = payload.resolve() / "native"
    target.mkdir()

    def write(name, data):
        dest = (target / name).resolve()
        if not dest.is_relative_to(target) or dest.exists():
            raise ValueError("Invalid or duplicate resource: " + name)
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)

    with zipfile.ZipFile(archive) as package:
        if len(package.infolist()) != manifest["files"]:
            raise ValueError("Incomplete ACP resources")
        for entry in package.infolist():
            write(entry.filename, package.read(entry))
    for name, data in binaries:
        write(name, data)
    packages = json.loads((target / "PACKAGES.json").read_bytes())
    if len(packages) != 230 or not all((target / key).is_file() for key in (
        "THIRD_PARTY.txt", "NODE-LICENSE", "node.exe", "node_modules/@deepseek-ai/dsh/lib/bin.js"
    )):
        raise ValueError("Incomplete ACP runtime")


if __name__ == "__main__":
    assemble(Path(sys.argv[1]), Path(sys.argv[2]))
