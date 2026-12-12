// Run with node show-guard.cjs. Exercise the same portable bytes in Edge
// with and without the startup script used by the desktop player.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const path = require("node:path");
const { chromium } = require(process.env.STUDIO_PLAYWRIGHT || "playwright-core");
const cwd = path.join(__dirname, "..");
const html = execFileSync("python", ["-B", "-X", "utf8", "-c", `
from deck import blank, slide, element, add_element
from portable import offline_pack
import sys
deck = blank("Selection")
add_element(deck["slides"]["p1"], element(text="Select this line of text", w=500), "label")
add_element(deck["slides"]["p1"], element("component", y=230, w=500, h=100,
    html='<input value="editable"><p>Static label</p>'), "frame")
deck["slides"]["p2"] = slide("Next")
deck["order"].append("p2")
sys.stdout.buffer.write(offline_pack({"deck": deck, "assets": {}}).encode())
`], { cwd, maxBuffer: 8 * 1024 * 1024 });
assert(!html.includes("keye-show-guard"));

async function test(browser, guarded) {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  if (guarded) await page.addInitScript({ path: path.join(cwd, "desktop/show-guard.js") });
  await page.route("https://show.test/", route => route.fulfill({ body: html, contentType: "text/html" }));
  await page.goto("https://show.test/");
  const label = page.locator('#stage [data-object="label"]');
  const state = page.locator("#controls > span");
  const first = await state.innerText();
  const { x, y } = await label.boundingBox();
  async function gesture(distance, back = false) {
    await page.mouse.move(x + 1, y + 15);
    await page.mouse.down();
    await page.mouse.move(x + 1 + distance, y + 15, { steps: 4 });
    if (back) await page.mouse.move(x + 1, y + 15);
    const selection = await page.evaluate(() => getSelection().toString());
    await page.mouse.up();
    return selection;
  }
  if (guarded) {
    assert.equal(await gesture(180), "");
    assert.equal(await state.innerText(), first);
    assert.equal(await gesture(180, true), "");
    assert.equal(await state.innerText(), first);
    const frame = page.frameLocator(".component-frame");
    assert.equal(await frame.locator("p").evaluate(el => getComputedStyle(el).userSelect), "none");
    const input = frame.locator("input");
    await input.focus();
    await page.keyboard.press("Control+a");
    await page.keyboard.insertText("updated");
    assert.equal(await input.inputValue(), "updated");
    await gesture(3);
    assert.match(await state.innerText(), /2 \/ 2/);
  } else {
    assert.match(await gesture(180), /Select/);
  }
  assert.deepEqual(errors, []);
  await page.close();
}

(async () => {
  const browser = await chromium.launch({ channel: "msedge" });
  try {
    await test(browser, false);
    await test(browser, true);
    console.log("PASS: browser text selection, desktop drag, small click and frame input");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
