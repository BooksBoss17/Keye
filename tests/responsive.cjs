// Run against a disposable Keye desktop service, using the same arguments as interaction.cjs.
"use strict";
const {chromium} = require(process.env.STUDIO_PLAYWRIGHT || "playwright-core");
const {ensureConnected,transport}=require("./editor-session-fixture.cjs");
const assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path");
const [home, out] = process.argv.slice(2);
const url = new URL(JSON.parse(fs.readFileSync(path.join(home, "session.json"))).url);
const samples = [], errors = [], drags = [];
const widths = [1920, 1440, 1280, 1121, 1120, 1024, 901, 900, 821, 820, 812, 760, 743, 678, 641, 640, 581, 580, 521, 480, 464, 420, 360];
function measure(selector) {
  const failures = [], rect = e => e.getBoundingClientRect();
  const controls = [...document.querySelectorAll(selector)].filter(e => e.offsetWidth && e.offsetHeight);
  for (const e of controls) {
    const r = rect(e), name = e.id || e.title || e.textContent.trim().slice(0,12);
    if (r.left < -1 || r.right > innerWidth+1 || r.top < -1 || r.bottom > innerHeight+1)
      failures.push([name,"outside viewport"]);
    // A splitter can intercept the edge of a fully visible button while its centre works.
    const x=r.x+r.width/2, y=r.y+r.height/2;
    for (const [px,py] of [[x,y],[r.left+2,y],[r.right-2,y],[x,r.top+2],[x,r.bottom-2]]) {
      const hit=document.elementFromPoint(px,py);
      if (!e.contains(hit)) failures.push([name,"covered",hit?.id || hit?.className,px,py]);
    }
    if (e.matches("button") && e.scrollWidth > e.clientWidth + 2 && getComputedStyle(e).textOverflow !== "ellipsis")
      failures.push([name,"clipped"]);
  }
  for (const key of ["#designRibbon", ".ribbon-strip", "#designBody", ".tools", ".appbar", ".desk", ".composer", ".history", ".rail-head", ".toolbar", "#conversation"]) {
    const e = document.querySelector(key);
    if (e && e.scrollWidth > e.clientWidth + 1) failures.push([key, "overflow",e.scrollWidth-e.clientWidth]);
  }
  if (document.documentElement.scrollWidth > innerWidth+1) failures.push(["window","overflow"]);
  return {width:innerWidth,height:innerHeight,targets:controls.length,failures};
}
(async () => {
  const reply = await fetch(url.origin+"/api/create", {method:"POST",headers:{
    Authorization:"Bearer "+new URLSearchParams(url.hash.slice(1)).get("access"),
    "Content-Type":"application/json"},body:JSON.stringify({title:"季度汇报"+"LongTitle".repeat(12)})});
  assert.ok(reply.ok);
  const {id} = await reply.json();
  const browser = await chromium.launch({channel:"msedge"});
  try {
    for (const factor of [1,1.5,2]) {
      const p = await browser.newPage({deviceScaleFactor:factor,viewport:{width:1280,height:740}});
      p.on("pageerror",err => errors.push(err.message));
      p.setDefaultTimeout(3500);
      const resize = async (width,height) => {
        await p.setViewportSize({width,height});
        await p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(()=>r()))));
      };
      const sample = async (name,selector) => samples.push({name,factor,...await p.evaluate(measure,selector)});
      const matrix = async (name,selector) => {
        for (const w of widths) {
          await resize(w,Math.max(270,Math.round(w*0.6)));
          if (name === "home") await p.locator(".toolbar").scrollIntoViewIfNeeded();
          await sample(name,selector);
        }
        await resize(1280,740);
      };
      const editor = ".appbar button,.tools button,#commandBar button,#designBody button,#designBody input,.rail-head button,.rail footer button,.dock-head button,.composer-actions button,#message,.canvas-zoom button,#zoom,.panel-tabs button";
      await p.goto(url.href);
      await p.click("#all");
      await p.click("#batch");
      await matrix("home",".toolbar button,.toolbar input,#homeSettings");
      const edit = new URL(url);
      edit.searchParams.set("deck", id);
      await p.goto(edit.href);
      await ensureConnected(home,p,id,url);
      await p.waitForSelector("#feedbackContext:not(:empty)");
      await p.fill("#message","保留这段草稿");
      await matrix("editor",editor);
      for (const [grip,dx,dy] of [["railGrip",300,0],["panelGrip",-300,0]]) {
        const handle = p.locator("#"+grip), box = await handle.boundingBox();
        const x = box.x+box.width/2, y = box.y+box.height/2;
        await p.mouse.move(x,y);
        const initial = +await handle.getAttribute("aria-valuenow");
        await p.mouse.down();
        await p.mouse.move(x+dx,y+dy,{steps:18});
        await p.mouse.up();
        await p.waitForFunction(([grip,initial]) => Number(document.getElementById(grip).getAttribute("aria-valuenow"))>initial,[grip,initial]);
        drags.push({factor,grip,initial,final:+await handle.getAttribute("aria-valuenow")});
      }
      await matrix("wide-panes",editor);
      await resize(760,500);
      await p.click("#inspectorToggle");
      await p.click('[data-inspector="layers"]');
      await p.click('[data-inspector="time"]');
      await p.click("#inspectorClose");
      assert.equal(await p.locator("#compare, #focusCanvas").count(), 0);
      await p.click("#inspectorToggle");
      await p.keyboard.press("Escape");
      assert.equal(await p.locator("#inspector").isVisible(), false);
      await resize(1280,740);
      for (const grip of ["railGrip","panelGrip"]) await p.locator("#"+grip).press("Home");
      assert.equal(await p.inputValue("#message"),"保留这段草稿");
      await p.click(".thumb",{button:"right"});
      await p.waitForSelector("#thumbMenu:popover-open");
      await resize(480,320);
      assert.equal(await p.locator("#thumbMenu:popover-open").count(),0);
      await p.click("#presentFromStart");
      await p.click(".controls-toggle");
      await p.getByRole("button",{name:"备注",exact:true}).click();
      for (const w of widths) {
        await resize(w,Math.max(270,Math.round(w*0.6)));
        await sample("player",".show-controls > button,.ink-tools > button,.lens-toggle");
        const note = await p.locator(".speaker-notes").boundingBox(), bar = await p.locator(".show-controls").boundingBox();
        if (note.y+note.height > bar.y) samples.at(-1).failures.push(["notes","overlap"]);
      }
      await p.click('[aria-label="橡皮擦设置"]');
      const popup = await p.locator(".ink-settings:visible").first().boundingBox();
      assert.ok(popup.y >= 0 && popup.y+popup.height < 270);
      await p.close();
    }
    console.log(samples.length, "states,",samples.reduce((n,s)=>n+s.targets,0),"control checks,",drags.length,"drags");
    assert.deepEqual(errors,[]);
    assert.deepEqual(samples.filter(s=>s.failures.length).slice(0,3),[]);
  } finally {
    fs.writeFileSync(path.join(out,"responsive.json"),JSON.stringify({samples,errors,drags},null,2));
    await browser.close();
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
