// Integration test for a disposable Windows build and a disposable ClasspageStudio library.
// Uses WebView2's drag input API with OS file paths, never writes over source presentations.
const path=require("node:path"),fs=require("node:fs"),assert=require("node:assert/strict");
const {execFile}=require("node:child_process"),{promisify}=require("node:util");
const {chromium}=require(process.env.KEYE_BROWSER_TOOLS||"playwright-core");
const env=process.env,[mode,dir]=process.argv.slice(2),samples=env.KEYE_DROP_FIXTURES;
const profile=env.KEYE_DROP_PROFILE,root=env.KEYE_DROP_PROGRAM,folder=path.join(root,"转换文件");
const custom=path.join(profile,"自定 目录");
const sample=name=>path.join(samples,name);
const report={pass:false,steps:[],messages:[],errors:[],downloads:[],progress:[],requests:[]};
const ok=msg=>{report.steps.push(msg);console.log("PASS",msg)};
const delay=t=>new Promise(r=>setTimeout(r,t));
const pack=file=>JSON.parse(fs.readFileSync(file,"utf8").split("id='classpage-data'>")[1].split("</script>")[0]);
const output=d=>fs.existsSync(d)?fs.readdirSync(d).filter(s=>s.toLowerCase().endsWith(".htmlppt")).sort():[];
const write=()=>fs.writeFileSync(path.join(dir,"result.json"),JSON.stringify(report,null,2));
let b,p,dev;
const deck=()=>new URL(p.url()).searchParams.get("deck");
const home=async()=>{
 await p.locator("#newDeck").waitFor();
 await p.waitForLoadState("load");
 await p.waitForFunction(()=>document.querySelector("#newDeck")?.onclick!=null);
};
const back=async()=>{await p.click("#returnHome");await home()};
async function watch(){
 await p.evaluate(()=>{
   if(window.monitored)return;
   window.monitored=true;
   let last="";
   new MutationObserver(()=>{
     const modal=document.querySelector(".ppt-progress[open]");
     if(!modal)return;
     const row=[modal.querySelector(".ppt-filename").innerText,
        modal.querySelector("progress").value,modal.querySelector("[role=status]").textContent];
     if(JSON.stringify(row)!==last){window.recordPptProgress(row);last=JSON.stringify(row)}
   }).observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:["open","value"]});
 });
}
async function dispatch(type,files){
 await dev.send("Input.dispatchDragEvent",{type,x:180,y:125,data:{items:[],files,dragOperationsMask:1}});
}
async function drag(files,opts={}){
 await home();await watch();await dispatch("dragEnter",files);
 if(!opts.suppressed)await p.locator("#dropHint").waitFor({timeout:4400});
 else assert(!await p.locator("#dropHint").isVisible());
 if(opts.capture)await p.screenshot({path:path.join(dir,"drop.png"),scale:"css"});
 await dispatch("dragOver",files);
 await dispatch(opts.cancel?"dragCancel":"drop",files);
}
async function expectError(files,pattern){
 const n=report.requests.length;
 await drag(files);await p.waitForFunction(()=>document.querySelector("#dropHint").hidden);
 const notice=await p.locator("#notice").textContent();
 assert.match(notice,pattern);report.messages.push(notice);
 assert.equal(report.requests.length,n);
}
async function opened(){
 await p.locator("#thumbs .thumb").first().waitFor({timeout:160000});
 assert(deck());return deck();
}
async function settings(){
 await p.click("#homeSettings");await p.locator("#conversionSettings").waitFor();
 await p.waitForFunction(()=>document.querySelector("#conversionPath")?.textContent && !document.querySelector("#chooseConversionFolder").disabled);
}
const closeSettings=()=>p.click("#librarySettings .prefs-close");
async function pick(name){
 const request=promisify(execFile)(env.KEYE_TEST_PWSH,["-NoProfile","-File",env.KEYE_FOLDER_TEST_TOOL,
       "-ProcessId",env.KEYE_DROP_PID,"-Destination",name],{windowsHide:true,timeout:24000});
 await p.locator("#chooseConversionFolder").click({noWaitAfter:true});
 await request.catch(e=>{report.controls=e.stdout;throw e});
 await p.waitForFunction(()=>!document.querySelector("#chooseConversionFolder").disabled,null,{timeout:14000});
}
async function prepareRestart(){
 await home();await settings();
 fs.mkdirSync(custom,{recursive:true});
 await pick(custom);
 assert.equal(await p.locator("#conversionPath").textContent(),custom);
 report.widths=[];
 for(const [width,height] of [[1440,900],[920,560],[480,320],[410,615]]) {
   await dev.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
   await delay(300);
   const checks=await p.locator("#conversionSettings").evaluate(group=>{
     const box=group.getBoundingClientRect();
     const buttons=[...group.querySelectorAll("button")].map(b=>b.getBoundingClientRect());
     const fit=buttons.every(b=>b.left>=box.left-.1&&b.right<=box.right+.1);
     const collision=buttons.some((b,i)=>buttons.slice(i+1).some(c=>b.left<c.right&&b.right>c.left&&b.top<c.bottom&&b.bottom>c.top));
     const pane=group.closest(".prefs-main");
     return {fit,collision,overflow:pane.scrollWidth-pane.clientWidth,scroll:pane.scrollHeight-pane.clientHeight};
   });
   report.widths.push({width,height,...checks});
   assert(checks.fit&&!checks.collision&&checks.overflow<=1,JSON.stringify(checks));
   await p.locator('#librarySettings').screenshot({path:path.join(dir,"settings-"+width+".png"),scale:"css"});
 }
 await dev.send("Emulation.clearDeviceMetricsOverride");
 await closeSettings();ok("changed folder before restart and inspected four viewport sizes");
}
async function externalOpen(){
 const id=await opened();
 const expected=path.join(custom,"早期演示.htmlppt");
 assert.equal(pack(expected).deck.pptImportVersion,3);
 assert.equal(pack(expected).deck.pptEngine,"native");
 await back();await settings();assert.equal(await p.locator("#conversionPath").textContent(),custom);
 await closeSettings();await watch();
 await p.setInputFiles("#file",sample("图形 演示.PpTx"));
 const second=await opened();
 assert.notEqual(second,id);
 assert(fs.existsSync(path.join(custom,"图形 演示.htmlppt")));
 await p.setInputFiles("#file",sample("早期演示.PPT"));
 await p.waitForFunction(expectedId=>new URL(location.href).searchParams.get("deck")===expectedId,id);
 assert.deepEqual(output(custom),["图形 演示.htmlppt","早期演示.htmlppt"].sort());
 assert.deepEqual(output(folder),[]);
 assert.deepEqual(report.errors,[]);
 await back();await settings();await p.click("#resetConversionFolder");
 await p.waitForFunction(expected=>document.querySelector("#conversionPath").textContent===expected,folder);
 await closeSettings();ok("restarted app, Windows file argument, home and editor picker share the chosen folder");
}
async function exercise(){
 await home();
 await p.evaluate(()=>{
   window.dragLog=[];
   for(const type of ['dragenter','dragover','dragleave','dragend','drop'])addEventListener(type,e=>{
     if(window.dragLog.length<40)window.dragLog.push({type,target:e.target.id,related:e.relatedTarget?.id,depth:dragDepth,hidden:document.querySelector('#dropHint')?.hidden});
   });
 });
 const first=sample("图形 演示.PpTx"),second=sample("早期演示.PPT");
 let id;
 if (mode.startsWith("resume")) {
   const prev=await p.evaluate(async()=> (await api("/api/home")).find(x=>x.source_path?.endsWith("图形 演示.htmlppt")));
   assert(prev);
   id=prev.id;
   ok("resume with the validated PPTX fixture");
 } else {
 await settings();
 const showPath=()=>p.locator('#conversionPath').textContent();
 assert.equal(await showPath(),folder);
 await p.locator("#librarySettings").screenshot({path:path.join(dir,"settings.png"),scale:"css"});
 await drag([first],{suppressed:true});assert.equal(report.requests.length,0);
 await closeSettings();
 await drag([first],{capture:true,cancel:true});
 await p.locator("#dropHint").waitFor({state:"hidden",timeout:2600});
 await expectError([sample("无效文件.txt")],/PPTX/);
 await expectError([sample("目录.pptx")],/文件夹/);
 await drag([sample("损坏测试.pptx"),sample("无效文件.txt")]);
 await p.locator("#importMenu[open] [data-state=failed]").waitFor();
 assert.match(await p.locator(".import-error").innerText(),/跳过/);
 await p.click("#clearImports");
 await p.locator("#importList li").waitFor({state:"detached"});
 await p.click("#backgroundImports");
 ok("cursor cancel, open settings, wrong extension, folder and mixed drop");
 await drag([sample("损坏测试.pptx")]);
 await p.waitForFunction(()=>!document.querySelector("#newDeck").disabled && document.querySelector("#notice").textContent.includes("无法读取"),null,{timeout:22000});
 assert.equal(await p.locator(".ppt-progress").count(),0);
 assert.deepEqual(output(folder),[]);
 ok("invalid PPTX returns to home without a partial file");
 await drag([first]);
 await p.locator(".ppt-progress").waitFor({timeout:8000});
 await p.locator(".ppt-progress").screenshot({path:path.join(dir,"progress.png"),scale:"css"});
 id=await opened();
 const file=path.join(folder,"图形 演示.htmlppt");
 assert.equal(pack(file).deck.pptImportVersion,3);
 assert.equal(pack(file).deck.pptFormat,"pptx");
 assert(report.progress.some(([f,v])=>f===path.basename(first)&&v>=3&&v<99));
 const oldNotes=pack(file).deck.slides.p1.notes;
 const area=p.getByLabel("页标题",{exact:true}),text=(await area.inputValue())+" · 已修改并保存";
 await area.fill(text);await area.blur();
 await p.waitForFunction(()=>S.unsaved);
 const savedReply=p.waitForResponse(r=>r.url().endsWith("/api/save-working"));
 await p.click("#save");
 const response=await savedReply;
 const saveState=await response.json();
 assert(response.ok(),saveState.error);
 assert.equal(saveState.file,file);
 assert.equal(pack(file).deck.slides.p1.title,text);
 assert.equal(pack(file).deck.slides.p1.notes,oldNotes);
 await back();await drag([first]);assert.equal(await opened(),id);
 assert.equal(await p.evaluate(async () => (await api("/api/imports")).at(-1).result.deck),id);
 await back();await drag([file]);assert.equal(await opened(),id);
 await back();assert.deepEqual(output(folder),["图形 演示.htmlppt"]);
 const rows=await p.evaluate(()=>api("/api/home"));
 assert.equal(rows.filter(i=>i.id===id).length,1);
 assert.equal(rows.find(i=>i.id===id).source_path,file);
 ok("PPTX drop, progress, Save, re-drop original and HTMLPPT all reuse the same working file");
 }
 const showPath=()=>p.locator('#conversionPath').textContent();
 fs.mkdirSync(custom,{recursive:true});
 await settings();await pick("cancel");assert.equal(await showPath(),folder);
 await pick(custom);assert.equal(await showPath(),custom);
 await p.locator("#librarySettings").screenshot({path:path.join(dir,"custom.png"),scale:"css"});
 await closeSettings();await p.reload();await home();
 await settings();assert.equal(await showPath(),custom);
 await closeSettings();ok("native folder picker, cancel, persistence and reopening settings");
 const conflict=path.join(custom,"早期演示.htmlppt");
 fs.writeFileSync(conflict,"preserve",{flag:"wx"});
 await drag([second]);
 const id2=await opened();
 const saved=path.join(custom,"早期演示 (2).htmlppt");
 const legacy=pack(saved).deck;
 assert.equal(legacy.pptImportVersion,3);
 assert.equal(legacy.pptEngine,"native");
 assert.equal(legacy.pptFormat,"ppt");
 assert(Object.values(legacy.slides).some(item=>item.steps.length>0));
 assert.equal(fs.readFileSync(conflict,"utf8"),"preserve");
 assert(report.progress.some(([f,v])=>f===path.basename(second)&&v>=3&&v<99));
 assert.notEqual(id,id2);
 await back();await drag([first]);assert.equal(await opened(),id);await back();
 assert.deepEqual(output(folder),["图形 演示.htmlppt"]);
 assert.deepEqual(output(custom),["早期演示 (2).htmlppt","早期演示.htmlppt"].sort());
 ok("old PPT with animation, custom path, no overwrite, prior path is stable");
 await watch();
 const beforeCount=await p.evaluate(async()=> (await api("/api/home")).length);
 await p.click("#convertPpt");
 await p.setInputFiles("#convertInput",sample("逐字播放.pptx"));
 await p.locator("#importList li[data-state=done]").filter({hasText:"逐字播放.htmlppt"}).waitFor({timeout:160000});
 await p.click("#backgroundImports");
 const single=path.join(custom,"逐字播放.htmlppt");
 assert.equal(pack(single).deck.pptImportVersion,3);
 assert.equal(pack(single).deck.pptEngine,"native");
 assert.equal(beforeCount,await p.evaluate(async()=> (await api("/api/home")).length));
 assert.deepEqual(report.downloads,[]);ok("separate conversion uses preference without adding a home entry");
 await settings();await p.click('#resetConversionFolder');
 await p.waitForFunction(path=>document.querySelector("#conversionPath").textContent===path,folder);
 assert.equal(fs.readFileSync(conflict,"utf8"),"preserve");assert(fs.existsSync(saved));
 await closeSettings();await drag([second]);assert.equal(await opened(),id2);await back();
 assert.deepEqual(output(folder),["图形 演示.htmlppt"]);
 ok("reset preserves existing files and old PPT can still reopen");
 await drag([sample("静态回归.HTMLPPT")]);await opened();assert.equal(await p.locator("#thumbs .thumb").count(),6);
 await back();await drag([sample("网页测试.HTML")]);
 await p.frameLocator("#canvas > .web-page-frame").getByText("拖入网页",{exact:true}).waitFor();
 await back();ok("HTML and HTMLPPT still open");
 assert.deepEqual(report.errors,[]);
 const history=await p.evaluate(()=>api("/api/imports"));
 assert.equal(history.filter(j=>j.mode==="convert" && j.state==="done").length,1);
 assert(history.some(j=>j.mode==="open" && j.state==="done" && j.result.deck===id));
}
(async()=>{
 try{
   assert(fs.existsSync(path.join(dir,"test-only.marker"))&&profile.includes("demo-")&&root.includes("staging"));
   for(let i=0;i<80&&!b;i++){
    try{b=await chromium.connectOverCDP(env.STUDIO_CDP,{timeout:720})}catch{await delay(200)}
   }
   assert(b);const context=b.contexts()[0];p=context.pages()[0]||await context.waitForEvent("page");
   p.setDefaultTimeout(11500);
   dev=await context.newCDPSession(p);
   await p.exposeFunction("recordPptProgress",row=>report.progress.push(row));
   p.on("pageerror",e=>report.errors.push(e.message.slice(0,200)));
   p.on("download",d=>report.downloads.push(d.suggestedFilename()));
   p.on("request",r=>{
     const route=new URL(r.url()).pathname;
     if(r.method()==="POST" && ["/api/imports","/api/import-html"].includes(route)){
       const h=r.headers();
       report.requests.push({route,open:h["x-studio-open"]==="1",progress:h["x-keye-progress"]==="1"});
     }
   });
   if(mode==="select")await prepareRestart();
   else if(mode==="external")await externalOpen();
   else await exercise();
   report.pass=true;
 }catch(e){
   report.error=e.stack.slice(0,940);console.error(report.error);process.exitCode=1;
   if(p&&!p.isClosed()){
    await p.screenshot({path:path.join(dir,"failed.png"),scale:"css",timeout:3200}).catch(()=>{});
    report.notice=await p.locator("#notice").textContent({timeout:500}).catch(()=>"");
    report.dragLog=await p.evaluate(()=>window.dragLog).catch(()=>null);
    await p.keyboard.press('Escape').catch(()=>{});
   }
 }finally{write();await b?.close()}
})();
