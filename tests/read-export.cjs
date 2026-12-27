"use strict";
// Independent, test-only decoder for locally generated fixtures. Check every
// member, but send only metadata to Node so video bytes stay out of logs.
const {execFileSync} = require("node:child_process");
const fs = require("node:fs");
const unpack = `
import hashlib, io, json, sys, zipfile
with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as z:
    meta = json.loads(z.read("manifest.json"))
    assert meta["format"] == "keye-htmlppt/1"
    deck = z.read("deck.json")
    assert hashlib.sha256(deck).hexdigest() == meta["deckSha256"]
    assert len(z.infolist()) == len(meta["assets"]) + 2
    for digest in meta["assets"]:
        with z.open("assets/" + digest) as f:
            assert hashlib.file_digest(f, "sha256").hexdigest() == digest
    print(json.dumps(dict(deck=json.loads(deck), assets=meta["assets"])))
`;

module.exports = function readExport(input, native = false) {
  const bytes = Buffer.isBuffer(input) ? input : fs.readFileSync(input);
  if (bytes.readUInt32LE(0) === 0x04034b50) {
    return JSON.parse(execFileSync(process.env.KEYE_TEST_PYTHON || "python", ["-B", "-X", "utf8", "-c", unpack],
      {input:bytes, maxBuffer:64*1024*1024, windowsHide:true, encoding:"utf8"}));
  }
  if (native) throw Error("Expected a native HTMLPPT package");
  return JSON.parse(bytes.toString("utf8").split("id='classpage-data'>")[1].split("</script>")[0]);
};
