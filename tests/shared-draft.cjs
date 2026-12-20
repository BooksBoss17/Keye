// Launch against a disposable Keye home. Clipboard never touches the OS.
// The editor, issue/cancel/status requests, MCP receipts and replies are real.
"use strict";
const {chromium}=require(process.env.STUDIO_PLAYWRIGHT||"playwright-core");
const {spawn}=require("node:child_process"),{createInterface}=require("node:readline");
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const [home,out]=process.argv.slice(2);
const url=new URL(JSON.parse(fs.readFileSync(path.join(home,"session.json"))).url);
const headers={Authorization:"Bearer "+new URLSearchParams(url.hash.slice(1)).get("access"),"Content-Type":"application/json"};
const report={checks:[],errors:[],issued:[],turns:[]};
const save=()=>fs.writeFileSync(path.join(out,"report.json"),JSON.stringify(report,null,2));
async function api(route,body){
 const res=await fetch(url.origin+route,{headers,method:"POST",body:JSON.stringify(body)});
 assert(res.ok,route+" "+res.status);return res.json();
}
function transport(){
 const script=process.env.CLASSPAGE_TEST_SCRIPT || path.resolve(__dirname,"../studio.py");
 const child=spawn(process.env.CLASSPAGE_TEST_PYTHON||"python",["-B","-X","utf8",script,"--home",home,"mcp"],{windowsHide:true,stdio:["pipe","pipe","inherit"]});
 const closed=new Promise(resolve=>child.once("exit",resolve));
 let seq=0;
 const pending=new Map();
 createInterface({input:child.stdout}).on("line",line=>{
   const v=JSON.parse(line),done=pending.get(v.id);if(!done)return;
   pending.delete(v.id);done(v);
 });
 const call=(method,params)=>new Promise(resolve=>{
   const id=++seq;pending.set(id,resolve);
   child.stdin.write(JSON.stringify({jsonrpc:"2.0",id,method,params})+"\n");
 });
 const tool=async(name,args,fail=false)=>{
   const res=await call("tools/call",{name:"studio_session_"+name,arguments:args});
   assert(!res.error,name);assert.equal(!!res.result.isError,fail,name);
   if(!fail)return JSON.parse(res.result.content[0].text);
 };
 return {call,tool,close:async()=>{child.stdin.end();assert.equal(await closed,0)}};
}

(async()=>{
 const browser=await chromium.launch({channel:"msedge"});
 const agent=transport();
 try{
  await agent.call("initialize",{protocolVersion:"2024-11-05",capabilities:{},clientInfo:{name:"test",version:"1"}});
  const {id}=await api("/api/create",{title:"输入与目标页"});
  const p1=(await(await fetch(url.origin+"/api/state/"+id,{headers})).json()).deck.slides.p1;
  await api("/api/edit/"+id,{op:"edit",base:0,request:crypto.randomUUID(),edits:[
   {path:["slides","p2"],value:{...p1,title:"第二页"}},{path:["order"],value:["p1","p2"]}]});
  url.searchParams.set("deck",id);
  const context=await browser.newContext({viewport:{width:1380,height:882}});
  const p=await context.newPage();
  p.setDefaultTimeout(6800);
  p.on("pageerror",e=>report.errors.push(e.message));
  await p.goto(url.href);
  await p.waitForFunction(()=>SessionDock.ready && SessionDock.room && !!currentDraft);
  const room=await p.evaluate(()=>SessionDock.room);
  const issued=await api("/api/session/issue",{deck:id,room,target:"WorkBuddy",notify_host:"workbuddy"});
  const {credential}=await agent.tool("pair",{code:issued.code,host:"WorkBuddy",label:"输入对照"});
  await p.evaluate(()=>SessionDock.refresh());
  await p.waitForFunction(()=>SessionDock.canChat);
  const field=p.locator("#message");
  const page=n=>p.getByRole("button",{name:new RegExp("^第 "+n+" 页 ")}).click();
  const scope=s=>p.locator('#authoringScope label').filter({has:p.locator('input[value="'+s+'"]')}).click();
  const note="原文保持\n第二段";
  await field.fill(note);
  const read=async label=>{
   const state=await p.evaluate(()=>({page:pageId,mode:authoringScope,text:$("message").value}));
   report.checks.push({label,...state});
   return state.text;
  };
  await read("original");
  await page(2);await read("next");
  await scope("page");await read("page");
  await scope("deck");await read("deck");
  await page(1);await read("first-again");
  await scope("auto");await read("auto");

  assert(report.checks.every(x=>x.text===note));
  assert.equal(report.checks.find(x=>x.label==="first-again").mode,"auto");
  const chosen=async (mode,label)=>{
   const state=await p.evaluate(()=>[authoringScope,$("authoringScope").querySelector("input:checked").value]);
   assert.deepEqual(state,[mode,mode],label);
   assert.equal(await field.inputValue(),note);
   await read(label);
  };
  const preferences=async (view,isHome)=>{
   await view.click(isHome?"#homeSettings":"#settings");
   await view.click(isHome?"#librarySettings-tab-agent":"#editorSettings-tab-agent");
   await view.waitForSelector("#prefResetScope:enabled");
   return view.locator("#prefResetScope");
  };
  await scope("page");await page(1);await chosen("page","same-page");
  await page(2);await chosen("auto","leave-page");
  await scope("deck");await page(1);await chosen("auto","leave-deck");
  await p.evaluate(()=>setAreaMode(true));await page(2);
  await chosen("auto","leave-area");
  assert.equal(await p.evaluate(()=>areaMode),false);
  await scope("deck");
  const box=await preferences(p,false);
  assert(await box.isChecked());
  await box.uncheck();
  await p.waitForFunction(()=>!$("prefResetScope").disabled&&workspaceOptions.resetScopeOnPageChange===false);
  await p.keyboard.press("Escape");
  await page(1);await chosen("deck","sticky-deck");
  await scope("page");await page(2);await chosen("page","sticky-page");
  await p.reload();await p.waitForFunction(()=>SessionDock.canChat && workspaceOptions.resetScopeOnPageChange===false);
  await scope("page");await page(2);await page(1);await chosen("page","sticky-reload");
  const homePage=await context.newPage();
  const homeUrl=new URL(url);homeUrl.searchParams.delete("deck");
  await homePage.goto(homeUrl.href);
  const homeBox=await preferences(homePage,true);
  assert(!await homeBox.isChecked());
  await homeBox.check();await homePage.waitForSelector("#prefResetScope:enabled");
  await homePage.close();
  await p.waitForFunction(()=>workspaceOptions.resetScopeOnPageChange===true);
  await chosen("page","sync-without-switch");
  await page(2);await chosen("auto","sync-next-page");
  await scope("deck");await p.evaluate(()=>pickPage("p1",true));
  await chosen("deck","follow-whole-deck");
  await scope("page");await p.evaluate(()=>pickPage("p2",true));
  await chosen("auto","follow-single-page");
  await page(1);await chosen("auto","manual-after-follow");
  await p.evaluate(()=>{
   const actual=SessionDock.send;
   window.targets=[];
   SessionDock.send=function(context,...args){
    window.targets.push([context.slide,context.scope||"page",!!context.adaptive,args[0]]);
    return actual.call(this,context,...args);
   };
  });
  await field.focus();await p.keyboard.down("Enter");
  await p.evaluate(()=>pickPage("p2"));await p.keyboard.up("Enter");
  assert.equal(await field.inputValue(),note);
  assert.equal(await p.evaluate(()=>targets.length),0);
  for(const [n,mode,expected,adaptive] of [[2,"page","page",false],[1,"deck","deck",false],[2,"auto","deck",true]]){
   const text=mode==="page"?note:"范围 · "+mode;
   if(mode!=="page")await field.fill(text);
   if(mode==="auto"){
    await page(3-n);await scope("deck");await page(n);
    assert.equal(await p.evaluate(()=>authoringScope),"auto");
   }else{
    await page(n);await scope(mode);
   }
   assert.equal(await field.inputValue(),text);
   await p.locator("#sendFeedback").click();
   const item=await agent.tool("receive",{credential,timeout:6});
   assert.equal(item.status,"message");
   const received=[item.context.slide,item.context.scope||"page",!!item.context.adaptive,item.message];
   report.issued.push(received);
   assert.deepEqual(received,["p"+n,expected,adaptive,text]);
   assert.equal(item.liveEditing.command.slide,"p"+n);
   const sent=await p.evaluate(()=>targets.at(-1));
   assert.deepEqual(sent,["p"+n,expected,adaptive,text]);
   report.turns.push(sent);
   await agent.tool("ack",{credential,feedback_id:item.feedbackId});
   await agent.tool("reply",{credential,feedback_id:item.feedbackId,reply:"已收到 "+mode});
   await p.waitForFunction(()=>!feedbackSending);
   await page(3-n);await scope(mode==="deck"?"page":"deck");
   assert.equal(await field.inputValue(),"");
  }
  // Control file I/O latency independently from the editor and MCP.
  await p.evaluate(()=>window.confirm=()=>true);
  let releaseImage,releasePath;
  const imageGate=new Promise(r=>releaseImage=r),pathGate=new Promise(r=>releasePath=r);
  await p.route("**/api/asset",async route=>{
   await imageGate;
   await route.fulfill({json:{asset:"asset1"}});
  });
  await p.route("**/api/feedback-file",async route=>{
   const name=decodeURIComponent(route.request().headers()["x-filename"]);
   if(name==="迟到.html")await pathGate;
   await route.fulfill({json:{path:"C:\\教学\\"+name}});
  });
  const long=note.repeat(38);
  await field.fill(long);
  await field.evaluate(f=>{f.scrollTop=0;f.setSelectionRange(0,0);});
  await p.evaluate(()=>{
   window.inFlight=addFeedbackFiles(["图像.png","实验.html","实验.html","图表.html"].map(n=>new File(["x"],n)));
  });
  await p.waitForFunction(()=>$("message").value.includes("图表.html"));
  const batch=long+"\nC:\\教学\\图像.png\nC:\\教学\\实验.html\nC:\\教学\\图表.html";
  assert.equal(await field.inputValue(),batch);
  report.beforeImage=await field.evaluate(f=>[document.activeElement===f,f.scrollHeight-f.scrollTop-f.clientHeight,f.selectionEnd===f.value.length,!!document.querySelector(".path-flash"),$("sendFeedback").disabled]);
  assert.deepEqual(report.beforeImage,[true,0,true,true,true]);
  await page(2);await scope("page");await page(1);
  assert.equal(await field.inputValue(),batch);
  assert.equal(await p.evaluate(()=>authoringScope),"auto");
  await field.fill("补一句\n"+batch);
  await field.evaluate(f=>f.setSelectionRange(1,2));
  releaseImage();await p.evaluate(()=>window.inFlight);
  assert.equal(await field.inputValue(),"补一句\n"+batch);
  assert.deepEqual(await field.evaluate(f=>[f.selectionStart,f.selectionEnd]),[1,2]);
  await p.waitForFunction(()=>!document.querySelector(".path-flash"));
  await p.evaluate(()=>{window.late=addFeedbackFiles([new File(["x"],"迟到.html")])});
  await field.fill("编辑中的新文字");
  await field.evaluate(f=>f.setSelectionRange(2,4));
  releasePath();await p.evaluate(()=>window.late);
  assert.equal(await field.inputValue(),"编辑中的新文字\nC:\\教学\\迟到.html");
  assert.deepEqual(await field.evaluate(f=>[f.selectionStart,f.selectionEnd]),[2,4]);
  report.late=true;
  report.isolation=await p.evaluate(()=>{
    const f=$("message"),k=currentDraft,doc=docId,model=workerModel,deck=workerDeck;
    const a=f.value;
    workerDeck=docId;workerModel="test";renderDock(true);
    const blank=!f.value;
    draftImages(currentDraft).set("card",{name:"API.pdf",asset:"test"});
    f.value="API text";f.dispatchEvent(new Event("input"));
    setAuthoringScope("deck");pickPage("p2");
    const cards=authoringScope==="auto"&&f.value==="API text"&&!$("apiFiles").hidden&&$("apiFiles").textContent.includes("API.pdf");
    workerDeck=deck;workerModel=model;renderDock(true);
    const back=f.value===a&&$("apiFiles").hidden;
    docId="test-separate-"+doc;
    const other=composerDraft(false),empty=!restoreDraft(other);
    messageDraft.set(other,"another");
    docId=doc;
    return {blank,cards,back,empty,separate:composerDraft(false)===k&&restoreDraft(k)===a&&other!==k};
  });
  assert(Object.values(report.isolation).every(Boolean));
  assert.equal(await p.evaluate(()=>targets.length),3);
  assert.deepEqual(report.errors,[]);
  report.pass=true;
  console.log(JSON.stringify({checks:report.checks.length,turns:report.turns.length,pass:true}));

 }finally{save();await agent.close();await browser.close()}
})().catch(e=>{console.error(e.stack?.slice(0,480));process.exitCode=1});
