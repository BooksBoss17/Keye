/* Exercise the real home UI with an isolated WebView message bridge. */
const fs=require("fs"),path=require("path"),assert=require("assert/strict");
const {chromium}=require(process.env.STUDIO_PLAYWRIGHT||"playwright-core");
const [home,out]=process.argv.slice(2);
const report={errors:[],samples:[],checks:[],pass:false};
(async()=>{
 const browser=await chromium.launch({channel:process.env.STUDIO_CHANNEL||"msedge"});
 const p=await browser.newPage({viewport:{width:1280,height:820}});
 try{
  p.on("pageerror",e=>report.errors.push(e.message));p.setDefaultTimeout(5500);
  await p.addInitScript(()=>{
    const view=new EventTarget();window.chrome=window.chrome||{};window.chrome.webview=view;
    window.commands=[];
    const send=data=>view.dispatchEvent(new MessageEvent("message",{data}));
    const base={type:"keye-update",current:"1.25.20",notice:"",automatic:true,acceleration:false,
        interval:0,autoDownload:false,bytes:81802867,version:"1.26.0",percent:0,
        notes:"可页 1.26.0\n• 新版上手指南会随版本送达，保留原来的练习。\n• 关闭窗口后可以让可页在后台检查和下载更新。"};
    window.noticeUpdate=(stage,more={})=>send({...base,stage,...more});
    view.postMessage=msg=>{
      if(typeof msg!=="string"||!msg.startsWith("keye-update:"))return;
      const name=msg.slice(12);
      commands.push(name);
      if(name==="ready"){
        send({type:"keye-desktop",closeMode:"ask"});
        noticeUpdate("idle");
      }
      if(name==="check")noticeUpdate("checking",{notice:"正在检查更新…"});
      if(name==="download")noticeUpdate("downloading",{source:"GitHub",percent:41});
      if(name==="cancel")noticeUpdate("paused",{notice:"已暂停，可继续下载。",percent:41});
      if(name==="skip"||name==="later")noticeUpdate("idle");
    };
  });
  const url=new URL(JSON.parse(fs.readFileSync(path.join(home,"session.json"))).url);
  url.searchParams.set("desktop","1");await p.goto(url.href);
  const details=p.locator("#updateDetails"),action=p.locator("#updateAction"),btn=p.locator("#checkUpdate");
  const state=(stage,more)=>p.evaluate(([s,m])=>noticeUpdate(s,m),[stage,more]);
  const sent=async expected=>assert.equal(await p.evaluate(()=>commands.at(-1)),expected);
  const shot=name=>p.screenshot({path:path.join(out,name+".png")});
  const none=()=>p.evaluate(()=>!document.querySelector("dialog[open]"));
  assert(await action.isHidden());
  await p.click("#homeSettings");await p.locator("#closeMode").selectOption("tray");await sent("close:tray");
  await p.locator("#closeMode").selectOption("exit");await sent("close:exit");
  await p.locator("#closeMode").selectOption("ask");await sent("close:ask");
  await p.keyboard.press("Escape");
  await p.locator("#openStatement").click();await btn.waitFor();
  await p.locator("#librarySettings").screenshot({path:path.join(out,"about.png")});
  assert.equal(await p.inputValue("#updateInterval"),"0");
  assert(await p.isChecked("#automaticUpdate"));assert(!await p.isChecked("#autoDownload"));
  await p.uncheck("#automaticUpdate");await sent("disable");
  await p.selectOption("#updateInterval","30");await sent("interval:30");
  await p.check("#autoDownload");await sent("auto-download");
  await p.check("#accelerateUpdate");await sent("proxy");
  await btn.click();await sent("check");assert(await btn.isDisabled());
  await state("current",{notice:"已是最新版本"});assert(!await action.isVisible());
  await state("error",{notice:"暂时无法检查更新，请稍后再试。"});assert(await btn.isEnabled());
  await btn.click();await state("available",{manual:true});
  assert(await p.locator("#settingsUpdate").isVisible());
  assert.equal(await p.locator("dialog[open]").count(),1);
  assert(!await p.evaluate(()=>commands.includes("download")));
  await p.click("#settingsUpdate [data-update=skip]");await sent("skip");
  await p.keyboard.press("Escape");
  report.checks.push("startup, timer, close preferences, acceleration and manual check");
  for (const [width,height] of [[1280,820],[800,480],[550,410],[480,530],[360,320],[360,270]]) {
    await p.setViewportSize({width,height});await p.mouse.move(width-8,height-10);
    await state("available",width>=600?{}:{notes:"<script>bad()</script>\n"+"更新".repeat(180)});
    await action.waitFor();assert.equal(await action.innerText(),"更新可页");
    assert(await details.isHidden());assert(await none());
    if(width===1280)await shot("home");
    await action.hover();await details.waitFor();
    assert.equal(await details.locator("script").count(),0);
    assert(await details.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    const r=await details.boundingBox(),b=await action.boundingBox();
    assert(r.x>=0 && r.y>=0 && r.x+r.width<=width+1 && r.y+r.height<=b.y+1,JSON.stringify([width,r,b]));
    const feedback=await p.locator("#reportProblem").boundingBox();
    assert(b.x<width/2 && b.y+b.height<=feedback.y && Math.abs(feedback.x-b.x)<1 && feedback.y+feedback.height<=height+1,JSON.stringify([width,b,feedback]));
    await shot("hover-"+width+"-"+height);
    await details.locator(".release-heading").hover();await p.waitForTimeout(280);assert(await details.isVisible());
    await p.click("#updateDetails [data-update=later]");await sent("later");report.samples.push({width,height,r,b});
  }
  await p.setViewportSize({width:1170,height:740});await p.mouse.move(670,220);
  await state("available");await action.hover();await details.waitFor();
  await p.mouse.move(670,272);await p.waitForTimeout(325);assert(await details.isHidden());
  await p.keyboard.press("Tab");await action.focus();await details.waitFor();
  await p.keyboard.press("Escape");assert(await details.isHidden());
  await p.keyboard.press("Enter");await sent("download");assert(await none());
  assert.match(await action.innerText(),/41%/);
  await action.hover();await details.waitFor();
  await shot("download");
  await p.click("#updateDetails [data-update=primary]");await sent("cancel");
  await action.click();await sent("download");
  await state("failed",{notice:"下载未完成"});await action.click();await sent("download");
  await state("ready",{percent:100,notice:"签名和安装包已验证。"});
  assert(!await p.evaluate(()=>commands.includes("install")));
  assert(await none());assert.equal(await action.innerText(),"安装并重启");await shot("ready");
  await action.click();await sent("install");
  await state("installing");assert(await action.isDisabled());
  await state("idle");assert(await action.isHidden());assert(await none());
  assert(!await p.evaluate(()=>commands.includes("auto")));
  report.checks.push("no modal, hover notes, keyboard, pause and resume, signed download waits for explicit install");
  url.searchParams.delete("desktop");await p.goto(url.href);await p.click("#openStatement");
  assert(await p.locator("#updatePanel").isHidden());assert.deepEqual(await p.evaluate(()=>commands),[]);
  assert(await p.locator("#closeModeRow").isHidden());assert(await action.isHidden());
  assert.deepEqual(report.errors,[]);report.pass=true;
 }catch(e){
   report.failure=e.stack.slice(0,820);await shot("failed").catch(()=>{});process.exitCode=1;
 }finally{
   await browser.close();
   fs.writeFileSync(path.join(out,"report.json"),JSON.stringify(report,null,2));
   console.log(report);
 }
})().catch(err=>{console.error(err.stack);process.exitCode=1;});
