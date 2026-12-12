const fs = require("node:fs"),
  path = require("node:path");
const sharp = require("sharp");
const root = process.argv[2];
if (!root) throw Error("Run build_icons.py with Inkscape to render the vector artwork first.");
const abs = (...x) => path.join(root, ...x);
function save(file, bytes) {
  const p = abs(file);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, bytes);
}
function packIcon(images) {
  const h = Buffer.alloc(6 + 16 * images.length);
  h.writeUInt16LE(1, 2);
  h.writeUInt16LE(images.length, 4);
  let at = h.length;
  images.forEach(([n, png], i) => {
    let p = 6 + 16 * i;
    h[p] = h[p + 1] = n % 256;
    h.writeUInt16LE(1, p + 4);
    h.writeUInt16LE(32, p + 6);
    h.writeUInt32LE(png.length, p + 8);
    h.writeUInt32LE(at, p + 12);
    at += png.length;
  });
  return Buffer.concat([h, ...images.map((row) => row[1])]);
}
async function wizard(mark, size, w, h, background) {
  const pixels = await sharp({ create: { width: w, height: h, channels: 3, background } })
    .composite([{ input: mark, top: Math.floor((h - size) / 2), left: Math.floor((w - size) / 2) }])
    .removeAlpha()
    .raw()
    .toBuffer();
  const stride = (w * 3 + 3) & ~3,
    b = Buffer.alloc(54 + stride * h);
  b.write("BM");
  b.writeUInt32LE(b.length, 2);
  b.writeUInt32LE(54, 10);
  b.writeUInt32LE(40, 14);
  b.writeInt32LE(w, 18);
  b.writeInt32LE(h, 22);
  b.writeUInt16LE(1, 26);
  b.writeUInt16LE(24, 28);
  b.writeUInt32LE(stride * h, 34);
  b.writeUInt32LE(3780, 38);
  b.writeUInt32LE(3780, 42);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let p = 54 + (h - 1 - y) * stride + 3 * x;
      let q = (y * w + x) * 3;
      b[p] = pixels[q + 2];
      b[p + 1] = pixels[q + 1];
      b[p + 2] = pixels[q];
    }
  return b;
}
function areaResize(data, N, n, margin) {
  // Exact pixel coverage, with premultiplied alpha. No negative filter lobes.
  const out = Buffer.alloc(n * n * 4);
  const scale = N / (n - 2 * margin);
  const xs = Array.from({ length: n }, (_, x) => [(x - margin) * scale, (x + 1 - margin) * scale]);
  for (let y = 0; y < n; y++) {
    const [y0, y1] = xs[y];
    for (let x = 0; x < n; x++) {
      const [x0, x1] = xs[x];
      let alpha = 0,
        r = 0,
        g = 0,
        b = 0;
      for (let j = Math.max(0, Math.floor(y0)), j1 = Math.min(N, Math.ceil(y1)); j < j1; j++) {
        let dy = Math.min(j + 1, y1) - Math.max(j, y0);
        for (let i = Math.max(0, Math.floor(x0)), i1 = Math.min(N, Math.ceil(x1)); i < i1; i++) {
          let p = 4 * (j * N + i);
          let w = dy * (Math.min(i + 1, x1) - Math.max(i, x0)) * data[p + 3];
          alpha += w;
          r += w * data[p];
          g += w * data[p + 1];
          b += w * data[p + 2];
        }
      }
      const t = 4 * (y * n + x);
      const a = Math.round(alpha / (scale * scale));
      if (a > 0) {
        out[t] = Math.round(r / alpha);
        out[t + 1] = Math.round(g / alpha);
        out[t + 2] = Math.round(b / alpha);
        out[t + 3] = a;
      }
    }
  }
  return out;
}
async function exportOne(name) {
  const app = name === "primary";
  const small = [16, 20, 24],
    mid = [32, 40, 48],
    regular = [64, 96, 128, 256];
  const all = [...small, ...mid, ...regular];
  const scaled = new Map(),
    pool = {};
  for (const suffix of ["", "-16-24", "-32-48"]) {
    const { data, info } = await sharp(abs("proof", name + suffix + "-render.png"))
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    pool[suffix] = { data, N: info.width };
  }
  for (let size of [...all, 214, 2048]) {
    const mode = small.includes(size) ? "-16-24" : mid.includes(size) ? "-32-48" : "";
    const src = pool[mode];
    let margin = 0;
    // Snap the app tile to whole pixels and leave one pixel clear at the smallest sizes.
    if (app && size <= 64)
      margin = (size - ((size - 2 * Math.max(1, Math.round(0.047 * size))) * 1024) / 932) / 2;
    if (!app && size <= 24) margin = 0.58;
    const data = areaResize(src.data, src.N, size, margin);
    const png = await sharp(data, { raw: { width: size, height: size, channels: 4 } })
      .png({ compressionLevel: 9 })
      .toBuffer();
    scaled.set(size, png);
    if (size === 2048) save("desktop/artwork/" + name + ".png", png);
    if (app && size === 256) save("site/assets/icon.png", png);
    if (size === 128) save("ui/" + (app ? "studio-mark.png" : "studio-symbol.png"), png);
  }
  const icon = packIcon(all.map((n) => [n, scaled.get(n)]));
  save(app ? "desktop/studio.ico" : "ui/htmlppt.ico", icon);
  const bmp = app
    ? await wizard(scaled.get(214), 214, 328, 628, "#edf5ff")
    : await wizard(scaled.get(96), 96, 110, 110, "#ffffff");
  save("desktop/setup/" + (app ? "wizard-brand.bmp" : "wizard-symbol.bmp"), bmp);
  console.log(
    name,
    scaled.get(2048).length,
    "bytes PNG,",
    icon.length,
    "bytes ICO,",
    bmp.length,
    "bytes BMP",
  );
}
Promise.all(["primary", "secondary"].map(exportOne)).catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
