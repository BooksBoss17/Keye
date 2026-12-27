// Exercise real browser file handles in a disposable origin. Requires an isolated Keye session.
"use strict";
const fs = require("node:fs"), path = require("node:path"), assert = require("node:assert/strict");
const {chromium} = require(process.env.STUDIO_PLAYWRIGHT || "playwright-core");
const [home, out, channel="msedge"] = process.argv.slice(2);
const session = new URL(JSON.parse(fs.readFileSync(path.join(home,"session.json"))).url);
const report = {channel, formats:[], errors:[], passed:false};

(async()=>{
  const browser = await chromium.launch({channel,headless:true});
  try {
    const auth = {Authorization:"Bearer "+new URLSearchParams(session.hash.slice(1)).get("access"),
      "Content-Type":"application/json"};
    const created = await fetch(session.origin+"/api/create",{method:"POST",headers:auth,
      body:JSON.stringify({title:"工作副本"})});
    assert(created.ok);
    const {id} = await created.json();
    const page = await browser.newPage();
    page.setDefaultTimeout(9000);
    page.on("pageerror",error=>report.errors.push(error.message.slice(0,120)));
    async function open(key) {
      session.searchParams.set("deck",key);
      await page.goto(session.href);
      await page.waitForFunction(k=>typeof S!=="undefined" && S?.deck && docId===k,key);
    }
    for(const ext of ["htmlppt","html"]){
      await open(id);
      const fileName="另存 测试 - "+ext+"."+ext;
      await page.evaluate(name=>{
        window.showSaveFilePicker = async () => {
          const root = await navigator.storage.getDirectory();
          return root.getFileHandle(name,{create:true});
        };
      },fileName);
      const copied = await page.evaluate(async () => {
        await document.querySelector("#saveAs").onclick();
        return docId;
      });
      assert.notEqual(copied,id);
      await open(copied);
      const info = await page.evaluate(async ({copied,ext})=>{
        const binding=await browserCopyBinding(copied);
        if(!binding) throw Error("missing browser file binding after navigation");
        const handle=binding.handle;
        const title="修改后的标题 "+ext;
        await edit([{path:["slides",pageId,"title"],value:title}]);
        if(!await saveCurrent()) throw Error("could not save changed file");
        const file=await handle.getFile();
        const magic=Array.from(new Uint8Array(await file.slice(0,4).arrayBuffer()));
        const restored=await openHtmlFile(file);
        const independent=await importSlideFile(file, {});
        const state=await api("/api/state/"+independent.id);
        if(state.deck.slides.p1.title!==title || independent.id===copied || restored.id!==copied)
          throw Error("browser copy did not reopen the saved revision");
        const external=await handle.createWritable();
        await external.write("another application"); await external.close();
        if(await saveCurrent() || await (await handle.getFile()).text()!=="another application")
          throw Error("external edit was overwritten");
        return {ext,magic,bytes:file.size,reopened:true,independent:true,protected:true};
      },{copied,ext});
      assert.deepEqual(info.magic,ext==="htmlppt"?[80,75,3,4]:[60,33,100,111]);
      report.formats.push(info);
    }
    assert.deepEqual(report.errors,[]);
    report.passed=true;
    console.log("PASS binary and HTML Save As, persisted binding, edit, save, reimport, collision");
  } finally {
    fs.writeFileSync(path.join(out,"browser-copies.json"),JSON.stringify(report,null,2));
    await browser.close();
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
