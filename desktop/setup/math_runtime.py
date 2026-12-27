"""Prepare the pinned Windows MTEF reader for Keye's embedded CPython."""
import hashlib
import io
import json
from pathlib import Path
import shutil
import sys
import urllib.request
from zipfile import ZipFile


def prepare(target, cache, abi, manifest='math_packages.json'):
    cache.mkdir(parents=True, exist_ok=True)
    packages=json.loads(Path(__file__).with_name(manifest).read_text("utf8"))
    for name,(url,digest) in packages.items():
        if name.startswith(("lxml-", "pillow-")) and f"-{abi}-{abi}-" not in name:
            continue
        path=cache/name
        data=path.read_bytes() if path.is_file() else None
        if data is None or hashlib.sha256(data).hexdigest()!=digest:
            with urllib.request.urlopen(url,timeout=90) as response:
                data=response.read()
            if hashlib.sha256(data).hexdigest()!=digest:
                raise ValueError("Unexpected digest for "+name)
            path.write_bytes(data)
        with ZipFile(io.BytesIO(data)) as archive:
            for member in archive.infolist():
                if member.is_dir():
                    continue
                filename=member.filename
                if name.startswith("uharfbuzz-") and filename.endswith("_harfbuzz_test.pyd"):
                    continue
                if name.startswith("pypdfium2-") and filename.startswith("pypdfium2_cli/"):
                    continue
                if name=="mathtypejx.zip":
                    relative=filename.split("/",1)[-1]
                    if relative=="LICENSE":
                        filename="keye_mtef/LICENSE"
                    elif relative.startswith("src/mathtypejx/mtef/"):
                        filename="keye_mtef/"+relative[len("src/mathtypejx/mtef/"):]
                    else:
                        continue
                dest=(target/filename).resolve()
                if not dest.is_relative_to(target.resolve()):
                    raise ValueError("Invalid archive member")
                dest.parent.mkdir(parents=True, exist_ok=True)
                with archive.open(member) as source,dest.open("wb") as out:
                    shutil.copyfileobj(source,out)


if __name__=="__main__":
    prepare(Path(sys.argv[1]),Path(sys.argv[2]),sys.argv[3])
    prepare(Path(sys.argv[1]),Path(sys.argv[2]),sys.argv[3],"attachment_packages.json")
    prepare(Path(sys.argv[1]),Path(sys.argv[2]),sys.argv[3],"font_packages.json")

