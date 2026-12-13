"use strict";
const { chromium } = require(process.env.STUDIO_PLAYWRIGHT || "playwright-core");
const {spawn}=require("node:child_process"),{createInterface}=require("node:readline");
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const [home,outDir]=process.argv.slice(2),script=path.resolve(__dirname,"../studio.py");
const uri=new URL(JSON.parse(fs.readFileSync(path.join(home,"session.json"))).url);
const auth={Authorization:"Bearer "+new URLSearchParams(uri.hash.slice(1)).get("access"),"Content-Type":"application/json"};
async function api(path,body){const res=await fetch(uri.origin+path,{headers:auth,method:body?"POST":"GET",body:body?JSON.stringify(body):undefined});assert.ok(res.ok,await res.clone().text());return res.json()}
function transport(){
 const py=process.env.CLASSPAGE_TEST_PYTHON || "python";
 const proc=spawn(py,["-B","-X","utf8",process.env.CLASSPAGE_TEST_SCRIPT || script,"--home",home,"mcp"],{windowsHide:true,stdio:["pipe","pipe","inherit"]});
 let seq=0;const pending=new Map();
 createInterface({input:proc.stdout}).on("line",line=>{const r=JSON.parse(line);const sent=pending.get(r.id);if(!sent)return;pending.delete(r.id);sent(r)});
 const call=(method,params={})=>new Promise(resolve=>{const id=++seq;pending.set(id,resolve);proc.stdin.write(JSON.stringify({jsonrpc:"2.0",id,method,params})+"\n")});
 async function tool(name,args,shouldFail=false){const res=await call("tools/call",{name:"studio_"+name,arguments:args});assert.ok(!res.error);assert.equal(!!res.result.isError,shouldFail);return shouldFail?null:JSON.parse(res.result.content[0].text)}
 return {call,tool,seq:()=>seq,cancel:id=>proc.stdin.write(JSON.stringify({jsonrpc:"2.0",method:"notifications/cancelled",params:{requestId:id}})+"\n"),close:()=>proc.stdin.end()};
}
(async()=>{
 const id=(await api("/api/create",{title:"区域与吸附"})).id;
 const doc=await api("/api/state/"+id);
 const {width:w,height:h}=doc.deck,slide=doc.deck.order[0];
 const shape={type:"rect",name:"测试块",text:"",x:60,y:70,w:190,h:105,rotation:0,size:20,color:"#123456",fill:"#4579ca",align:"left",bold:false,font:"system-ui"};
 const block={...shape,type:"component",name:"交互预览",x:350,y:120,w:360,h:280,fill:"transparent",playbackMode:"interactive",actions:[],html:'<label><input type="checkbox" id="tick">Switch</label><button style="width:100%;height:80%" onclick="document.title=42">Try</button>'};
 await api("/api/edit/"+id,{op:"edit",request:crypto.randomUUID(),base:0,edits:[
  {path:["slides",slide,"elements","a"],value:shape},{path:["slides",slide,"elements","c"],value:block},
  {path:["slides",slide,"order"],value:["a","c"]}]});
 const b=await chromium.launch({channel:process.env.STUDIO_CHANNEL||"msedge"});
 const a=transport(), p=await b.newPage({viewport:{width:1430,height:900}}), faults=[];
 let count=0;
 p.on("pageerror",e=>faults.push(e.message));p.setDefaultTimeout(7000);
 const ready=()=>p.waitForFunction(()=>typeof S!=="undefined"&&S&&SessionDock.ready&&document.querySelector('#canvas .editor-component iframe'));
 const info=()=>p.evaluate(()=>({selected:[...selected],region,areaMode,scope:authoringScope,revision:S.revision,btn:selectionButton,where:document.getElementById("feedbackContext").textContent}));
 const control=p.frameLocator('#canvas iframe.component-frame').locator('#tick');
 const canvas=p.locator("#canvas");
 async function drag(x1,y1,x2,y2,button,alt=true,early=false,escape=false){
  const c=await canvas.boundingBox(),xy=(x,y)=>[c.x+x*c.width/w,c.y+y*c.height/h];
  await p.mouse.move(...xy(x1,y1));if(alt)await p.keyboard.down("Alt");
  await p.mouse.down({button});
  await p.mouse.move(...xy((x1+x2)/2,(y1+y2)/2),{steps:5});
  if(early)await p.keyboard.up("Alt");
  if(escape)await p.keyboard.press("Escape");
  await p.mouse.move(...xy(x2,y2),{steps:5});
  await p.mouse.up({button});
  if(alt&&!early)await p.keyboard.up("Alt");
  await p.waitForTimeout(140);
 }
 async function verify(expected,button,manual=false){
  const r=await info();
  assert.equal(r.areaMode,manual);
  assert.equal(r.scope,"page");assert.deepEqual(r.selected,[]);
  assert.equal(r.btn,button);assert.match(r.where,/圈选区域/);
  assert(r.region,JSON.stringify(r));
  assert(r.region.every((v,i)=>Math.abs(v-expected[i])<4),JSON.stringify(r));
  assert.equal(await p.locator('#canvas .marquee').count(),1);
  assert.equal(await p.locator('#areaTool').getAttribute('aria-pressed'),String(manual));
  count++;
  return r.region;
 }
 try{
  uri.searchParams.set("deck",id);await p.goto(uri.href);await ready();
  const before=await info();
  assert.equal((await api("/api/workspace-options")).autoSnap,true);
  await p.locator("#settings").click();
  assert(await p.locator("#prefAutoSnap").isChecked());
  await p.locator("#prefAutoSnap").uncheck();
  await p.waitForFunction(()=>!workspaceOptions.autoSnap&&!document.querySelector("#prefAutoSnap").disabled);
  await p.screenshot({path:path.join(outDir,"settings.png")});
  await p.keyboard.press("Escape");await p.reload();await ready();
  assert.equal(await p.evaluate(()=>workspaceOptions.autoSnap),false);
  await p.locator("#settings").click();
  assert.equal(await p.locator("#prefAutoSnap").isChecked(),false);
  await p.keyboard.press("Escape");
  await p.locator("#canvas [data-object=a]").click();
  assert.deepEqual((await info()).selected,["a"]);
  await drag(100,90,225,145,"left",true,true);
  await verify([100,90,125,55],"left");
  await p.screenshot({path:path.join(outDir,"area.png")});
  await p.keyboard.press("Escape");
  assert.equal((await info()).region,null);
  await drag(28,36,205,151,"left",false);
  assert.deepEqual((await info()).selected,["a"]);
  assert.equal((await info()).region,null);
  await drag(91,101,220,145,"left",true,false,true);
  assert.equal((await info()).region,null);
  await p.locator("#areaTool").click();
  await drag(225,145,100,90,"left");
  await verify([100,90,125,55],"left",true);
  await p.locator("#areaTool").click();
  for(const button of ["left","right"]){
   await p.locator(button==="left"?"#selectTool":"#regionTool").click();
   await control.click();await p.waitForFunction(()=>selected.includes('c'));
   await drag(520,234,421,161,button,true,true);
   await verify([421,161,99,73],button);
   await p.keyboard.press("Escape");
   await control.click();await p.waitForFunction(()=>selected.includes('c'));
   await drag(460,197,233,90,button);
   await verify([233,90,227,107],button);
   await p.keyboard.press("Escape");
  }
  assert.equal(before.revision,(await info()).revision);
  const first=await api("/api/state/"+id);
  assert.deepEqual(first.deck.slides[slide].elements.a.x,shape.x);
  await a.call("initialize",{protocolVersion:"2025-06-18",capabilities:{},clientInfo:{name:"local-qa",version:"1"}});
  const room=await p.evaluate(()=>SessionDock.room);
  const issued=await api("/api/session/issue",{deck:id,room});
  const {credential}=await a.tool("session_pair",{code:issued.code,host:"其他 MCP 客户端",label:"本地验证"});
  await p.evaluate(()=>SessionDock.refresh());
  await p.waitForFunction(()=>SessionDock.bound);
  await drag(80,81,188,148,"right");
  const area=await verify([80,81,108,67],"right");
  await p.locator("#message").fill("只核对选区");
  await p.locator("#sendFeedback").click();
  const msg=await a.tool("session_receive",{credential,timeout:5});
  assert.deepEqual(msg.context.region,area);
  assert.deepEqual(msg.context.selection,[]);
  assert.deepEqual(msg.objects,[]);
  assert.equal(msg.context.scope||"page","page");
  await a.tool("session_reply",{credential,feedback_id:msg.feedbackId,reply:"已确认。"});
  assert.deepEqual(faults,[]);
  fs.writeFileSync(path.join(outDir,'checks.json'),JSON.stringify({count,passed:true,area,emptySelection:true,snapPersisted:true}));
  console.log("PASS Alt region, left/right, release order, live controls, regular box, persisted snapping, real MCP scope");
 }catch(e){
  console.error("State",JSON.stringify(await info().catch(()=>({}))));
  await p.screenshot({path:path.join(outDir,"error.png")}).catch(()=>{});throw e;
 }finally{a.close();await b.close()}
})().catch(e=>{console.error(e.stack);process.exitCode=1})
