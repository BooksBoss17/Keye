// WebView2 regression. Only run against the disposable app, library and temp root.
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const {chromium} = require(process.env.KEYE_BROWSER_TOOLS || "playwright-core");
const env = process.env, [mode, dir] = process.argv.slice(2);
const root = env.KEYE_DROP_PROFILE, temp = path.resolve(env.TEMP);
const details = {pass:false, steps:[], errors:[], widths:[], exposures:{}};
const output = path.resolve(env.KEYE_DROP_PROGRAM, "转换文件");
const done = text => { details.steps.push(text); console.log("PASS", text); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const names = ["海岛 演练.PpTx", "图形 演示.PpTx", "早期演示.PPT", "逐字播放.pptx"];
const radio = value => '#pptModes input[value="' + value + '"]';
let browser, page, dev, watcher;
const jobs = () => page.evaluate(() => api("/api/imports"));
const saved = () => page.evaluate(async () => (await api("/api/home/preferences",{})).pptMode);
const current = () => page.locator("#pptModes :checked").inputValue();
async function settings() {
  await page.click("#homeSettings");
  await page.locator("#pptModes:enabled input:checked").waitFor();
}
async function close() { await page.click("#librarySettings .prefs-close"); }
async function choose(value) {
  await page.locator(radio(value)).locator("..").click();
  await page.locator("#pptModes:enabled").waitFor();
  assert.equal(await current(),value);
  assert.equal(await saved(),value);
}
async function shot(name) {
  await page.locator("#librarySettings").screenshot({path:path.join(dir,name+".png"),scale:"css"});
}
async function preferences() {
  await settings();
  assert.equal(await current(),"auto");
  assert.equal(await saved(),"auto");
  assert(await page.locator("#pptAutoNote").isVisible());
  assert(await page.locator("#pptParallelNote").isVisible());
  for (const [width,height] of [[1440,900],[920,560],[480,320],[410,615],[360,640]]) {
    await dev.send("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:false});
    await page.locator("#pptModes").scrollIntoViewIfNeeded();
    await wait(120);
    const measurements=await page.locator("#pptModes").evaluate(el=>{
      const rect=node=>node.getBoundingClientRect();
      const [auto,a,b]=[...el.querySelectorAll("label")].map(rect);
      const pane=el.closest(".prefs-main");
      const children=[...el.querySelectorAll("input,span")];
      return {gap:Math.round(Math.min(a.top-auto.bottom,b.top-auto.bottom,Math.max(b.left-a.right,b.top-a.bottom))),
        overflow:pane.scrollWidth-pane.clientWidth,
        fits:children.every(n=>rect(n).left>=rect(el).left-1 && rect(n).right<=rect(el).right+1),
        vertical:Math.abs(a.top-b.top)>1};
    });
    details.widths.push({width,height,...measurements});
    assert(measurements.gap>=8 && measurements.fits && measurements.overflow<=1, JSON.stringify(details.widths.at(-1)));
    await shot("settings-"+width);
  }
  await dev.send("Emulation.clearDeviceMetricsOverride");
  done("Default auto and all three responsive labelled choices");
  await choose("serial");
  await choose("auto");
  await choose("parallel");
  await page.locator(radio("parallel")).focus();
  await page.keyboard.press("ArrowLeft");
  await page.locator("#pptModes:enabled").waitFor();
  assert.equal(await saved(),"serial");
  await choose("parallel");
  await shot("parallel");
  await close();
  await page.reload();
  await page.waitForFunction(()=>!!document.querySelector("#convertPpt")?.onclick);
  await settings();assert.equal(await current(),"parallel");
  done("Mouse, keyboard, saved preference and page reload");
  const pattern="**/api/home/preferences";
  await page.route(pattern,route=>route.abort(),{times:1});
  await page.locator(radio("serial")).click();
  await page.locator("#pptModeStatus:not(:empty)").waitFor();
  assert.equal(await current(),"parallel");
  assert.equal(await saved(),"parallel");
  await close();done("Failed setting change rolls back without a false selection");
  await settings();
  await page.route(pattern, async route=>{ await wait(250); await route.continue(); },{times:1});
  await page.locator(radio("serial")).click();
  await close();await settings();
  assert.equal(await current(),"serial");
  assert.equal(await saved(),"serial");
  await choose("parallel");
  await close();done("Closing and reopening during a pending save reads the final selection");
}
async function submit(files,convert=false) {
  await page.click("#convertPpt");
  await page.locator("#importMenu[open]").waitFor();
  const {root:doc}=await dev.send("DOM.getDocument");
  const {nodeId}=await dev.send("DOM.querySelector",{nodeId:doc.nodeId,selector:convert?"#convertInput":"#batchInput"});
  await dev.send("DOM.setFileInputFiles",{nodeId,files:files.map(n=>path.resolve(env.KEYE_DROP_FIXTURES,n))});
}
async function untilJobs(ready,timeout=200000) {
  const deadline=Date.now()+timeout;
  while(Date.now()<deadline) {
    const all=await jobs();
    if (ready(all)) return all;
    await wait(110);
  }
  throw new Error("Timed out waiting for the import queue");
}
async function finish(count) {
  const all=await untilJobs(js=>js.length===count && js.every(j=>["done","failed","cancelled"].includes(j.state)));
  return all.map(j=>j.state);
}
function watch() {
  for(const f of fs.readdirSync(temp).filter(x=>x.startsWith("classpage-wps-"))) {
    let all;
    try { all=fs.readdirSync(path.join(temp,f)); } catch { continue; }
    for(const n of all.filter(x=>/^matte-(black|white)(-[01])?\.png$/.test(x))) {
      const seen=details.exposures[f] ||= [];
      if(!seen.includes(n))seen.push(n);
    }
  }
}
function actual() {
  return Object.values(details.exposures).map(files=>{
    const serial=files.includes("matte-black.png"), parallel=files.includes("matte-black-0.png");
    assert.notEqual(serial,parallel);
    return parallel?"parallel":"serial";
  });
}
async function verifyImports() {
  await settings();
  // These cases measure WPS layer scheduling and its temporary matte files.
  await page.selectOption("#pptEngine","wps");
  await page.locator("#pptEngine:enabled").waitFor({state:"attached"});
  assert.equal(await page.evaluate(async()=>(await api("/api/home/preferences",{})).pptEngine),"wps");
  if(mode==="restore")assert.equal(await current(),"parallel");
  else await choose(mode==="serial"?"serial":"parallel");
  await close();
  watcher=setInterval(watch,22);
  if(mode==="restore") {
    await submit(names.slice(0,2));
    await untilJobs(js=>js[0]?.state==="running" && js[0].progress>=6,35000);
    await page.click("#importMenu .import-close");
    await settings();await choose("serial");await close();
    assert.deepEqual(await finish(2),["done","done"]);
    assert.deepEqual(actual(),["parallel","serial"]);
    assert(Object.values(details.exposures)[0].includes("matte-white-1.png"));
    done("Restart, live change does not affect current file and next in queue uses serial");
    await settings();await choose("parallel");await close();
    await submit([names[2]],true);
    assert.deepEqual(await finish(3),["done","done","done"]);
    assert.deepEqual(actual(),["parallel","serial","parallel"]);
    assert((await jobs()).at(-1).result.file.endsWith(".htmlppt"));
    done("Convert-only temporary library follows the saved setting");
  } else if(mode==="cancel") {
    await submit(names.slice(0,2));
    await untilJobs(js=>js[0]?.state==="running" && js[0].progress>=17,40000);
    await page.locator("#importList [data-state=running] button").first().click();
    assert.deepEqual(await finish(2),["cancelled","done"]);
    assert.deepEqual(fs.readdirSync(output),["图形 演示.htmlppt"]);
    assert.deepEqual(actual(),["parallel","parallel"]);
    done("Cancel while rendering cleans the interrupted job and preserves the next job");
  } else {
    await submit(names);
    assert.deepEqual(await finish(names.length),names.map(()=>"done"));
    assert.deepEqual(actual(),names.map(()=>mode));
    assert.equal(fs.readdirSync(output).length,names.length);
    done("All real WPS jobs used "+mode);
  }
  assert(!fs.readdirSync(temp).some(n=>n.startsWith("classpage-wps-")));
}
(async()=>{
  try{
    assert(fs.existsSync(path.join(dir,"test-only.marker")) && root.includes("demo-"));
    assert(temp.startsWith(path.resolve(root)+path.sep) && env.KEYE_DROP_PROGRAM.includes("staging"));
    for(let i=0;i<72&&!browser;i++){
      try{browser=await chromium.connectOverCDP(env.STUDIO_CDP,{timeout:750})}catch{await wait(180)}
    }
    const context=browser.contexts()[0];
    page=context.pages()[0]||await context.waitForEvent("page");
    page.setDefaultTimeout(15000);
    dev=await context.newCDPSession(page);
    page.on("pageerror",e=>details.errors.push(e.message.slice(0,200)));
    await page.waitForFunction(()=>!!document.querySelector("#convertPpt")?.onclick);
    if(mode==="settings") await preferences();
    else await verifyImports();
    assert.deepEqual(details.errors,[]);
    details.pass=true;
  }catch(e){
    process.exitCode=1;details.error=e.stack.slice(0,1500);console.error(details.error);
    if(page&&!page.isClosed()){
      await page.screenshot({path:path.join(dir,"failed.png"),scale:"css"}).catch(()=>{});
      details.jobs=await jobs().catch(()=>[]);
      await page.evaluate(async()=>api("/api/imports/cancel",{ids:(await api("/api/imports")).map(j=>j.id)})).catch(()=>{});
      await untilJobs(js=>js.every(j=>["done","failed","cancelled"].includes(j.state)),12000).catch(()=>{});
    }
  }finally{
    clearInterval(watcher);
    fs.writeFileSync(path.join(dir,"result.json"),JSON.stringify(details,null,2));
    await browser?.close();
  }
})()
