// Use only against an isolated local studio. No model or agent is contacted.
"use strict";
const { chromium } = require(process.env.STUDIO_PLAYWRIGHT || "playwright-core");
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const [home, out] = process.argv.slice(2);
const desktop = Boolean(process.env.STUDIO_CDP);
const report = { desktop, errors: [] };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function check(page) {
  page.on("pageerror", e => report.errors.push(e.message));
  page.setDefaultTimeout(8000);
  const guard = page.locator("#prefHoldEnter");
  const layers = page.locator("#prefSendSelection");
  const ready = () => page.waitForSelector("#prefHoldEnter:enabled");
  const openSettings = async home => {
    await page.click(home ? "#homeSettings" : "#settings");
    await page.click(home ? "#librarySettings-tab-agent" : "#editorSettings-tab-agent");
    await ready();
  };
  await openSettings(true);
  assert(await guard.isChecked() && await layers.isChecked());
  await guard.uncheck(); await ready();
  assert(!await guard.isChecked() && await layers.isChecked());
  await page.keyboard.press("Escape");
  await page.click("#newDeck");
  await page.fill("#newName", "回车保护验证");
  await page.click("#createForm [type=submit]");
  await page.waitForFunction(()=>typeof S!=="undefined" && S && docId && SessionDock.ready);
  if (!desktop) {
    const {ensureConnected}=require("./editor-session-fixture.cjs");
    const url=new URL(JSON.parse(fs.readFileSync(path.join(home,"session.json"))).url);
    await ensureConnected(home,page,await page.evaluate(()=>docId),url);
  }
  const msg = page.locator("#message");
  const sent = () => page.evaluate(() => SessionDock.history.map(item => item.message));
  const fill = async text => {
    await msg.fill(text);
    await page.waitForSelector("#sendFeedback:enabled");
  };
  const delivered = () => page.waitForFunction(() => !feedbackSending && !document.querySelector("#message").value);
  const kb = page.keyboard;
  await fill("立即发送");
  await kb.down("Enter");
  await delivered();
  await kb.down("Enter"); await kb.up("Enter");
  assert.deepEqual(await sent(), ["立即发送"]);
  report.offImmediate = true;

  await openSettings(false);
  assert(!await guard.isChecked());
  await guard.check(); await ready();
  assert(await guard.isChecked() && await layers.isChecked());
  await page.locator("#editorSettings").screenshot({path: path.join(out, "preferences.png")});
  await kb.press("Escape");
  await page.reload(); await page.waitForSelector("#message:enabled");
  assert.match(await msg.getAttribute("title"), /0\.7/);
  report.persisted = true;

  const draft = "还在写的草稿";
  await fill(draft);
  await kb.down("Enter");
  await delay(360);
  assert.deepEqual(await sent(), ["立即发送"]);
  await kb.down("Enter"); // OS auto-repeat
  await page.waitForSelector("#toast:not([hidden])");
  report.cancel = await page.locator("#toast").innerText();
  assert.match(report.cancel, /取消发送/);
  await kb.down("Enter"); await kb.up("Enter");
  assert.equal(await msg.inputValue(), draft);
  assert.deepEqual(await sent(), ["立即发送"]);
  for (const extra of [{isComposing:true}, {keyCode:229}, {repeat:true}]) {
    await msg.dispatchEvent("keydown", {key:"Enter", code:"Enter", ...extra});
    await msg.dispatchEvent("keyup", {key:"Enter", code:"Enter"});
  }
  await kb.down("Enter"); await msg.evaluate(e => e.blur()); await msg.focus(); await kb.up("Enter");
  await kb.down("Enter"); await msg.dispatchEvent("compositionstart");
  await msg.dispatchEvent("compositionend"); await kb.up("Enter");
  assert.equal(await msg.inputValue(), draft);
  assert.deepEqual(await sent(), ["立即发送"]);
  report.imeAndBlur = true;

  await msg.press("End"); await msg.press("Control+Enter");
  assert.equal(await msg.inputValue(), draft+"\n");
  await msg.press("Control+z"); assert.equal(await msg.inputValue(), draft);
  await msg.press("End"); await msg.press("Control+Enter");
  await kb.insertText("第二行");
  await kb.down("Enter"); await delay(80);
  assert.equal(await msg.inputValue(), draft+"\n第二行");
  await kb.up("Enter"); await delivered();
  report.shortAndNewline = true;
  await fill("按钮发送");
  await page.click("#sendFeedback"); await delivered();
  await fill("临界测试");
  // Delayed event loop: keyup can arrive before the timer is processed.
  const timed = ms => msg.evaluate((box, ms) => {
    for (const type of ["keydown","keyup"]) {
      const evt = new KeyboardEvent(type, {key:"Enter",code:"Enter",bubbles:true,cancelable:true});
      Object.defineProperty(evt, "timeStamp", {value:1000+(type==="keyup" ? ms : 0)});
      box.dispatchEvent(evt);
    }
  }, ms);
  await timed(700); await delay(150);
  assert.equal(await msg.inputValue(), "临界测试");
  await timed(699); await delivered();
  report.boundary = true;

  if (!desktop) {
    const second = await page.context().newPage();
    await second.goto(new URL("/", page.url()).href);
    await second.click("#homeSettings"); await second.click("#librarySettings-tab-agent");
    await second.waitForSelector("#prefHoldEnter:enabled");
    for (const value of [false, true]) {
      await second.locator("#prefHoldEnter").setChecked(value);
      await second.waitForSelector("#prefHoldEnter:enabled");
      await page.bringToFront();
      await page.waitForFunction(v => document.querySelector("#message").title.includes("0.7") === v, value);
    }
    await second.close(); report.sync = true;
  }
  report.messages = await sent();
  assert.deepEqual(report.messages.slice().sort(), ["立即发送",draft+"\n第二行","按钮发送","临界测试"].sort());
  assert.deepEqual(report.errors, []);
  report.pass = true;
}
(async () => {
  let browser;
  fs.mkdirSync(out, {recursive:true});
  try {
    if (desktop) {
      for (let tries=0; !browser && tries<50; tries++) {
        try { browser = await chromium.connectOverCDP(process.env.STUDIO_CDP, {timeout:900}); }
        catch { await delay(200); }
      }
      const ctx = browser.contexts()[0];
      await check(ctx.pages()[0] || await ctx.waitForEvent("page"));
    } else {
      browser = await chromium.launch({channel:"msedge"});
      const context = await browser.newContext({viewport:{width:1366,height:820}});
      const page = await context.newPage();
      await page.goto(JSON.parse(fs.readFileSync(path.join(home,"session.json"))).url);
      await check(page);
    }
  } finally {
    await browser?.close();
    fs.writeFileSync(path.join(out,"enter.json"),JSON.stringify(report,null,2));
    console.log(report);
  }
})().catch(e => { console.error(e); process.exitCode=1; });
