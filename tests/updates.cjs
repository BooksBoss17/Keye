"use strict";
const { chromium } = require(process.env.STUDIO_PLAYWRIGHT || "playwright-core");
const assert = require("node:assert/strict"), fs=require("node:fs"), path=require("node:path");
const [home,out]=process.argv.slice(2);
const report={errors:[],samples:[],pass:false};
(async()=>{
 const browser=await chromium.launch({channel:process.env.STUDIO_CHANNEL||"msedge"});
 try{
  const p=await browser.newPage({viewport:{width:1280,height:820}});
  p.on("pageerror",e=>report.errors.push(e.message)); p.setDefaultTimeout(6200);
  await p.addInitScript(()=>{
    const view=new EventTarget(); window.chrome=window.chrome||{};window.chrome.webview=view;
    window.commands=[];
    const base={type:"keye-update",current:"1.23.0",stage:"idle",notice:"",automatic:true,acceleration:false,show:false,bytes:68203481,version:"1.23.1",percent:0,notes:"改进连接引导，保留上次的操作进度。\n支持中断后继续下载。"};
    window.noticeUpdate=(stage,more={})=>view.dispatchEvent(new MessageEvent("message",{data:{...base,stage,...more}}));
    view.postMessage=msg=>{
      if(typeof msg!=="string" || !msg.startsWith("keye-update:"))return;
      commands.push(msg.slice(12));
      if(msg.endsWith(":ready"))noticeUpdate("idle");
      if(msg.endsWith(":check"))noticeUpdate("checking",{notice:"正在检查更新…"});
      if(msg.endsWith(":download"))noticeUpdate("downloading",{source:"GitHub",percent:41});
      if(msg.endsWith(":cancel"))noticeUpdate("failed",{notice:"已暂停，稍后可继续下载。"});
      if(msg.endsWith(":skip")||msg.endsWith(":later"))noticeUpdate("idle");
    };
  });
  const url=new URL(JSON.parse(fs.readFileSync(path.join(home,"session.json"))).url);
  url.searchParams.set("desktop","1");
  await p.goto(url.href);
  const dialog=p.locator("#updateDialog"),btn=p.locator("#checkUpdate");
  const state=(stage,more)=>p.evaluate(([s,m])=>noticeUpdate(s,m),[stage,more]);
  const sent=async expected=>assert.equal(await p.evaluate(()=>commands.at(-1)),expected);
  await p.locator("#openStatement").click();await btn.waitFor();
  await p.locator("#librarySettings").screenshot({path:path.join(out,"about.png")});
  await p.locator("#automaticUpdate").uncheck();await sent("disable");
  await p.locator("#accelerateUpdate").check();await sent("proxy");
  await btn.click();await sent("check");assert(await btn.isDisabled());
  await state("current",{notice:"已是最新版本"});assert(!await dialog.isVisible());
  await state("error",{notice:"暂时无法检查更新，请稍后再试。"});assert(await btn.isEnabled());
  await btn.click();
  await state("available",{show:true});await dialog.waitFor();
  await dialog.screenshot({path:path.join(out,"available.png")});
  assert(!(await p.evaluate(()=>commands.includes("download"))));
  await p.locator("#skipUpdate").click();await sent("skip");
  await p.keyboard.press("Escape");
  for(const [width,height] of [[1280,820],[480,530],[360,320],[360,270]]){
    await p.setViewportSize({width,height});
    await state("available",{show:true,notes:"<script>bad()</script>\n"+"更新".repeat(180)});
    assert.equal(await dialog.locator("script").count(),0);
    assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    assert.equal(await p.locator("#startUpdate").innerText(),"立即更新");
    await p.locator("#laterUpdate").click();await sent("later");report.samples.push(width);
  }
  await p.setViewportSize({width:990,height:668});
  await state("available",{show:true});
  await p.locator("#startUpdate").click();await sent("download");
  assert(await p.locator("#startUpdate").isHidden());
  await dialog.screenshot({path:path.join(out,"download.png")});
  await p.locator("#laterUpdate").click();await sent("cancel");
  await p.locator("#startUpdate").click();await sent("download");
  await state("ready",{show:true,notice:"签名和安装包已验证。请先保存文稿并关闭其他可页窗口。"});
  await dialog.screenshot({path:path.join(out,"ready.png")});
  assert(!await p.evaluate(()=>commands.includes("install")));
  await p.locator("#startUpdate").click();await sent("install");
  await state("installing");assert(await p.locator("#laterUpdate").isDisabled());
  await p.keyboard.press("Escape");assert(await dialog.isVisible());
  await state("idle");
  url.searchParams.delete("desktop");
  await p.goto(url.href);await p.locator("#openStatement").click();
  assert(await p.locator("#updatePanel").isHidden());assert.deepEqual(await p.evaluate(()=>commands),[]);
  assert.deepEqual(report.errors,[]);report.pass=true;
 }finally{
  await browser.close();
  fs.writeFileSync(path.join(out,"report.json"),JSON.stringify(report));
  console.log(report);
 }
})().catch(err=>{console.error(err.stack);process.exitCode=1;});
