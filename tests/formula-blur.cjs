// Run against an isolated disposable copy, opened on a slide with a multiline
// PPT formula. Pass an evidence directory and optional "before" (old host only).
const {chromium} = require(process.env.STUDIO_PLAYWRIGHT || "playwright-core");
const fs = require("node:fs"),path = require("node:path"),assert = require("node:assert/strict");
const [out,phase] = process.argv.slice(2);
const wait = t => new Promise(r=>setTimeout(r,t));
const report = {phase,errors:[],writes:0};
async function check(p) {
  p.setDefaultTimeout(6500);
  p.on("pageerror",e=>report.errors.push(e.message));
  p.on("request",r=>{ if (new URL(r.url()).pathname.startsWith("/api/edit/")) report.writes++; });
  await p.locator("#canvas .layer").first().waitFor();
  const state=()=>p.evaluate(async()=>{
    const deck = new URL(location.href).searchParams.get("deck");
    const s = await (await fetch("/api/state/"+deck)).json();
    return { revision:s.revision, dirty:s.unsaved, deck:s.deck };
  });
  const original=await state(),slide=original.deck.slides[original.deck.order[0]];
  const ids=slide.order.filter(id=>{
    const o=slide.elements[id];
    return o.type==="formula" && o.asset && o.original?.omml && /[\r\n]/.test(o.text);
  });
  assert(ids.length);
  const target=ids.find(id=>id===process.env.TEST_FORMULA_ID)||ids[0];
  const box=id=>p.locator('#canvas [data-object="'+id+'"]');
  const entry=p.locator("#canvas .formula-entry"),kb=p.keyboard;
  async function enter(id) {
    const r=await box(id).boundingBox();
    await p.mouse.dblclick(r.x+r.width*.18,r.y+r.height*.33,{delay:45});
    await entry.waitFor();
    return entry.inputValue();
  }
  const leave=async()=>{
    const b=await p.locator("#canvas").boundingBox();
    await p.mouse.click(b.x+b.width*.94,b.y+b.height*.91);
    await entry.waitFor({state:"detached"});
  };
  const stable=async()=>{await wait(180);await p.waitForFunction(()=>!sending && !document.querySelector("#saved").textContent.includes("正在同步"));};
  const shot=name=>p.locator("#canvas").screenshot({path:path.join(out,name+".png")});
  async function revision(expected) {
    for (let i=0;i<45;i++) {
      const latest=await state();
      if (latest.revision===expected) return latest;
      await wait(80);
    }
    throw Error("Missing committed revision "+expected);
  }
  await box(target).locator(".ppt-raster").waitFor();
  await wait(200);await shot("start");
  if (await p.evaluate(()=>typeof StudioTextEditor!=="undefined")) {
    const rich=p.locator("#canvas .rt-editing .rt-body");
    async function focus(id){
      const r=await box(id).boundingBox();
      await p.mouse.dblclick(r.x+r.width*.18,r.y+Math.min(10,r.height*.2),{delay:40});
      await rich.waitFor();
      assert.equal(await rich.locator(".rt-paragraph").count(),slide.elements[id].richText.paragraphs.length);
    }
    await focus(target);await shot("focused");await leave();await stable();await wait(320);await shot("blurred");
    assert.deepEqual(await state(),original);
    report.sameVisual=fs.readFileSync(path.join(out,"start.png")).equals(fs.readFileSync(path.join(out,"blurred.png")));
    assert(report.sameVisual);
    for(const id of ids){
      await focus(id);await kb.press("Control+Enter");await rich.waitFor({state:"detached"});
      await focus(id);await kb.press("Control+a");await kb.insertText("discard");await kb.press("Escape");
      await rich.waitFor({state:"detached"});
      await focus(id);await kb.press("Control+a");await kb.insertText("temporary");await kb.press("Control+z");
      await leave();await stable();await box(id).locator(".ppt-raster").waitFor();
    }
    assert.deepEqual(await state(),original);assert.equal(report.writes,0);report.untouched=ids.length;
    await focus(target);
    const run=slide.elements[target].richText.paragraphs.flatMap(p=>p.runs).find(r=>r.kind==="text"&&r.text.includes("物块"));
    await rich.locator('[data-run="'+run.id+'"]').evaluate(el=>{
      const n=el.firstChild,i=n.textContent.indexOf("物块");getSelection().setBaseAndExtent(n,i,n,i+1);
    });
    await kb.insertText("滑");await leave();const changed=await revision(original.revision+1);
    const originalObject=slide.elements[target],updated=changed.deck.slides[original.deck.order[0]].elements[target];
    assert.equal(updated.text,originalObject.text.replace("物块","滑块"));
    assert(changed.dirty);assert.equal(updated.richText.paragraphs.length,2);
    const onlyMath=o=>o.richText.paragraphs.flatMap(p=>p.runs).filter(r=>r.kind==="math");
    assert.deepEqual(onlyMath(updated),onlyMath(originalObject));
    // The server revision may reach the observer before the WebView redraws.
    report.beforePaint=await box(target).locator("mfrac").count();
    const startPaint=Date.now();
    await box(target).locator("mfrac").first().waitFor({state:"visible"});
    report.paintWaitMs=Date.now()-startPaint;
    assert.equal(await box(target).locator("mfrac").count(),1);await shot("changed");
    await p.click("#undo");const undone=await revision(original.revision+2);await stable();
    assert.deepEqual(undone.deck,original.deck);assert.equal(undone.dirty,false);
    await box(target).locator(".ppt-raster").waitFor();
    report.editedAndUndone=true;assert.deepEqual(report.errors,[]);report.pass=true;return;
  }
  const value=await enter(target),o=slide.elements[target];
  report.lineCounts=[o.text.split(/\r\n?|\n/).length,value.split("\n").length];
  report.tag=await entry.evaluate(x=>x.tagName);
  await shot("focused");
  await leave();await stable();await wait(320);await shot("blurred");
  const observed=await state(),obj=observed.deck.slides[original.deck.order[0]].elements[target];
  Object.assign(report,{revisionChange:observed.revision-original.revision,dirty:observed.dirty,
    sameText:obj.text===o.text,sameOMML:obj.omml===o.omml,
    sameVisual:fs.readFileSync(path.join(out,"start.png")).equals(fs.readFileSync(path.join(out,"blurred.png")))});
  if (phase==="before") {
    assert(report.revisionChange===1 && report.dirty && !report.sameText && !report.sameOMML);
    await p.click("#undo");await revision(observed.revision+1);
    report.reproduced=true;return;
  }
  assert.deepEqual(observed,original);assert(report.sameVisual);
  assert.equal(report.lineCounts[0],report.lineCounts[1]);
  for (const id of ids) {
    const raw=slide.elements[id].text.replace(/\r\n?/g,"\n");
    assert.equal(await enter(id),raw);await kb.press("Enter");await entry.waitFor({state:"detached"});
    await wait(300);
    assert.equal(await enter(id),raw);await kb.press("Control+a");await kb.insertText("discard");await kb.press("Escape");
    await entry.waitFor({state:"detached"});
    await wait(300);await enter(id);await entry.fill("temporary");await entry.fill(raw);await leave();
    await stable();await box(id).locator(".ppt-raster").waitFor();
  }
  assert.deepEqual(await state(),original);
  assert.equal(report.writes,0);
  report.untouched=ids.length;
  await wait(320);await enter(target);
  await entry.fill("a=b\nc=d");await leave();
  const changed=await revision(original.revision+1);
  const updated=changed.deck.slides[original.deck.order[0]].elements[target];
  assert.equal(updated.text,"a=b\nc=d");assert(updated.omml.includes("oMath"));assert(changed.dirty);
  await p.click("#undo");
  const undone=await revision(original.revision+2);await stable();
  assert.deepEqual(undone.deck,original.deck);assert.equal(undone.dirty,false);
  await box(target).locator(".ppt-raster").waitFor();
  report.editedAndUndone=true;
  assert.deepEqual(report.errors,[]);report.pass=true;
}
(async()=>{
  let browser;
  try {
    for(let i=0;!browser&&i<60;i++){
      try{browser=await chromium.connectOverCDP(process.env.STUDIO_CDP,{timeout:600})}catch{await wait(150)}
    }
    const ctx=browser.contexts()[0],p=ctx.pages()[0]||await ctx.waitForEvent("page");
    await check(p);
  } finally {
    fs.writeFileSync(path.join(out,"checks.json"),JSON.stringify(report,null,2));
    console.log(report);
    await browser?.close();
  }
})().catch(err=>{console.error(err.message.slice(0,220),err.stack.split("\n").filter(l=>l.includes("formula-blur.cjs")));process.exitCode=1;});
