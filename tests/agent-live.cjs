"use strict";
// Runs against a disposable browser or an isolated install. All calls, including
// an intentionally late HTTP reply, stay on loopback. No API credentials needed.
const {chromium} = require(process.env.KEYE_BROWSER_TOOLS || process.env.STUDIO_PLAYWRIGHT);
const {spawn}=require("node:child_process"), {createInterface}=require("node:readline");
const fs=require("node:fs"),path=require("node:path"),http=require("node:http"),zlib=require("node:zlib");
const assert=require("node:assert/strict");
const native=!!process.env.STUDIO_CDP;
const [home,output]=process.argv.slice(2);
const dir=path.resolve(output);
assert.ok(path.resolve(home).startsWith(path.dirname(dir)+path.sep));
const wait=ms=>new Promise(done=>setTimeout(done,ms)), req=()=>crypto.randomUUID();
const report={passed:false,native,checks:[],layout:[],errors:[]};
const record=name=>{report.checks.push(name);console.log("OK",name)};
let p,browser,dev,client,id,provider;
const snap=name=>p.screenshot({path:path.join(dir,name+".png"),scale:"css",timeout:6500});
const api=(url,body)=>p.evaluate(([url,body])=>api(url,body),[url,body]);
const edit=(command,fail=false)=>client.tool("edit",{id,command},fail);
const task=(action,params,fail)=>edit({op:"task",action,...params},fail);
const prop=(slide,key,value)=>({path:["slides",slide,"elements","title",key],value});
const checkPage=(slide,word)=>p.waitForFunction(([slide,word])=>pageId===slide &&
  (!word || S.deck.slides[slide].elements.title.text===word),[slide,word]);
const untilState=word=>p.waitForFunction(word=>!document.getElementById("agentBar").hidden &&
  document.getElementById("agentState").textContent.includes(word),word);
const click=s=>p.locator(s).click();
const state=()=>api("/api/state/"+id);
async function viewport(width,height,deviceScaleFactor=1) {
  if(!native)await p.setViewportSize({width,height});
  await dev.send("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor,mobile:false});
  await p.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
}
function transport(){
  const proc=spawn(process.env.CLASSPAGE_TEST_PYTHON,["-B","-X","utf8",process.env.CLASSPAGE_TEST_SCRIPT,
    "--home",home,"mcp"],{windowsHide:true,stdio:["pipe","pipe","inherit"]});
  const closed=new Promise(done=>proc.once("exit",done)), pending=new Map();
  let index=0;
  createInterface({input:proc.stdout}).on("line",line=>{
    const r=JSON.parse(line),cb=pending.get(r.id);
    if(cb){pending.delete(r.id);cb(r)}
  });
  const call=(method,params={})=>new Promise((resolve,reject)=>{
    const id=++index;
    const timer=setTimeout(()=>{pending.delete(id);reject(Error(method+" timed out"))},14000);
    pending.set(id,r=>{clearTimeout(timer);resolve(r)});
    proc.stdin.write(JSON.stringify({jsonrpc:"2.0",id,method,params})+"\n");
  });
  async function tool(name,args,fail=false){
    const res=await call("tools/call",{name:"studio_"+name,arguments:args});
    assert.ok(!res.error);
    assert.equal(!!res.result.isError,fail,name+" "+res.result.content[0].text.slice(0,130));
    return fail?res.result.content[0].text:JSON.parse(res.result.content[0].text);
  }
  return {call,tool,close:async()=>{proc.stdin.end();assert.equal(await closed,0)}};
}
async function create(){
  id=(await api("/api/create",{title:"光的折射 · 课堂演示"})).id;
  const doc=(await state()).deck;
  const text=(name,text,x,y,w,size,color,bold=false)=>({type:"text",name,text,x,y,w,h:84,size,color,bold,
    fill:"transparent",align:"left",font:"system-ui",rotation:0});
  const page=(title,n,body)=>({...doc.slides.p1,title,background:"#f4f8ff",order:["kicker","title","body","foot"],
    elements:{
      kicker:text("章节","物理  /  光学      0"+n,76,75,640,22,"#2463ce",true),
      title:text("主标题",title,76,161,750,54,"#102d52",true),
      body:text("说明",body,78,270,790,28,"#43597a"),
      foot:text("页脚","观察现象     ·     记录光路     ·     交流发现",78,425,720,19,"#6f89a7")
    }});
  const edits=[{path:["slides","p1"],value:page("光的折射",1,"光从空气进入水中时，传播方向会改变吗？")},
    {path:["slides","p2"],value:page("观察光路",2,"改变入射角，观察光线的传播方向。")},
    {path:["order"],value:["p1","p2"]}];
  await api("/api/edit/"+id,{op:"edit",request:req(),base:0,edits});
  await p.evaluate(id=>location.assign(workspaceURL(id)),id);
  await p.waitForFunction(()=>typeof SessionDock!=="undefined" && SessionDock.ready && !!S);
  await checkPage("p1");
}
async function settings(home=false) {
  await click(home?"#homeSettings":"#settings");
  await click(home?"#librarySettings-tab-agent":"#editorSettings-tab-agent");
  await p.waitForFunction(()=>!document.getElementById("prefShowAgentEdits").disabled);
}
async function toggle(selector,enabled) {
  await p.locator(selector).setChecked(enabled);
  await p.waitForFunction(([s,b])=>!document.querySelector(s).disabled && document.querySelector(s).checked===b,[selector,enabled]);
}
async function closeSettings() {await click("dialog[open] .prefs-close")}
async function first(){
  await p.waitForFunction(()=>!!document.querySelector("#convertPpt")?.onclick);
  await viewport(1290,845);
  await settings(true);
  for(const [s,v] of [["#prefShowAgentEdits",true],["#prefAllowAgentInterrupt",true],["#prefFollowAgentEdits",false]])
    assert.equal(await p.isChecked(s),v);
  await toggle("#prefFollowAgentEdits",true);
  await closeSettings();
  await create();
  await settings();
  assert.ok(await p.isChecked("#prefFollowAgentEdits"));
  await toggle("#prefFollowAgentEdits",false);
  await p.locator("#prefFollowAgentEdits").scrollIntoViewIfNeeded();
  await snap("settings");
  await closeSettings();
  record("主页与编辑器共用三项偏好，默认开启展示及打断，默认不切页");
  const init=await client.call("initialize",{protocolVersion:"2024-11-05",capabilities:{},clientInfo:{name:"isolated",version:"1"}});
  assert.match(init.result.instructions,/action='progress'/);
  assert.equal((await client.call("tools/list")).result.tools.length,14);
  const began=await task("begin",{request:req(),total:3}),taskId=began.taskId;
  await untilState("正在处理");
  await task("progress",{taskId,slide:"p1",object:"title"});
  await untilState("正在编辑");
  await p.locator("#agentFocus .agent-box").waitFor();
  await wait(300);
  const inspect=await p.evaluate(()=>{
    const b=document.querySelector(".agent-box").getBoundingClientRect(),a=document.querySelector("#canvas [data-object=title]").getBoundingClientRect();
    return {glow:getComputedStyle(agentGlow).animationName, box:Math.abs(a.x-b.x-3)+Math.abs(a.width-b.width+6),
      boxes:agentFocus.querySelectorAll(":scope > .agent-box").length,
      extraMarkers:agentFocus.querySelectorAll(":scope > :not(.agent-box), svg, .agent-pointer").length,
      pointerEvents:getComputedStyle(agentFocus).pointerEvents, hit:!document.elementFromPoint(a.left+6,a.top+6).closest("#agentGlow,#agentFocus"),
      target:agentTarget.textContent,bar:agentBar.getBoundingClientRect().height};
  });
  assert.equal(inspect.glow,"keye-agent-breathe");assert.ok(inspect.hit && inspect.box<2);assert.equal(inspect.pointerEvents,"none");
  assert.equal(inspect.boxes,1);
  assert.equal(inspect.extraMarkers,0);
  assert.match(inspect.target,/第 1 页.*主标题/);
  report.inspect=inspect;
  await snap("working");
  for(const size of [[1440,900,1],[1072,734,1.5],[818,568,1.25],[480,320,1],[360,270,1.5]]){
    await viewport(...size);
    const layout=await p.evaluate(()=>{
      const b=agentBar.getBoundingClientRect(),r=agentStop.getBoundingClientRect(),w=workspace.getBoundingClientRect();
      const a=document.querySelector("#canvas [data-object=title]").getBoundingClientRect(), box=document.querySelector(".agent-box").getBoundingClientRect();
      const misalignment=Math.abs(a.x-box.x-3)+Math.abs(a.y-box.y-3)+Math.abs(a.width-box.width+6);
      const boxesOnly=agentFocus.childElementCount===1 && agentFocus.firstElementChild.matches(".agent-box:empty");
      return {misalignment,boxesOnly,hit:agentStop.contains(document.elementFromPoint(r.x+5,r.y+5)),bottom:w.bottom-innerHeight,
        gap:w.top-b.bottom, overflow:agentBar.scrollWidth-innerWidth,clip:r.right-innerWidth};
    });
    report.layout.push({size,...layout});
    assert.ok(layout.hit&&Math.abs(layout.bottom)<1.1&&Math.abs(layout.gap)<1.1&&layout.overflow<=1&&layout.clip<=0,JSON.stringify(layout));
  }
  await snap("narrow");
  assert.ok(report.layout.every(r=>r.misalignment<3 && r.boxesOnly),JSON.stringify(report.layout.map(r=>r.misalignment)));
  await viewport(1290,845);
  await p.emulateMedia({reducedMotion:"reduce"});
  assert.equal(await p.evaluate(()=>getComputedStyle(agentGlow).animationName),"none");
  await p.emulateMedia({reducedMotion:"no-preference"});
  record("蓝色呼吸光、仅有对象高亮框、鼠标事件穿透、5 组尺寸与缩放、减少动态效果");
  for(const format of ["htmlppt","html"]){
    const resp=await p.context().request.get(new URL("/api/export/"+id+"?format="+format,p.url()).href);
    assert.ok(resp.ok());
    const bytes=await resp.body();
    const doc=require("./read-export.cjs")(bytes,format==="htmlppt");
    assert.ok(doc.deck.order.length);
    const content=format==="html" ? bytes.toString("utf8") : JSON.stringify(doc);
    assert.doesNotMatch(content,/agentGlow|agentFocus|agent-activity|agentBar|agentStop/);
  }
  if(!native){
    await click("#present");await p.locator("#presentation").waitFor();
    assert.equal(await p.isVisible("#agentBar"),false);
    assert.equal(await p.isVisible("#agentGlow"),false);
    await snap("presentation");
    await p.keyboard.press("Escape");
    await p.locator("#presentation").waitFor({state:"hidden"});
    await untilState("正在编辑");
  }
  record("HTML 与 HTMLPPT 导出隔离"+(native?"":"、放映隐藏状态"));
  const step={taskId,request:req(),base:began.revision,edits:[prop("p1","text","探究光的折射")]};
  const saved=await task("step",step);
  assert.deepEqual(await task("step",step),saved);
  await checkPage("p1","探究光的折射");
  await task("progress",{taskId,slide:"p2",object:"title"});
  await p.locator('.thumb.agent-current[data-slide="p2"]').waitFor();
  await checkPage("p1");
  await click("#agentFollow");
  await checkPage("p2");
  await p.waitForFunction(()=>!agentFocus.hidden && agentFocus.childElementCount===1 &&
    agentFocus.firstElementChild.matches(".agent-box:empty"));
  await snap("following");
  await click('.thumb[data-slide="p1"]');
  await wait(640);await checkPage("p1");
  assert.equal(await p.getAttribute("#agentFollow","aria-pressed"),"false");
  record("逐步提交、重复回执、跨页提示、按需跟随与手动暂停");
  await p.reload();
  await p.waitForFunction(()=>typeof SessionDock!=="undefined" && SessionDock.ready);
  await untilState("正在编辑");
  await click("#agentStop");await untilState("已打断");
  assert.match(await p.textContent("#agentSteps"),/保留 1 步/);
  await snap("interrupted");
  assert.match(await task("step",{taskId,base:saved.revision,request:req(),edits:[prop("p2","text","迟到请求")]},true),/打断/);
  assert.equal((await state()).revision,saved.revision);
  await click("#agentUndo");await untilState("已撤销");await checkPage("p1","光的折射");
  await click("#agentDismiss");
  record("刷新恢复、打断已提交一步的任务、阻断迟到写入、整次安全撤销");
}

(async()=>{
 try{
  if(native){
    assert.ok(process.env.STUDIO_CDP.startsWith("http://127.0.0.1:"));
    for(let i=0; i<75&&!browser; i++)try{browser=await chromium.connectOverCDP(process.env.STUDIO_CDP,{timeout:800})}catch{await wait(180)}
    const ctx=browser.contexts()[0];p=ctx.pages()[0]||await ctx.waitForEvent("page");
  }else{
    browser=await chromium.launch({channel:"msedge"});
    p=await browser.newPage({viewport:{width:1290,height:845}});
  }
  p.on("pageerror",error=>report.errors.push(error.message.slice(0,220)));
  p.setDefaultTimeout(8000);
  dev=await p.context().newCDPSession(p);
  client=transport();
  if(!native)await p.goto(JSON.parse(fs.readFileSync(path.join(home,"session.json"))).url);
  await first();
  await recovery();
  await rapid();
  await handsOn();
  await preferencesAndLegacy();
  await paired();
  await manualHandoff();
  await apiFlow();
  assert.equal(await p.evaluate(()=>S.deck.title),"光的折射 · 课堂演示");
  await click("#returnHome");
  await p.locator(".exit-choice[open]").waitFor();
  await snap("leave");
  await p.locator(".exit-choice[open]").getByRole("button",{name:"不保存并退出",exact:true}).click();
  await p.waitForFunction(()=>!!document.querySelector("#convertPpt")?.onclick);
  assert.equal(await p.locator("#agentBar").count(),0);
  record("隔离文稿触发未保存提示，明确放弃样稿后返回主页");
  assert.deepEqual(report.errors,[]);
  report.passed=true;
 }catch(error){
  report.error=error.stack.slice(0,1800);console.error(report.error,report.errors);process.exitCode=1;
  if(p&&!p.isClosed()){await snap("failed").catch(()=>{});await p.keyboard.press("Escape").catch(()=>{})}
 }finally{
  fs.writeFileSync(path.join(dir,"result.json"),JSON.stringify(report,null,2));
  if(provider){provider.closeAllConnections();provider.close()}
  await client?.close();
  await browser?.close();
 }
})();

async function preferencesAndLegacy(){
  // The current editor exposes the composer only after pairing. Confirm
  // both states before exercising the original focus/stop tests.
  await p.locator("#connectAgent").waitFor({state:"visible"});
  await p.locator("#message").waitFor({state:"hidden"});
  const room=await p.evaluate(()=>SessionDock.room);
  const ticket=await api("/api/session/issue",{deck:id,room});
  const {link}=await client.tool("session_pair",{code:ticket.code,host:"其他 MCP 客户端",label:"临时草稿测试"});
  await p.evaluate(()=>SessionDock.refresh());
  await p.waitForFunction(()=>SessionDock.bound && SessionDock.canChat);
  const start=await task("begin",{request:req(),slide:"p1",object:"title"});
  const taskId=start.taskId;
  await untilState("正在编辑");
  const prefer=async(show,allow)=>{
    await settings();
    await toggle("#prefShowAgentEdits",show);
    await toggle("#prefAllowAgentInterrupt",allow);
    await closeSettings();
    await p.waitForFunction(([show,allow])=>
      agentBar.hidden===(!show&&!allow) && (!agentStop.hidden && !agentBar.hidden)===allow &&
      (!agentGlow.hidden && !agentBar.hidden)===show && (!agentFollow.hidden&&!agentBar.hidden)===show,[show,allow]);
  };
  await prefer(true,false);
  const refused=await p.evaluate(async task=>{
    try{await api("/api/agent/cancel",{deck:docId,room:SessionDock.room,task});return false}
    catch(e){return e.message.includes("关闭打断")}
  },taskId);
  assert.ok(refused);
  await prefer(false,false);
  await prefer(false,true);
  assert.equal(await p.textContent("#agentTarget"),"");
  await snap("minimal");
  await prefer(true,true);
  await p.locator("#message").fill("这份输入不要丢失");
  await task("progress",{taskId,slide:"p2",object:"title"});
  await p.waitForFunction(()=>agentTarget.textContent.includes("第 2 页"));
  assert.ok(await p.evaluate(()=>document.activeElement.id==="message" && pageId==="p1"));
  await click("#agentStop");await untilState("已打断");
  assert.equal(await p.inputValue("#message"),"这份输入不要丢失");
  await p.locator("#message").fill("");
  await click("#agentDismiss");
  await api("/api/session/disconnect",{deck:id,room,link});
  await p.evaluate(()=>SessionDock.refresh());
  await p.waitForFunction(()=>!SessionDock.bound);
  record("显示与打断四种组合、服务端开关保护、输入中刷新状态和草稿保护");
  const before=await state();
  const legacy={op:"edit",request:req(),base:before.revision,edits:[prop("p1","text","不应写入")]};
  const pending=edit(legacy,true);
  await untilState("正在编辑");
  await click("#agentStop");
  await untilState("已打断");
  assert.match(await pending,/打断/);
  assert.match(await edit(legacy,true),/打断/);
  assert.equal((await state()).revision,before.revision);
  await click("#agentDismiss");
  const direct={op:"edit",request:req(),base:before.revision,edits:[prop("p1","color","#205da3")]};
  const result=await edit(direct);
  assert.deepEqual(await edit(direct),result);
  await untilState("已完成");
  await click("#agentUndo");await untilState("已撤销");await click("#agentDismiss");
  record("传统单次 MCP 写入前打断、重复请求被拒绝、成功重试幂等");
}
async function paired(){
  const room=await p.evaluate(()=>SessionDock.room);
  const ticket=await api("/api/session/issue",{deck:id,room});
  const {credential,link}=await client.tool("session_pair",{code:ticket.code,host:"其他 MCP 客户端",label:"测试助手"});
  await p.waitForFunction(()=>SessionDock.bound);
  await queueFlow(credential);
  const send=async text=>{
    await p.fill("#message",text);await click("#sendFeedback");
    await p.waitForFunction(text=>SessionDock.history.some(m=>m.message===text),text);
    const r=await client.tool("session_receive",{credential,timeout:0});
    assert.equal(r.status,"message");assert.equal(r.message,text);
    assert.ok(r.liveEditing.command.taskId===r.feedbackId);
    await client.tool("session_ack",{credential,feedback_id:r.feedbackId});
    return r;
  };
  const first=await send("请调整两页标题");
  const bound={taskId:first.feedbackId,credential};
  await task("progress",{...bound,slide:"p1",object:"title",total:2});
  await untilState("正在编辑");
  const step=await task("step",{...bound,request:req(),base:first.revision,edits:[prop("p1","text","第一步已保留")]});
  await checkPage("p1","第一步已保留");
  await task("progress",{...bound,slide:"p2",object:"title"});
  await p.waitForFunction(()=>agentTarget.textContent.includes("第 2 页"));
  await click("#agentStop");
  await untilState("已打断");
  await p.waitForFunction(()=>SessionDock.history.some(m=>m.state==="cancelled"));
  assert.ok(await p.evaluate(()=>SessionDock.bound));
  const manual=await api("/api/edit/"+id,{op:"edit",actor:"本人",request:req(),base:step.revision,edits:[prop("p2","text","手动接管")]});
  await p.locator("#agentUndo").waitFor({state:"hidden"});
  const refused=await client.tool("session_reply",{credential,feedback_id:first.feedbackId,reply:"迟到回复",
    base:manual.revision,edits:[prop("p2","text","不应写入")]},true);
  assert.match(refused,/打断/);
  const after=await state();
  assert.equal(after.revision,manual.revision); assert.equal(after.deck.slides.p2.elements.title.text,"手动接管");
  assert.equal(after.deck.slides.p1.elements.title.text,"第一步已保留");
  await click("#agentDismiss");
  const second=await send("再改第一页");
  const answer={credential,feedback_id:second.feedbackId,reply:"已改",edits:[prop("p1","text","再次编辑成功")]};
  const applied=await client.tool("session_reply",answer);
  assert.deepEqual(await client.tool("session_reply",answer),applied);
  await checkPage("p1","再次编辑成功");await untilState("已完成");
  await api("/api/session/disconnect",{deck:id,room,link});
  await p.waitForFunction(()=>!SessionDock.bound);
  await click("#agentDismiss");
  record("配对会话发送、领取、分步写入、只打断单次任务、本人接管、拒绝迟到回复与重新编辑");
}

async function apiFlow(){
  // Decode the swatches from the test image. No live provider is contacted.
  const swatches={"230,20,20":"R","10,165,55":"G","25,65,225":"B","250,215,5":"Y","15,15,15":"K","160,40,200":"P"};
  let release, slow=0, fast=0, resume;
  const apiQueue=[];
  provider=http.createServer(async (request,response)=>{
    if(request.method==="GET" && request.url==="/v1/models"){
      response.writeHead(200,{"content-type":"application/json"});
      response.end(JSON.stringify({data:[{id:"fixture"}]}));
      return;
    }
    if(request.method!=="POST" || request.url!=="/v1/chat/completions"){
      response.writeHead(404);response.end();return;
    }
    const chunks=[];for await(const chunk of request)chunks.push(chunk);
    const payload=JSON.parse(Buffer.concat(chunks));
    const respond=content=>{response.writeHead(200,{"content-type":"application/json"});response.end(JSON.stringify({choices:[{message:{content}}]}))};
    if(payload.messages.length===1){
      const png=Buffer.from(payload.messages[0].content[1].image_url.url.split(",")[1],"base64");
      const offset=png.indexOf("IDAT"),bytes=zlib.inflateSync(png.subarray(offset+4,offset+4+png.readUInt32BE(offset-4)));
      const code=[0,1,2,3,4].map(i=>swatches[[...bytes.subarray(1+180*i,4+180*i)].join(",")]).join("");
      return respond(code);
    }
    const data=JSON.parse(payload.messages[1].content);
    if(data.instruction.startsWith("队列测试")){
      apiQueue.push([data.instruction,data.page.title]);
      const answer=()=>respond(JSON.stringify({edits:[{path:["slides","p1","title"],value:data.instruction}],reply:"完成"}));
      if(data.instruction==="队列测试一")resume=answer;
      else answer();
      return;
    }
    if(data.instruction==="延迟响应"){
      slow++; release=()=>respond(JSON.stringify({edits:[prop("p1","text","不应迟到覆盖")],reply:"旧请求"}));
    }else{
      fast++;respond(JSON.stringify({edits:[prop("p1","text","新任务已完成")],reply:"完成"}));
    }
  });
  await new Promise(resolve=>provider.listen(0,"127.0.0.1",resolve));
  const endpoint="http://127.0.0.1:"+provider.address().port+"/v1";
  const profile=await api("/api/model-profiles",{action:"save",name:"本机测试",model:"fixture",endpoint,key:""});
  const identity=async()=>(await api("/api/model-profiles")).find(r=>r.id===profile.id);
  await api("/api/model-profiles",{...await identity(),action:"test"});
  await api("/api/agent",{id,enabled:true,profile:await identity()});
  await p.waitForFunction(()=>workerModel==="fixture");
  await p.fill("#message","延迟响应");await click("#sendFeedback");
  await untilState("正在处理");
  for(let i=0;!release&&i<50;i++)await wait(50);
  assert.ok(release);
  await click("#agentStop");await untilState("已打断");
  await p.waitForFunction(()=>S.feedback.some(f=>f.state==="cancelled"));
  await click("#agentDismiss");
  await p.fill("#message","继续处理");await click("#sendFeedback");
  await checkPage("p1","新任务已完成");
  const before=await state();
  assert.equal(before.feedback.at(-2).state,"cancelled");
  assert.equal(before.feedback.at(-1).state,"resolved");
  assert.equal(slow,1);assert.equal(fast,1);
  release();
  await wait(1700);
  const after=await state();
  assert.equal(after.revision,before.revision);assert.equal(after.deck.slides.p1.elements.title.text,"新任务已完成");
  const submitMessage=async(text,selector)=>{
    await p.fill("#message",text);
    await click(selector);
    await p.waitForFunction(()=>!feedbackSending&&!document.getElementById("message").value);
  };
  await submitMessage("队列测试一","#sendFeedback");
  for(let i=0;!resume&&i<60;i++)await wait(50);
  assert.ok(resume);
  await p.waitForFunction(()=>sendLabel.textContent==="排队");
  await submitMessage("队列测试二","#sendFeedback");
  await p.waitForFunction(()=>queueItems.children.length===1);
  await wait(1150);
  assert.equal(apiQueue.length,1);
  await submitMessage("队列测试三","#interruptFeedback");
  await p.waitForFunction(()=>S.deck.slides.p1.title==="队列测试二",undefined,{timeout:13500});
  assert.deepEqual(apiQueue.map(e=>e[0]),["队列测试一","队列测试三","队列测试二"]);
  assert.equal(apiQueue[2][1],"队列测试三");
  resume();await wait(1600);
  const final=await state();
  assert.equal(final.deck.slides.p1.title,"队列测试二");
  assert.deepEqual(final.feedback.slice(-3).map(f=>f.state),["cancelled","resolved","resolved"]);
  assert.equal(apiQueue.length,3);
  record("API 排队不提前发出、优先消息先执行、等待消息看到最新内容、迟到响应被丢弃");
  await api("/api/agent",{enabled:false});
  record("回环 API 识图握手、阻塞请求打断、新任务先完成、旧响应迟到不写入且不重试");
}

async function rapid(){
  const before=await state();
  const a=(await task("begin",{request:req(),slide:"p1",object:"title",total:4})).taskId;
  let base=before.revision;
  for(let i=0;i<4;i++){
    const page=i%2===0?"p1":"p2";
    base=(await task("step",{taskId:a,request:req(),base,edits:[prop(page,"text","操作 "+(i+1))]})).revision;
  }
  await untilState("正在编辑");
  await p.waitForFunction(()=>agentSteps.textContent.includes("4 / 4"));
  await p.reload();
  await p.waitForFunction(()=>typeof SessionDock!=="undefined" && SessionDock.ready);
  await untilState("正在编辑");
  await click("#agentSteps");
  await p.locator("#agentHistory").waitFor();
  assert.equal(await p.locator("#agentStepList li").count(),4);
  assert.match(await p.textContent("#agentStepList li:first-child"),/第 4 步.*第 2 页/);
  await snap("steps");
  await click("#agentStepList li:first-child button");
  await checkPage("p2","操作 4");
  const b=(await task("begin",{request:req(),slide:"p2",object:"title"})).taskId;
  await p.locator("#agentJobs").waitFor();
  await p.locator("#agentJobs").selectOption(a);
  await click("#agentStop");
  await p.waitForFunction(b=>agentJobs.value===b&&!agentStop.hidden,b);
  assert.equal((await task("status",{taskId:a})).job.phase,"cancelled");
  assert.equal((await task("status",{taskId:b})).job.phase,"editing");
  await click("#agentStop");
  await untilState("已打断");
  await p.locator("#agentJobs").selectOption(a);
  await click("#agentUndo");
  await p.waitForFunction(()=>S.deck.slides.p2.elements.title.text==="观察光路");
  await p.waitForFunction(()=>!agentBar.hidden);
  while(await p.isVisible("#agentDismiss")) await click("#agentDismiss");
  await click('.thumb[data-slide="p1"]');
  record("高速连续写入、刷新恢复最近步骤、跳转对应页面、两个并行任务分别打断与撤销");
}
async function handsOn(){
  await checkPage("p1");
  const box=await p.locator("#canvas [data-object=title]").boundingBox();
  await p.mouse.move(box.x+30,box.y+20);
  await p.mouse.down();
  await p.waitForFunction(()=>!!drag);
  const holder=await p.locator("#holder").boundingBox();
  const a=(await task("begin",{request:req(),slide:"p2",object:"title"})).taskId;
  await untilState("正在编辑");
  await wait(310);
  const after=await p.locator("#holder").boundingBox();
  await p.mouse.up();
  report.dragShift=Math.abs(holder.y-after.y)+Math.abs(holder.height-after.height);
  assert.ok(report.dragShift<1,JSON.stringify({holder,after}));
  await p.locator("#canvas [data-object=title]").dblclick({position:{x:38,y:22}});
  await p.locator(".rt-editing [contenteditable=true]").waitFor();
  await p.keyboard.press("Control+a");
  await p.keyboard.insertText("手动保留的输入");
  await task("progress",{taskId:a,slide:"p1",object:"body"});
  await p.waitForFunction(()=>agentTarget.textContent.includes("说明") && StudioTextEditor.active);
  await click("#agentStop");
  await untilState("已打断");
  assert.ok(await p.evaluate(()=>StudioTextEditor.active && document.activeElement.innerText.includes("手动保留的输入")));
  await p.evaluate(()=>StudioTextEditor.finish(true));
  await p.waitForFunction(()=>!sending && !StudioTextEditor.active);
  assert.match(JSON.stringify((await state()).deck.slides.p1.elements.title),/手动保留的输入/);
  await click("#agentDismiss");
  record("拖动过程画布不跳动、文字编辑中打断不失焦、不丢输入");
}

async function recovery(){
  await settings();
  await toggle("#prefFollowAgentEdits",true);
  await closeSettings();
  const r=await task("begin",{request:req(),slide:"p2",object:"body"});
  await untilState("正在编辑");await checkPage("p2");
  assert.equal(await p.getAttribute("#agentFollow","aria-pressed"),"true");
  if(!native){
    const offline=route=>route.abort("failed");
    await p.route("**/api/agent/status",offline);
    try{
      await untilState("连接中断");
      assert.ok(!(await p.isVisible("#agentGlow")));
      assert.ok(!(await p.isVisible("#agentFocus")));
      await api("/api/agent/cancel",{deck:id,room:await p.evaluate(()=>SessionDock.room),task:r.taskId});
    }finally{await p.unroute("**/api/agent/status",offline)}
    await untilState("已打断");
    assert.equal((await task("status",{taskId:r.taskId})).job.phase,"cancelled");
    record("进度连接中断时熄灭光效，重连后同步其他窗口打断结果");
  }else{
    await click("#agentStop");await untilState("已打断");
  }
  await click("#agentDismiss");
  await settings();await toggle("#prefFollowAgentEdits",false);await closeSettings();
  await click('.thumb[data-slide="p1"]');
  const current=await state();
  const job=(await task("begin",{request:req(),slide:"p1",object:"title"})).taskId;
  await untilState("正在编辑");
  const second=(await api("/api/create",{title:"独立文稿"})).id;
  await p.evaluate(second=>openDeck(second,true),second);
  await p.locator("#agentBar").waitFor({state:"hidden"});
  await wait(520);
  assert.equal(await p.isVisible("#agentGlow"),false);
  await p.evaluate(first=>openDeck(first,true),id);
  await untilState("正在编辑");
  assert.equal((await state()).revision,current.revision);
  await click("#agentStop");
  await untilState("已打断");
  assert.equal((await task("status",{taskId:job})).job.phase,"cancelled");
  await click("#agentDismiss");
  record("自动跟随偏好、切换文稿互不干扰、重新打开恢复进度");
}

async function queueFlow(credential){
  const enqueue=async (message,mode="enter")=>{
    await p.fill("#message",message);
    if(mode==="enter")await p.press("#message","Enter");
    else await click(mode==="interrupt"?"#interruptFeedback":"#sendFeedback");
    await p.waitForFunction(message=>!document.querySelector("#message").value &&
      SessionDock.history.some(m=>m.message===message),message);
  };
  const waiting=async n=>p.waitForFunction(n=>queueButton.hidden===(n===0)&&queueItems.children.length===n,n);
  const claim=async message=>{
    const item=await client.tool("session_receive",{credential,timeout:0});
    assert.equal(item.message,message);
    await client.tool("session_ack",{credential,feedback_id:item.feedbackId});
    return item;
  };
  const reply=(id,edits=[])=>client.tool("session_reply",{credential,feedback_id:id,reply:"处理完成",edits});
  await enqueue("把标题和正文排版统一");
  const a=await claim("把标题和正文排版统一");
  await task("progress",{taskId:a.feedbackId,credential,slide:"p1",object:"title"});
  await untilState("正在编辑");
  await p.waitForFunction(()=>sendLabel.innerText==="排队"&&!interruptFeedback.hidden);
  await viewport(926,623);
  await p.fill("#message","先修改这次写入，保持排队顺序");
  await p.waitForFunction(()=>!interruptFeedback.disabled);
  report.toast=await p.evaluate(()=>{
    toast("已保存，原聊天需手动领取。请查看右侧「对话」",7000);
    const box=interruptFeedback.getBoundingClientRect(),note=$("toast").getBoundingClientRect();
    const hit=document.elementFromPoint(box.left+box.width/2,box.top+box.height/2);
    return {target:hit.id,visible:interruptFeedback.contains(hit),text:hit.innerText.slice(0,36),overlaps:note.right>box.left&&note.bottom>box.top&&note.left<box.right&&note.top<box.bottom};
  });
  assert.ok(report.toast.visible&&!report.toast.overlaps,JSON.stringify(report.toast));
  await p.evaluate(()=>$("toast").hidden=true);
  await viewport(1290,845);
  await enqueue("统一两页的主题色");
  await enqueue("第二页加一句观察提示","click");
  await waiting(2);
  await p.reload();
  await p.waitForFunction(()=>typeof SessionDock!=="undefined" && SessionDock.ready);
  await waiting(2);await untilState("正在编辑");
  await p.fill("#message","先把第二页的说明移到上方");
  await p.waitForFunction(()=>!interruptFeedback.disabled && !sendFeedback.disabled);
  await snap("queue-composer");
  await click("#queueButton");
  assert.equal(await p.locator("#queueItems li").count(),2);
  assert.match(await p.textContent("#queueItems li:first-child"),/主题色/);
  assert.match(await p.textContent("#queueItems li:last-child"),/观察/);
  await snap("queue-open");
  await p.keyboard.press("Escape");
  assert.equal(await p.inputValue("#message"),"先把第二页的说明移到上方");
  report.queueLayout=[];
  for(const size of [[1440,900,1],[1072,734,1.5],[818,568,1.25],[620,460,1.5],[480,320,1],[360,270,1.5]]){
    await viewport(...size);
    if (await p.isVisible("#inspectorToggle") && !await p.isVisible("#chatTab")) await click("#inspectorToggle");
    if (!await p.isVisible("#chatPane")) await click("#chatTab");
    await p.locator("#connectAgent").waitFor({state:"hidden"});
    const controls=await p.evaluate(()=>["addFeedbackFiles","chatDelivery","interruptFeedback","sendFeedback","queueButton"].map(id=>{
      const n=document.getElementById(id);
      const b=n.getBoundingClientRect(),x=b.x+b.width/2,y=b.y+b.height/2;
      return {id:n.id,w:b.width,h:b.height,hit:n.contains(document.elementFromPoint(x,y)),
        inside:b.x>=-1&&b.right<=innerWidth+1&&b.top>=0&&b.bottom<=innerHeight+1};
    }));
    await click("#queueButton");
    await p.locator("#queueMenu").waitFor();
    const pop=await p.evaluate(()=>{
      const b=queueMenu.getBoundingClientRect(),item=queueItems.querySelector("button"),r=item.getBoundingClientRect();
      return {within:b.x>=0&&b.right<=innerWidth+1&&b.top>=-1&&b.bottom<=innerHeight+1,
              overflow:queueMenu.scrollWidth-queueMenu.clientWidth,
              itemClickable:item.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))};
    });
    report.queueLayout.push({size,controls,pop});
    if(size[0]===360)await snap("queue-compact");
    await p.keyboard.press("Escape");
  }
  await viewport(1290,845);
  const bad=report.queueLayout.filter(r=>!r.pop.within||!r.pop.itemClickable||r.pop.overflow>1||
      r.controls.some(c=>c.w<17||!c.hit||!c.inside));
  assert.deepEqual(bad,[]);
  record("排队回车与按钮、刷新恢复、6 组尺寸下发送和队列控件可点");
  await settings();
  await toggle("#prefAllowAgentInterrupt",false);
  await closeSettings();
  await p.waitForFunction(()=>interruptFeedback.hidden && sendLabel.innerText==="排队");
  await click("#queueButton");
  assert.equal(await p.locator("#queueItems [data-action=promote]").count(),0);
  assert.equal(await p.locator("#queueItems [data-action=remove]").count(),2);
  await p.keyboard.press("Escape");
  await settings();await toggle("#prefAllowAgentInterrupt",true);await closeSettings();
  await p.fill("#message","字".repeat(8001));await click("#interruptFeedback");
  await p.waitForFunction(()=>!feedbackSending);
  assert.equal((await p.inputValue("#message")).length,8001);
  assert.equal((await client.tool("session_receive",{credential,timeout:0})).feedbackId,a.feedbackId);
  await enqueue("优先处理新要求","interrupt");
  const d=await claim("优先处理新要求");
  await waiting(2);
  assert.match(await client.tool("session_reply",{credential,feedback_id:a.feedbackId,reply:"迟到修改",
        edits:[prop("p1","text","意外写入")]},true),/打断/);
  await click("#queueButton");
  await click("#queueItems li:last-child [data-action=promote]");
  await waiting(1);
  const c=await claim("第二页加一句观察提示");
  assert.match(await client.tool("session_reply",{credential,feedback_id:d.feedbackId,reply:"迟到"},true),/打断/);
  if(await p.isVisible("#queueMenu"))await p.keyboard.press("Escape");
  await enqueue("这条不再需要");
  await waiting(2);
  await click("#queueButton");
  await click("#queueItems li:last-child [data-action=remove]");
  await waiting(1);
  await p.keyboard.press("Escape");
  const rc=await reply(c.feedbackId,[{path:["slides","p1","title"],value:"排队更新"}]);
  const b=await claim("统一两页的主题色");
  assert.match(rc.next,/studio_session_receive/);
  assert.equal(b.revision,rc.revision);
  assert.equal(b.pageTitle,"排队更新");
  await reply(b.feedbackId);await waiting(0);
  assert.equal((await client.tool("session_receive",{credential,timeout:0})).status,"timeout");
  await p.waitForFunction(()=>sendLabel.innerText==="保存并复制"&&interruptFeedback.hidden);
  record("开关保护、错误保留原输入、打断并发送、已有队列优先、移除、迟到屏蔽和最新版本续接");
  if(!native){
    for (const reload of [false,true]) {
    const prior=reload?"模拟送达后重载":"模拟送达后掉线";
    const unique=reload?"重载后仅接收一次":"仅接收一次";
    await enqueue(prior);
    await claim(prior);
    await p.locator("#interruptFeedback").waitFor();
    const endpoint="**/api/agent/message";
    let delivered=false;
    const loseResponse=async route=>{
      const response=await route.fetch();
      delivered=response.ok();
      await route.abort("failed");
    };
    await p.route(endpoint,loseResponse);
    try{
      await p.fill("#message",unique);
      await click("#interruptFeedback");
      await p.waitForFunction(word=>!feedbackSending&&SessionDock.history.some(m=>m.message===word),unique);
      assert.ok(delivered);
      assert.equal(await p.inputValue("#message"),unique);
    }finally{await p.unroute(endpoint,loseResponse)}
    if(reload){
      await p.reload();
      await p.waitForFunction(word=>typeof SessionDock!=="undefined" && SessionDock.ready && document.getElementById("message").value===word,unique);
      await p.waitForFunction(()=>sendLabel.textContent==="排队");
    }
    await p.press("#message","Enter");
    await p.waitForFunction(()=>!feedbackSending && !document.getElementById("message").value);
    assert.equal(await p.evaluate(word=>SessionDock.history.filter(m=>m.message===word).length,unique),1);
    const replay=await claim(unique);
    await reply(replay.feedbackId);
    await waiting(0);
    }
    record("优先发送回执丢失，直接重试或重载后重试均只处理一次");
  }
}


async function manualHandoff() {
  const room=await p.evaluate(()=>SessionDock.room);
  const ticket=await api("/api/session/issue",{deck:id,room,target:"Claude Code"});
  const {link,credential}=await client.tool("session_pair",{code:ticket.code,host:"Claude Code",label:"仅手动取件"});
  await p.waitForFunction(()=>SessionDock.bound);
  const send=async (word,selector="#sendFeedback")=>{
    await p.fill("#message",word);
    await click(selector);
    await p.waitForFunction(word=>SessionDock.history.some(m=>m.message===word)&&!feedbackSending,word);
  };
  const receive=()=>client.tool("session_receive",{credential,timeout:0});
  await send("排版旧任务");
  const old=await receive();
  await send("队列原有任务");
  await send("新的优先消息","#interruptFeedback");
  await untilState("等待手动确认");
  assert.equal((await receive()).status,"interrupted");
  assert.match(await client.tool("session_ack",{credential,feedback_id:old.feedbackId},true),/已打断/);
  await send("停止期间继续排队");
  await p.reload();
  await p.waitForFunction(()=>typeof SessionDock!=="undefined" && SessionDock.ready && S);
  await untilState("等待手动确认");
  await p.waitForFunction(()=>queueItems.children.length===3);
  assert.equal(await p.isVisible("#interruptFeedback"),false);
  assert.equal(await p.isVisible("#agentRetryStop"),false);
  assert.equal(await p.isVisible("#agentStop"),false);
  await click("#queueButton");
  assert.match(await p.textContent("#queueItems li:first-child"),/优先发送.*新的优先消息/);
  assert.equal(await p.locator('#queueItems [data-action=promote]').count(),0);
  await snap("handoff");
  await p.keyboard.press("Escape");
  for(const size of [[818,568,1.25],[480,320,1],[360,270,1.5]]) {
    await viewport(...size);
    const visible=await p.evaluate(()=>{
      const r=agentConfirmStop.getBoundingClientRect(),label=agentState.getBoundingClientRect();
      return r.right<=innerWidth && r.width>=40 && r.left>=label.right &&
        agentConfirmStop.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    });
    assert.ok(visible,JSON.stringify(size));
  }
  await snap("handoff-small");
  await viewport(1290,845);
  if(!native){
    p.once("dialog",d=>d.dismiss());
    await click("#agentConfirmStop");
    assert.equal((await receive()).status,"interrupted");
    p.once("dialog",d=>d.accept());
  }else{
    await p.evaluate(()=>{window.confirm=msg=>msg.includes("中停止或确认原任务结束");});
  }
  await click("#agentConfirmStop");
  if(native)await p.evaluate(()=>{delete window.confirm;});
  await p.waitForFunction(()=>agentConfirmStop.hidden && queueItems.children.length===2);
  for(const expected of ["新的优先消息","队列原有任务","停止期间继续排队"]){
    const item=await receive();
    assert.equal(item.message,expected);
    await client.tool("session_ack",{credential,feedback_id:item.feedbackId});
    await client.tool("session_reply",{credential,feedback_id:item.feedbackId,reply:"完成"});
  }
  assert.equal((await receive()).status,"timeout");
  await api("/api/session/disconnect",{deck:id,room,link});
  await p.waitForFunction(()=>!SessionDock.bound);
  record("手动停止提示、刷新保留、三种窄窗、旧回执拒绝、确认后按优先级接续");
}
