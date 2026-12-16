// Only use a disposable home. File location is stubbed to avoid opening Explorer.
"use strict";
const {chromium}=require(process.env.STUDIO_PLAYWRIGHT || "playwright-core");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path");
const [home,out,mode]=process.argv.slice(2);
const report={errors:[],checks:[],pass:false};
(async()=>{
  const browser=await chromium.launch({channel:"msedge"});
  try {
    const p=await browser.newPage({viewport:{width:1240,height:830}});
    p.setDefaultTimeout(6300);
    p.on("pageerror",error=>report.errors.push(error.message));
    const local=new URL(JSON.parse(fs.readFileSync(path.join(home,"session.json"),"utf8")).url);
    assert(["127.0.0.1","localhost"].includes(local.hostname));
    await p.goto(local.href);
    await p.locator("#newDeck").waitFor();
    const title="日落之后 · 临时示例";
    const id=await p.evaluate(async title=>(await api("/api/create",{title})).id,title);
    await p.reload();
    await p.click("#all");
    const notices=p.locator("#notice");
    const original=p.locator(".card").filter({has:p.locator('[data-deck="'+id+'"]')});
    await original.waitFor();
    const menu=async (item,name)=>{
      await item.click({button:"right"});
      await p.locator('#deckMenu [data-action="'+name+'"]').click();
    };
    const appears=async part=>p.waitForFunction(value=>document.getElementById("notice").textContent.includes(value),part);
    const drop=()=>p.waitForFunction(()=>!document.getElementById("notice").textContent);
    const top=async()=>p.locator("#items").evaluate(el=>el.getBoundingClientRect().top);
    const capture=name=>p.screenshot({path:path.join(out,name+".png")});
    let file="C:\\教学资料\\幻灯片示例\\第一学期\\课件与课堂展示\\日落之后.htmlppt";
    await p.route("**/api/home/location",route=>route.fulfill({json:{path:file,opened:true,label:"原文件"}}));
    await p.evaluate(()=>{
      const target=document.getElementById("notice");
      window.noticeEvents=[];
      new MutationObserver(()=>window.noticeEvents.push({at:performance.now(),empty:!target.textContent}))
        .observe(target,{subtree:true,characterData:true,childList:true});
    });
    const before=await top();
    await menu(original,"folder");
    await appears(file);
    await p.waitForTimeout(180);
    report.offset=(await top())-before;
    await capture("location");
    if(mode==="baseline"){
      await p.waitForTimeout(3000);
      report.stillVisible=await notices.isVisible();
      assert(report.offset>0 && report.stillVisible);
      report.pass=true;return;
    }
    assert.equal(report.offset,0);
    const box=async()=>notices.evaluate(el=>{
      const r=el.getBoundingClientRect(),s=getComputedStyle(el);
      return {right:document.documentElement.clientWidth-r.right,bottom:innerHeight-r.bottom,width:r.width,height:r.height,position:s.position,
        vertical:r.top>=0,horizontal:r.right<=innerWidth && r.left>=0,
        pageFits:document.documentElement.scrollWidth<=innerWidth,
        clickThrough:s.pointerEvents==="none" && document.elementFromPoint(r.left+5,r.top+5)!==el};
    });
    report.wide=await box();
    assert.equal(report.wide.position,"fixed");
    assert.equal(report.wide.right,16);assert.equal(report.wide.bottom,16);
    assert(report.wide.clickThrough && report.wide.width<=400 && report.wide.height<=125);
    assert.equal(await notices.count(),1);
    assert.equal(await notices.getAttribute("role"),"status");
    assert.equal(await notices.textContent(),"已定位原文件："+file);
    await p.waitForTimeout(1000);
    await menu(original,"copy");
    await appears("已创建");
    await capture("copy");
    await p.waitForTimeout(1160);
    assert.match(await notices.textContent(),/已创建/);
    await drop();
    const times=await p.evaluate(()=>window.noticeEvents);
    assert.deepEqual(times.map(e=>e.empty),[false,false,true]);
    report.visibleMs=Math.round(times[2].at-times[1].at);
    assert(report.visibleMs>=1970 && report.visibleMs<2350,report.visibleMs);
    assert.equal(await notices.isVisible(),false);
    assert.equal(await top(),before);
    report.checks.push("path, no card movement, click through, one toast, latest message gets a fresh 2s");
    const copy=p.locator(".card").filter({hasNot:p.locator('[data-deck="'+id+'"]')}).filter({hasText:title}).first();
    await menu(copy,"rename");
    await p.fill("#renameText","临时副本");
    await p.click("#confirmManage");await appears("已重命名");
    await menu(p.locator(".card").filter({hasText:"临时副本"}),"delete");
    assert(await p.locator("#manage").isVisible());
    await p.click("#cancelManage");
    const again=p.locator(".card").filter({hasText:"临时副本"});
    await menu(again,"delete");await p.click("#confirmManage");
    await appears("未删除磁盘文件");
    assert(await original.isVisible());assert.equal(await again.count(),0);
    await capture("delete");
    await menu(original,"visibility");await appears("已隐藏");
    await p.click("#concealed");
    await menu(original,"visibility");await appears("已恢复显示");
    await p.click("#all");
    await menu(original,"pin");await appears("已置顶");
    await menu(original,"pin");await appears("已取消置顶");
    report.checks.push("copy, rename, cancel, remove only the test copy, hide/show, pin/unpin");
    await p.emulateMedia({reducedMotion:"reduce"});
    await p.setViewportSize({width:388,height:530});
    file="C:\\"+"x".repeat(175)+"\\示例.htmlppt";
    await menu(original,"folder");await appears(file);
    report.narrow=await box();
    assert.equal(report.narrow.right,16);assert.equal(report.narrow.bottom,16);
    assert(report.narrow.horizontal && report.narrow.vertical && report.narrow.clickThrough && report.narrow.pageFits);
    assert.equal(await notices.evaluate(el=>getComputedStyle(el).animationName),"none");
    await capture("narrow");
    await p.focus("#query");
    await drop();
    assert.equal(await p.evaluate(()=>document.activeElement.id),"query");
    assert.equal(await notices.isVisible(),false);
    report.checks.push("narrow viewport, long unbroken path, reduced motion and keyboard focus");
    let release;
    const pending=new Promise(resolve=>{release=resolve});
    await p.route("**/api/import-html",async route=>{
      await pending;
      await route.fulfill({status:400,json:{error:"示例文件无法打开"}});
    });
    await p.locator("#file").setInputFiles({name:"临时打开测试.htmlppt",mimeType:"text/html",buffer:Buffer.from("fixture")});
    await appears("正在打开幻灯片");
    release();
    await appears("示例文件无法打开");
    await drop();
    assert(await p.locator("#openFile").isEnabled());
    report.checks.push("opening progress replaced by file error; auto-close leaves file chooser enabled");
    assert.deepEqual(report.errors,[]);
    report.pass=true;
  } finally {
    await browser.close();
    fs.writeFileSync(path.join(out,"notices.json"),JSON.stringify(report,null,2));
    console.log(report);
  }
})().catch(e=>{console.error(e.stack?.slice(0,510));process.exitCode=1});
