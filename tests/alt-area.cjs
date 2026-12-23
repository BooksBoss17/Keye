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
 const info=()=>p.evaluate(()=>({selected:[...selected],region,areaMode,scope:authoringScope,revision:S.revision,btn:markKind,where:document.getElementById("feedbackContext").textContent}));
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
 async function verify(expected,button="rect"){
  const r=await info();
  assert.equal(r.areaMode,false);
  assert.equal(r.scope,"page");assert.deepEqual(r.selected,[]);
  assert.equal(r.btn,button);assert.match(r.where,/矩形标记|任意标记/);
  assert(r.region,JSON.stringify(r));
  assert(r.region.every((v,i)=>Math.abs(v-expected[i])<4),JSON.stringify(r));
  assert.equal(await p.locator('#canvas .marquee').count(),1);
  assert(await p.locator('#cancelMarkButton').isVisible());
  assert.equal(await p.locator('#cancelMarkButton').textContent(),'取消 Ctrl+D');
  assert(!await p.locator('#markShortcut').isVisible());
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
  assert.equal(await p.locator('#selectTool,#regionTool,#areaTool').count(),0);
  for(const id of ['rectMark','freeMark'])
    assert.equal(await p.locator('#'+id).getAttribute('title'),'将所划范围的内容发给模型');
  assert.equal(await p.locator('#markHint').innerText(),'Alt + 拖动');
  await p.locator("#canvas [data-object=a]").click();
  assert.deepEqual((await info()).selected,["a"]);
  await drag(100,90,225,145,"left",true,true);
  await verify([100,90,125,55]);
  await p.screenshot({path:path.join(outDir,"area.png")});
  await p.getByRole("button",{name:"取消标记",exact:true}).click();
  assert.equal((await info()).region,null);
  await drag(100,90,225,145,"left");
  await drag(38,45,161,136,"left",true);
  await verify([38,45,123,91]);
  await drag(77,86,77,86,"left",true);
  assert.equal((await info()).region,null);
  await drag(28,36,205,151,"left",false);
  assert.deepEqual((await info()).selected,[]);
  assert.equal((await info()).region,null);
  await drag(91,101,220,145,"left",true,false,true);
  assert.equal((await info()).region,null);
  await p.locator("#rectMark").click();
  await drag(225,145,100,90,"left",false);
  await verify([100,90,125,55]);
  await p.keyboard.press("Control+d");
  assert.equal((await info()).region,null);
  for (const ends of [[520,234,421,161],[460,197,233,90]]) {
    await control.click();await p.waitForFunction(()=>selected.includes('c'));
    await drag(...ends,"left",true,true);
    await verify([ends[2],ends[3],ends[0]-ends[2],ends[1]-ends[3]]);
    await p.keyboard.press("Escape");
  }
  async function lasso(){
    await p.locator('#freeMark').click();
    const c=await canvas.boundingBox();
    const xy=(x,y)=>[c.x+x*c.width/w,c.y+y*c.height/h];
    await p.mouse.move(...xy(40,25));await p.mouse.down();
    for (const point of [[660,25],[660,91],[292,91],[292,360],[40,360],[40,25]])
      await p.mouse.move(...xy(...point),{steps:10});
    await p.mouse.up();await verify([40,25,620,335],"freehand");
    assert.equal(await p.locator('#canvas .free-mark polygon').count(),1);
  }
  await lasso();
  await p.screenshot({path:path.join(outDir,'lasso.png')});
  await drag(80,81,188,148,'left');
  await verify([80,81,108,67]);
  await p.keyboard.press('Control+d');
  assert.equal((await info()).region,null);
  assert.equal(before.revision,(await info()).revision);
  const first=await api("/api/state/"+id);
  assert.deepEqual(first.deck.slides[slide].elements.a.x,shape.x);
  await a.call("initialize",{protocolVersion:"2025-06-18",capabilities:{},clientInfo:{name:"local-qa",version:"1"}});
  const room=await p.evaluate(()=>SessionDock.room);
  const issued=await api("/api/session/issue",{deck:id,room});
  const {credential}=await a.tool("session_pair",{code:issued.code,host:"其他 MCP 客户端",label:"本地验证"});
  await p.evaluate(()=>SessionDock.refresh());
  await p.waitForFunction(()=>SessionDock.bound);
  const message=p.locator('#message'),send=p.locator('#sendFeedback');
  const idle=()=>p.waitForFunction(()=>!feedbackSending);
  const submit=async text=>{await message.fill(text);await send.click();await idle()};
  const receive=async()=>{
    const r=await a.tool("session_receive",{credential,timeout:5});
    assert.equal(r.status,"message");
    await a.tool("session_ack",{credential,feedback_id:r.feedbackId});
    return r;
  };
  const reply=async r=>a.tool("session_reply",{credential,feedback_id:r.feedbackId,reply:"已确认。"});
  const cleared=async()=>{
    assert.equal((await info()).region,null);
    assert.equal(await p.locator("#canvas .marquee").count(),0);
    assert.equal(await p.locator("#markHint").innerText(),'Alt + 拖动');
    assert.equal(await message.inputValue(),"");
  };
  await p.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async()=>{}}}));
  await drag(80,81,188,148,"left");
  const area=await verify([80,81,108,67]);
  await p.route("**/api/agent/message",r=>r.fulfill({status:409,json:{error:"模拟提交失败"}}),{times:1});
  await submit("只核对选区");
  assert.deepEqual((await info()).region,area);
  assert.equal(await message.inputValue(),"只核对选区");
  await send.click();await idle();await cleared();
  const msg=await receive();
  assert.deepEqual(msg.context.region,area);
  assert.equal(msg.context.mark.type,"rect");
  assert.deepEqual(msg.context.selection,["a"]);assert.deepEqual(msg.objects.map(o=>o.id),["a"]);
  assert.equal(msg.context.scope||"page","page");
  await lasso();await submit("仅检查 L 形范围");await cleared();
  await submit("这一条不继承上一次标记");await cleared();
  await reply(msg);
  const next=await receive();assert.equal(next.message,"仅检查 L 形范围");
  assert.equal(next.context.mark.type,"freehand");assert(next.context.mark.points.length>=5);
  assert.deepEqual(next.context.selection,["a"]);
  assert.deepEqual(next.objects.map(o=>o.id),["a"]);await reply(next);
  const third=await receive();assert.equal(third.message,"这一条不继承上一次标记");
  assert.equal(third.context.region,null);assert.equal(third.context.mark,undefined);
  assert.deepEqual(third.context.selection,[]);await reply(third);
  await drag(85,85,141,130,"left");
  let resume;
  const release=new Promise(r=>{resume=r});
  await p.route("**/api/agent/message",async r=>{
    const response=await r.fetch();await release;await r.fulfill({response});
  },{times:1});
  await message.fill("回执期间重新标记");await send.click();
  await p.waitForFunction(()=>feedbackSending);
  try {await drag(330,100,550,320,"left");} finally {resume()}
  await idle();await verify([330,100,220,220]);
  const fourth=await receive();assert.deepEqual(fourth.context.selection,["a"]);await reply(fourth);
  await message.fill("保留草稿");await message.press('Control+d');
  assert.equal((await info()).region,null);
  assert.equal(await message.inputValue(),"保留草稿");
  assert.deepEqual(faults,[]);
  fs.writeFileSync(path.join(outDir,'checks.json'),JSON.stringify({count,passed:true,area,queue:true,race:true,snapPersisted:true}));
  console.log("PASS Alt redraw/cancel, Ctrl+D, iframe crossing, lasso, frozen MCP queue, failure and response race");
 }catch(e){
  console.error("State",JSON.stringify(await info().catch(()=>({}))),faults);
  await p.screenshot({path:path.join(outDir,"error.png")}).catch(()=>{});throw e;
 }finally{a.close();await b.close()}
})().catch(e=>{console.error(e.stack);process.exitCode=1})
