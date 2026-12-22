/* Run with the path to an exported, two-page, no-animation test deck.
   Set STUDIO_CDP to run the same interactions in its open desktop player. */
const assert = require("node:assert/strict");
const { pathToFileURL } = require("node:url");
const path = require("node:path");
const { chromium } = require(process.env.STUDIO_PLAYWRIGHT || "playwright-core");

async function check(page, desktop) {
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const button = name => page.getByRole("button", { name, exact: true });
  const layer = page.locator(".presenter-ink");
  const status = page.locator(".show-controls > span");
  const pixel = (x, y) => layer.evaluate((c, [x, y]) =>
    Array.from(c.getContext("2d").getImageData(Math.floor(c.width * x), Math.floor(c.height * y), 1, 1).data), [x,y]);
  const point = async (x,y) => {
    const r = await layer.boundingBox();
    return [r.x + x*r.width, r.y + y*r.height];
  };
  await button("展开放映控制").click();
  await button("画笔").click();
  assert.equal(await page.locator(".ink-settings").isVisible(), false);
  assert.equal(await button("画笔").getAttribute("aria-pressed"), "true");
  await button("画笔设置").click();
  await button("蓝色").click();
  for (const [name, width] of [["细", "2"], ["中", "4"], ["粗", "10"]]) {
    await button(name).click();
    assert.equal(await page.getByRole("slider").inputValue(), width);
  }
  await page.getByRole("slider").fill("12");
  await page.getByRole("slider").press("ArrowRight");
  assert.equal(await page.getByRole("slider").inputValue(), "13");
  await page.mouse.move(...await point(.2,.4));
  await page.mouse.down();
  await page.mouse.move(...await point(.8,.4), {steps:20});
  await page.mouse.up();
  assert.deepEqual(await pixel(.5,.4), [83,154,255,255]);
  assert.equal((await pixel(.5,.4+5/540))[3],255);
  assert.equal((await pixel(.5,.4+9/540))[3],0);
  await page.mouse.wheel(0,120);
  assert.match(await status.innerText(), /1 \/ 2/);
  await button("擦除").click();
  assert.equal(await page.locator(".ink-settings").isVisible(), false);
  assert.equal(await button("橡皮擦设置").getAttribute("aria-expanded"), "false");
  await page.mouse.move(...await point(.5,.3));
  await page.mouse.down();
  await page.mouse.move(...await point(.5,.5), {steps:8});
  await page.mouse.up();
  assert.equal((await pixel(.5,.4))[3],0);
  assert.equal((await pixel(.3,.4))[3],255);
  await button("下一步").last().click();
  assert.equal((await pixel(.3,.4))[3],0);
  async function drag(x1,y1,x2,y2,steps=1) {
    await page.mouse.move(...await point(x1,y1));
    await page.mouse.down();
    await page.mouse.move(...await point(x2,y2), {steps});
    await page.mouse.up();
  }
  await button("画笔设置").click();
  await button("中").click();
  await drag(.2,.4,.8,.4,12);
  await drag(.65,.2,.65,.6,12);
  await button("橡皮擦设置").click();
  assert.equal(await page.getByRole("slider",{name:"擦除直径"}).inputValue(), "20");
  await button("像素擦除").click();
  await page.getByRole("slider",{name:"擦除直径"}).fill("64");
  await page.mouse.move(...await point(.4,.4));
  assert.ok(await layer.evaluate(c=>getComputedStyle(c).cursor.includes("image/svg+xml")));
  const ring = await page.locator(".ink-erase-ring").boundingBox();
  const [cx,cy] = await point(.4,.4);
  const actualScale = (await layer.boundingBox()).width / 960;
  assert.ok(Math.abs(ring.width - 64*actualScale) < 1);
  assert.ok(Math.hypot(ring.x + ring.width/2 - cx, ring.y + ring.height/2 - cy) < 2*actualScale+1);
  await page.mouse.click(...await point(.4,.4));
  assert.equal((await pixel(.4+28/960,.4))[3],0);
  assert.ok((await pixel(.4+36/960,.4))[3]>0);
  await button("橡皮擦设置").click();
  await button("按笔画擦除").click();
  await page.getByRole("slider",{name:"擦除直径"}).fill("8");
  await page.mouse.click(...await point(.4,.4));
  assert.ok((await pixel(.3,.4))[3]>0, "an already erased gap cannot select a stroke");
  await drag(.3,.25,.3,.55);
  assert.equal((await pixel(.75,.4))[3],0, "both fragments of the same stroke disappear");
  assert.ok((await pixel(.65,.5))[3]>0, "the crossing stroke survives");
  await page.mouse.click(...await point(.65,.5));
  assert.equal((await pixel(.65,.3))[3],0, "tap erases entire stroke");
  await button("上一步").first().click();
  assert.equal((await pixel(.3,.4))[3],255);
  assert.equal((await pixel(.5,.4))[3],0);

  if (!desktop) {
    await page.setViewportSize({width:640,height:640});
    await page.waitForFunction(() => Math.abs(document.querySelector(".presenter-ink").getBoundingClientRect().width - 640) < 1);
    await button("画笔设置").click();
    await page.getByRole("slider").fill("2");
    const cdp = await page.context().newCDPSession(page);
    const [x,y] = await point(.25,.7);
    const bounds = await layer.boundingBox();
    async function touch(type, offsets) {
      await cdp.send("Input.dispatchTouchEvent", {type,
        touchPoints: offsets.map(([dx,dy], id) => ({x:x+dx,y:y+dy,id:id+1}))});
    }
    await touch("touchStart", [[0,0]]);
    for (let i=0; i<12; i++) await touch("touchMove", [[0.55*(-1)**i,0.55*(-1)**i]]);
    await touch("touchEnd", []);
    assert.equal((await pixel(.25,.7))[3]>0,true);
    assert.equal((await pixel(.25+3/640,.7))[3],0);
    await touch("touchStart", [[0,-20]]);
    await touch("touchStart", [[0,-20],[90,36]]);
    await touch("touchMove", [[30,-20],[95,36]]);
    await touch("touchCancel", []);
    const secondTouch = [.25+90/bounds.width,.7+36/bounds.height];
    assert.equal((await pixel(...secondTouch))[3],0);
    await touch("touchStart", [[90,36]]);
    await touch("touchEnd", []);
    assert.ok((await pixel(...secondTouch))[3]>0);
    assert.equal((await pixel(.3,.4))[3],255);
    await page.setViewportSize({width:390,height:620});
    await button("画笔设置").click();
    const panel = await page.locator(".ink-settings").boundingBox();
    assert.ok(panel.x>=0 && panel.x+panel.width<=390);
    await button("画笔设置").click();
  } else {
    await button("画笔").click();
  }
  await button("画笔").click();
  assert.equal(await button("画笔").getAttribute("aria-pressed"),"false");
  await page.mouse.click(...await point(.6,.5));
  assert.match(await status.innerText(), /2 \/ 2/);
  assert.deepEqual(errors, []);
}

(async () => {
  const desktop = !!process.env.STUDIO_CDP;
  const browser = desktop
    ? await chromium.connectOverCDP(process.env.STUDIO_CDP)
    : await chromium.launch({channel:"msedge"});
  try {
    const page = desktop ? browser.contexts()[0].pages()[0] : await browser.newPage({
      viewport:{width:960,height:540}, hasTouch:true,
    });
    if (!desktop) await page.goto(pathToFileURL(path.resolve(process.argv[2])).href);
    await check(page, desktop);
    if (desktop) {
      await page.getByRole("button",{name:"退出",exact:true}).click();
      await page.getByRole("button",{name:"否，不保存",exact:true}).click();
    }
    console.log(desktop ? "WebView2 player passed" : "Offline ink, touch and responsive controls passed");
  } finally {
    await browser.close();
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
