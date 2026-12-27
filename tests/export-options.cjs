// Run with an isolated studio session and output folder, as for interaction.cjs.
"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {pathToFileURL} = require("node:url");
const {chromium} = require(process.env.STUDIO_PLAYWRIGHT || "playwright-core");
const [home,out] = process.argv.slice(2);
const url = new URL(JSON.parse(fs.readFileSync(path.join(home,"session.json"))).url);
const headers = {Authorization:"Bearer "+new URLSearchParams(url.hash.slice(1)).get("access"),
  "Content-Type":"application/json"};

(async()=>{
  const created = await fetch(url.origin+"/api/create",{method:"POST",headers,
    body:JSON.stringify({title:"导出验证"})});
  assert(created.ok);
  const {id} = await created.json();
  const input = (await (await fetch(url.origin+"/api/state/"+id,{headers})).json()).deck;
  url.searchParams.set("deck",id);
  const browser = await chromium.launch({channel:"msedge"});
  const report = {requests:[],files:[],errors:[]};
  try {
    const p = await browser.newPage({viewport:{width:1072,height:734},deviceScaleFactor:1.5});
    p.setDefaultTimeout(4500);
    p.on("pageerror",e=>report.errors.push(e.message));
    p.on("download",download=>{
      const u=new URL(download.url());
      if(u.pathname.startsWith("/api/export/") || u.pathname.startsWith("/api/package/"))
        report.requests.push(u.pathname.split("/")[2]+u.search);
    });
    await p.goto(url.href);
    await p.waitForSelector("#export:enabled");
    await p.waitForFunction(()=>typeof S!=="undefined" && S?.deck?.title==="导出验证");
    const dialog=p.getByRole("dialog",{name:"导出幻灯片"});
    const choice=value=>dialog.locator('input[value="'+value+'"]');
    async function check(value){
      assert.equal(await dialog.getByRole("radio").count(),2);
      assert(!/ZIP|幻灯片包/.test(await dialog.innerText()));
      assert(await choice(value).isChecked());
      assert.equal(await dialog.locator(".export-check:visible").count(),1);
      assert(await dialog.locator('.export-option:has(input[value="'+value+'"]) .export-check').isVisible());
      assert.equal(await dialog.locator('.export-option:has(input[value=htmlppt]) .export-default').innerText(),"默认");
    }
    async function open(){
      await p.click("#export");
      await dialog.waitFor();
      await check("htmlppt");
    }
    async function shot(name){
      await p.mouse.move(1,1);
      await dialog.screenshot({path:path.join(out,name+".png"),scale:"css"});
    }
    async function confirm(ext){
      const [dl]=await Promise.all([p.waitForEvent("download"),
        dialog.getByRole("button",{name:"确认导出"}).click()]);
      assert.equal(dl.suggestedFilename(),"导出验证."+ext);
      const dest=path.join(out,dl.suggestedFilename());
      await dl.saveAs(dest);
      const payload=fs.readFileSync(dest,"utf8").split("<script type='application/json' id='classpage-data'>")[1].split("</script>")[0];
      assert.deepEqual(JSON.parse(payload).deck,input);
      report.files.push(dl.suggestedFilename());
      assert(!await dialog.isVisible());
    }
    await open();
    await shot("default");
    await choice("html").check();await check("html");await shot("selected-html");
    await dialog.getByRole("button",{name:"取消"}).click();
    await open();await p.keyboard.press("ArrowDown");await check("html");
    await p.keyboard.press("Escape");
    await open();await choice("html").check();await dialog.getByRole("button",{name:"关闭"}).click();
    await p.waitForTimeout(150);
    assert.deepEqual(report.requests,[]);
    await open();await confirm("htmlppt");
    await open();await choice("html").check();await check("html");await confirm("html");
    assert.deepEqual(report.requests,["export?format=htmlppt","export?format=html"]);
    await open();
    await p.setViewportSize({width:360,height:270});
    await shot("compact");
    const size=await dialog.evaluate(d=>[d.scrollWidth-d.clientWidth,d.scrollHeight-d.clientHeight]);
    assert.deepEqual(size,[0,0]);
    await p.keyboard.press("Escape");
    await p.context().setOffline(true);
    await p.goto(pathToFileURL(path.join(out,"导出验证.html")).href);
    await p.locator(".show-side-left .board-enter").waitFor();
    await p.locator(".show-side-right .board-enter").waitFor();
    assert.deepEqual(report.errors,[]);
    report.pass=true;
    console.log("PASS selection, reset, cancel, keyboard, both downloads and offline open");
  } finally {
    fs.writeFileSync(path.join(out,"export-result.json"),JSON.stringify(report,null,2));
    await browser.close();
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
