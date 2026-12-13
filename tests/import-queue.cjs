// Disposable desktop integration with real Windows file drops, signed paths and WPS.
const path = require("node:path"), fs = require("node:fs"), assert = require("node:assert/strict");
const {chromium} = require(process.env.KEYE_BROWSER_TOOLS || "playwright-core");
const env = process.env, [mode, dir] = process.argv.slice(2);
const sample = name => path.resolve(env.KEYE_DROP_FIXTURES, name);
const folder = path.join(env.KEYE_DROP_PROGRAM, "转换文件");
const files = () => fs.existsSync(folder) ? fs.readdirSync(folder).sort() : [];
const report = {pass:false, steps:[], errors:[], widths:[], messages:[]};
const ok = msg => { report.steps.push(msg); console.log("PASS", msg); };
const sleep = t => new Promise(resolve => setTimeout(resolve,t));
let b,p,dev;
const shot = name => p.screenshot({path:path.join(dir,name+".png"),scale:"css",timeout:5000});
const jobs = () => p.evaluate(() => api("/api/imports"));
const home = () => p.waitForFunction(() => !!document.querySelector("#convertPpt")?.onclick);
const editor = () => p.locator("#thumbs .thumb").first().waitFor({timeout:60000});
const live = () => p.locator("#importList [data-state=running]").first().waitFor();
async function finished() {
  await p.waitForFunction(async () => !(await api("/api/imports")).some(j =>
    ["queued","running","cancelling","saving"].includes(j.state)), null, {timeout:160000});
  await p.waitForFunction(() => !document.querySelector("#importList :is([data-state=queued],[data-state=cancelling],[data-state=saving],[data-state=running])"));
}
async function drag(names, inside=false) {
  const files = names.map(sample);
  const box = inside && await p.locator(".import-drop").boundingBox();
  const x = box ? box.x+30 : 190, y = box ? box.y+30 : 180;
  for (const type of ["dragEnter","dragOver","drop"])
    await dev.send("Input.dispatchDragEvent",{type,x,y,data:{items:[],files,dragOperationsMask:1}});
}
async function select(button,names) {
  // WebView2 owns the native file dialog. Exercise the linked input without
  // leaving a modal system picker open over this unattended test window.
  const picker = button === "#batchImport" ? "#batchInput" : "#convertInput";
  assert(await p.locator(picker).evaluate(el => el.multiple));
  const {root} = await dev.send("DOM.getDocument");
  const {nodeId} = await dev.send("DOM.querySelector", {nodeId:root.nodeId,selector:picker});
  await dev.send("DOM.setFileInputFiles", {nodeId, files:names.map(sample)});
}
async function clear() {
  await p.click("#clearImports");
  await p.locator("#importList li").first().waitFor({state:"detached"});
  assert.deepEqual(await jobs(),[]);
}
async function closeMenu() {
  await p.click("#backgroundImports");
  await p.locator("#importMenu").waitFor({state:"hidden"});
}
async function layout() {
  for (const [width,height] of [[1240,780],[860,580],[480,320],[365,515],[360,270]]) {
    await dev.send("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:false});
    await sleep(90);
    const check = await p.locator("#importMenu").evaluate(m => {
      const targets = [...m.querySelectorAll("button:not([hidden]),li")].filter(n => n.offsetWidth);
      const v = m.getBoundingClientRect();
      return {left:v.left, right:v.right, overflow:m.scrollWidth-m.clientWidth,
        footer:m.querySelector("#backgroundImports").getBoundingClientRect().bottom, bottom:v.bottom,
        list:m.querySelector("ol").clientHeight, outside:targets.filter(el => {
          const r=el.getBoundingClientRect();return r.left < v.left-1 || r.right > v.right+1;
        }).map(el => el.textContent.slice(0,20))};
    });
    report.widths.push({width,height,check});
    await shot("menu-"+width);
    assert(check.overflow<=1 && !check.outside.length && check.list>=58 &&
           check.footer<=check.bottom+1,JSON.stringify(check));
  }
  await dev.send("Emulation.clearDeviceMetricsOverride");
}
async function exercise() {
  // Cancellation at an observed WPS export boundary is specific to this engine.
  assert.equal(await p.evaluate(async()=>(await api("/api/home/preferences",{pptEngine:"wps"})).pptEngine),"wps");
  const large="海岛 演练.PpTx", valid="图形 演示.PpTx", old="早期演示.PPT", bad="损坏测试.pptx";
  const original=files(), count=await p.evaluate(async () => (await api("/api/home")).length);
  await p.click("#convertPpt");
  await p.locator("#importMenu[open]").waitFor();
  assert.equal(await p.locator("#importList li").count(),0);
  await shot("empty");
  await select("#batchImport",[large,old,bad,valid]);
  await live();
  await p.locator("#importList [data-state=queued]").first().getByRole("button").click();
  await p.locator("#importList [data-state=cancelled]").waitFor();
  await layout();
  await p.locator("#importList [data-state=running]").first().getByRole("button").click();
  await p.locator("#importList [data-state=failed]").waitFor({timeout:35000});
  await finished();
  assert.deepEqual((await jobs()).map(j=>j.state),["cancelled","cancelled","failed","done"]);
  assert.equal((await jobs())[3].result.file,path.join(folder,"图形 演示.htmlppt"));
  assert.equal((await jobs())[3].result.deck.length,32);
  assert.deepEqual(files(),original.concat(["图形 演示.htmlppt"]).sort());
  await shot("mixed-results");
  await clear();
  await closeMenu();
  assert(fs.existsSync(path.join(folder,"图形 演示.htmlppt")));
  ok("Multi-select, queued and running cancellation, malformed item, continuation, clear preserves outputs");
  await drag([large]);
  await p.waitForFunction(() => document.querySelector(".ppt-progress progress")?.value >= 5);
  await shot("progress");
  await p.click("#cancelImport");
  await p.locator(".ppt-progress").waitFor({state:"detached"});
  assert.equal((await jobs())[0].state,"cancelled");
  assert(!await p.locator("#newDeck").isDisabled());
  assert(!files().some(f => f.includes("海岛")));
  ok("Single-file cancel after WPS starts, no file or navigation");
  await drag([old]);
  await p.click("#backgroundImport");
  await p.locator(".import-badge").waitFor();
  await shot("background");
  await p.click("#items .card");
  await editor();
  await p.locator("#importStatus").waitFor();
  await p.click("#importStatus");
  await p.locator("#importMenu[open]").waitFor();
  await shot("editor");
  const url=p.url();
  await finished();
  assert.equal(p.url(),url);
  assert.equal((await jobs()).at(-1).state,"done");
  assert(files().includes("早期演示.htmlppt"));
  await closeMenu();
  await p.click("#returnHome");
  await home();
  await p.reload();
  await home();
  await p.click("#convertPpt");
  await p.locator("#importList [data-state=done]").waitFor();
  await clear();
  ok("Background .PPT continues through editor navigation, no forced switch, menu survives home reload");
  await drag([large,"网页测试.HTML",valid],true);
  await live();
  await p.click("#cancelImports");
  await finished();
  assert.deepEqual((await jobs()).map(j=>j.state),Array(3).fill("cancelled"));
  await clear();
  await closeMenu();
  ok("Dropping into the menu and cancelling all");
  await drag([valid,old,"网页测试.HTML","静态回归.HTMLPPT","无效文件.txt"]);
  await p.locator("#importMenu[open]").waitFor();
  await p.waitForFunction(async () => (await api("/api/imports")).length === 4);
  await finished();
  assert.deepEqual((await jobs()).map(j=>j.state),Array(4).fill("done"));
  assert.match(await p.locator(".import-error").innerText(),/已跳过/);
  assert.equal(await p.evaluate(async () => (await api("/api/home")).length), count+4);
  await clear();
  await select("#convertOnly",[valid,old]);
  await live();
  await closeMenu();
  await p.reload();
  await home();
  await p.click("#convertPpt");
  await p.locator("#importList li").first().waitFor();
  await finished();
  const results=await jobs();
  assert.deepEqual(results.map(j=>j.state),["done","done"]);
  assert(results.every(j=>j.mode==="convert" && !j.result.deck && fs.existsSync(j.result.file)));
  assert.equal(await p.evaluate(async () => (await api("/api/home")).length),count+4);
  await p.locator("#importList li").first().getByRole("button",{name:"打开"}).click();
  await editor();
  ok("Mixed drop, cached originals, batch convert-only, reload during conversion, open saved result");
  await p.setInputFiles("#file",sample("逐字播放.pptx"));
  await p.locator(".ppt-progress").waitFor();
  const before=p.url();
  await p.click("#backgroundImport");
  await p.click("#importStatus");
  await live();
  await p.click("#cancelImports");
  await finished();
  assert.equal((await jobs()).at(-1).state,"cancelled");
  assert.equal(before,p.url());
  await closeMenu();
  ok("Editor can background and cancel another conversion without replacing its current deck");
  await drag(["网页测试.HTML",old]);
  await p.locator("#importMenu[open]").waitFor();
  await p.waitForFunction(async n => (await api("/api/imports")).length===n, results.length+3);
  await finished();
  assert.equal(p.url(),before);
  assert.deepEqual((await jobs()).slice(-2).map(j=>j.state),["done","done"]);
  await closeMenu();
  ok("Editor drop imports multiple documents without navigating away");
}
(async () => {
  try {
    assert(fs.existsSync(path.join(dir,"test-only.marker")) && env.KEYE_DROP_PROFILE.includes("demo-") && env.KEYE_DROP_PROGRAM.includes("staging"));
    for(let i=0;i<70&&!b;i++){
      try{b=await chromium.connectOverCDP(env.STUDIO_CDP,{timeout:700})}catch{await sleep(220)}
    }
    assert(b);
    const context=b.contexts()[0];
    p=context.pages()[0]||await context.waitForEvent("page");
    p.setDefaultTimeout(16000);
    dev=await context.newCDPSession(p);
    p.on("pageerror",e=>report.errors.push(e.message.slice(0,220)));
    p.on("request",r=>{
      if (r.method()==="POST" && new URL(r.url()).pathname==="/api/imports")
        report.messages.push({method:r.method(),bytes:r.headers()["content-length"]});
    });
    if (mode==="shell") {
      await home();
      await p.locator("#importMenu[open] li").first().waitFor();
      await finished();
      assert.deepEqual((await jobs()).map(j=>j.state),["done","done","done"]);
      await closeMenu();
      ok("Multiple paths supplied to Keye.exe are shown in one batch");
    } else if (mode==="exit") {
      await home();
      await drag(["海岛 演练.PpTx","早期演示.PPT","图形 演示.PpTx"]);
      await live();
      await closeMenu();
      const requestClose = async () => {
        require("node:child_process").execFileSync(env.KEYE_TEST_PWSH,
          ["-NoProfile","-File",env.KEYE_CLOSE_TOOL,"-ProcessId",env.KEYE_DROP_PID],{windowsHide:true,timeout:8000});
        await p.locator("#importExit[open]").waitFor();
      };
      await requestClose();
      await shot("confirm-exit");
      await p.click('#importExit [value="keep"]');
      await p.locator("#importExit").waitFor({state:"detached"});
      assert((await jobs()).some(j=>j.state==="running"));
      await requestClose();
      await p.click('#importExit [value="exit"]',{noWaitAfter:true});
      ok("Closing during conversion offers to keep running or cancel and exit");
    } else if (mode==="startup") {
      await p.locator(".ppt-progress").waitFor();
      await p.click("#backgroundImport");
      await home();
      await p.click("#convertPpt");
      await p.locator("#importList li").first().waitFor();
      await finished();
      assert.equal((await jobs())[0].state,"done");
      assert(!p.url().includes("deck=") || !new URL(p.url()).searchParams.get("deck"));
      await closeMenu();
      ok("Windows command-line opening supports background conversion");
    } else {
      await home();
      await exercise();
    }
    assert.deepEqual(report.errors,[]);
    report.pass=true;
  } catch(e) {
    process.exitCode=1;
    report.error=e.stack.slice(0,1450);console.error(report.error);
    if(p&&!p.isClosed()){
      await shot("failed").catch(()=>{});
      report.jobs=await jobs().catch(()=>[]);
      await p.evaluate(async()=>{
        const ids=(await api("/api/imports")).map(j=>j.id);
        await api("/api/imports/cancel",{ids});
      }).catch(()=>{});
      await sleep(1400);
    }
  } finally {
    fs.writeFileSync(path.join(dir,"result.json"),JSON.stringify(report,null,2));
    await b?.close();
  }
})();
