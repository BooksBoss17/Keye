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
 const browser=await chromium.launch({channel:process.env.STUDIO_CHANNEL||"msedge"});
 const agent=transport();
 try {
  await agent.call("initialize",{protocolVersion:"2024-11-05",capabilities:{},clientInfo:{name:"test",version:"1"}});
  const {id}=await api("/api/create",{title:"初次连接体验"});
  url.searchParams.set("deck",id);url.searchParams.set("connect","agent");
  const p=await browser.newPage({viewport:{width:1240,height:820}});
  p.setDefaultTimeout(6500);
  p.on("pageerror",e=>report.errors.push(e.message));
  p.on("request",r=>{if(r.url().endsWith("/api/session/issue"))report.issued.push(r.postDataJSON().target)});
  await p.addInitScript(()=>{
    window.writes=0;
    Object.defineProperty(navigator,"clipboard",{value:{writeText:async t=>{
      if(window.denyCopy)throw Error("clipboard blocked");
      window.writes++;window.testClip=t;
    }}});
  });
  const sheet=p.locator("#sessionSheet"),chip=p.locator("#chatDelivery"),draft=p.locator("#message");
  const control=name=>sheet.getByRole("button",{name,exact:true});
  const choose=key=>sheet.getByRole("combobox",{name:"Agent 软件"}).selectOption(key);
  const close=async()=>{await p.click("#dismiss");await sheet.waitFor({state:"hidden"})};
  const open=async()=>{await p.click(await p.isVisible("#connectAgent")?"#connectAgent":"#chatDelivery");await sheet.waitFor()};
  const go=async()=>{
    await control("复制连接提示词").dblclick();
    await control("取消配对").waitFor();
  };
  const shot=name=>p.screenshot({path:path.join(out,name+".png"),mask:[p.locator("#sessionSheet textarea:visible")]});
  const clip=()=>p.evaluate(()=>window.testClip);
  const code=async()=>(await clip()).match(/CP-[A-F0-9-]{14}/)[0];
  // A visible editor can precede the per-window session. The first click must survive.
  if(!process.env.KEYE_TEST_SHORT_PAIR){
    const delayed=new URL(url);delayed.searchParams.delete("connect");
    let release,entered;
    const wait=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve);
    await p.route("**/api/session/room",async r=>{entered();await wait;await r.continue()},{times:1});
    await p.goto(delayed.href);await started;
    await p.click("#connectAgent");
    report.clickedDuringLoad=await p.evaluate(()=>!SessionDock.ready);
    release();
    await p.waitForFunction(()=>SessionDock.ready);
    await sheet.waitFor();
    assert(report.clickedDuringLoad);
    assert.equal(report.issued.length,0);
    report.checks.push("click while room is loading opens the dialog once ready");
  }else{
    await p.goto(url.href);await sheet.waitFor();
  }
  await choose("codex");await shot("choose");
  assert.equal(await sheet.locator("[aria-current=step]").innerText(),"选择软件");
  await go();await shot("wait");
  assert.equal(await sheet.locator("[aria-current=step]").innerText(),"发送提示词");
  assert.doesNotMatch(await sheet.innerText(),/已绑定/);
  await close();
  assert(await draft.isHidden() && await draft.isDisabled());
  assert(await p.locator("#connectAgent").isVisible());
  await shot("pending-draft");
  report.baseline={pendingVisible:await chip.isVisible(),sendDisabled:await p.locator("#sendFeedback").isDisabled(),
    emptyText:await p.locator(".chat-empty").innerText(),issued:report.issued.length};
  if(process.env.KEYE_TEST_SHORT_PAIR){
    const old=await code();
    await p.waitForFunction(()=>!SessionDock.pending,null,{timeout:9500});
    await shot("expired");
    report.expired={sendDisabled:await p.locator("#sendFeedback").isDisabled(),status:await chip.innerText(),visible:await chip.isVisible()};
    assert(report.expired.sendDisabled,"expired pairing must not switch a draft silently to local tasks");
    assert(report.expired.visible);assert.match(report.expired.status,/失效|过期/);
    await chip.click();await sheet.getByText(/提示词已失效/).waitFor();await go();
    assert(old!==await code());await close();
    assert.equal(await draft.inputValue(),"");assert(await p.locator("#sendFeedback").isDisabled());
    await agent.tool("pair",{code:old,host:"Codex",label:"旧连接"},true);
    await p.waitForFunction(()=>document.getElementById("chatDelivery").textContent.includes("失效"),null,{timeout:9500});
    await chip.click();assert.equal(await control("改为本机待办").count(),0);await close();
    assert(await draft.isHidden() && await draft.isDisabled());assert.equal(await draft.inputValue(),"");
    report.checks.push("real expiry, stale code rejected, no accidental rerouting, composer remains locked");
    assert.deepEqual(report.errors,[]);report.pass=true;console.log(report.checks);return;
  }
  assert(report.baseline.sendDisabled);assert.equal(report.baseline.issued,1);
  assert(report.baseline.pendingVisible,"no way to see why sending is disabled");
  assert.match(await chip.innerText(),/Codex.*等待/);
  await chip.click();await control("重新复制提示词").waitFor();
  const first=await clip();
  await control("重新复制提示词").click();await sheet.getByText(/配对码未变/).waitFor();
  assert(await clip()===first);assert.equal(report.issued.length,1);
  await control("取消配对").click();await control("复制连接提示词").waitFor();
  await close();
  assert.equal(await draft.inputValue(),"");
  assert.match(await p.locator(".chat-empty").innerText(),/连接模型/);
  await shot("without-agent");await open();
  report.checks.push("double click, leave and resume, unchanged prompt, no edit while disconnected");
  await choose("claude");await p.evaluate(()=>window.denyCopy=true);
  await go();
  const prompt=sheet.getByLabel("连接指令",{exact:true});
  await prompt.waitFor();
  assert(await prompt.evaluate(e=>e.selectionStart===0&&e.selectionEnd===e.value.length&&document.activeElement===e),"blocked clipboard must select full text");
  assert.doesNotMatch(await sheet.innerText(),/已复制|已绑定/);
  await shot("manual");await p.evaluate(()=>window.denyCopy=false);
  await control("重新复制提示词").click();
  await sheet.getByText(/配对码未变/).waitFor();
  assert.doesNotMatch(await sheet.innerText(),/复制失败/);
  await close();await open();await control("取消配对").click();
  report.checks.push("blocked clipboard, manual selection and retry");
  for(const [key,host]of [["codex","Codex"],["claude","Claude Code"],["workbuddy","WorkBuddy"],["dsh","DSH"]]){
    await choose(key);await go();
    const token=await code(),label="课堂测试 "+key;
    if(key==="codex")await agent.tool("pair",{code:token,host:"Claude Code",label},true);
    const {credential,link,waitSeconds,next}=await agent.tool("pair",{code:token,host,label});
    assert.equal(waitSeconds,45);
    assert.match(next,/studio_session_receive/);
    if(key==="dsh")assert.match(next,/keye_enable_delivery/);
    await control("断开绑定").waitFor();
    assert.equal(await sheet.locator("[aria-current=step]").innerText(),"核对聊天");
    const name=await sheet.locator(".paired-chat").innerText();
    assert(name.includes(label)&&name.includes("#"+link.slice(0,6).toUpperCase()));
    assert(!await sheet.locator("textarea[aria-label=连接指令]").count());
    await shot("bound-"+key);
    await control("去写留言").click();
    await p.waitForFunction(()=>document.activeElement===document.getElementById("message"));
    assert(await draft.isVisible() && await draft.isEnabled());
    assert(await p.locator("#connectAgent").isHidden());
    if(key==="codex"){
      assert.equal(await draft.inputValue(),"");
      p.once("dialog",d=>d.accept());
      await p.locator("#feedbackFiles").setInputFiles({name:"test.txt",mimeType:"text/plain",buffer:Buffer.from("sample")});
      await p.waitForFunction(()=>document.querySelector("#message").value.includes("test"));
      assert.equal(await p.locator("#apiFiles .api-file").count(),0);
    }
    assert((await chip.getAttribute("title")).includes(label));
    if(key==="codex")assert((await p.locator(".chat-empty").innerText()).includes(label));
    const question="你好 · "+key,reply="已收到 · "+key;
    const original=await draft.inputValue()||"示例.pdf";
    await draft.fill(original);
    const writes=await p.evaluate(()=>window.writes);
    assert(await draft.evaluate(el=>{
      const data=new DataTransfer();
      data.setData("text/plain",window.testClip.replace(/\r?\n/g,"\r\n"));
      return !el.dispatchEvent(new ClipboardEvent("paste",{clipboardData:data,cancelable:true,bubbles:true}));
    }),"the pairing prompt cannot replace an existing draft");
    assert.equal(await draft.inputValue(),original);
    await draft.fill(original+(await clip())+question);
    await p.locator("#sendFeedback").click();
    const remove=p.getByRole("button",{name:"移除提示词",exact:true});
    await remove.waitFor();
    assert.equal(await p.evaluate(()=>SessionDock.history.some(m=>m.link===undefined||m.state==="queued")),false);
    await p.getByRole("button",{name:"返回检查",exact:true}).click();
    assert(await draft.evaluate(el=>el.selectionEnd>el.selectionStart && el.value.slice(el.selectionStart,el.selectionEnd).includes("studio_session_pair")));
    await p.locator("#sendFeedback").click();await remove.click();
    assert.equal(await draft.inputValue(),original+"\n"+question);
    const waiting=agent.tool("receive",{credential,timeout:12});
    await p.waitForFunction(()=>chatDelivery.textContent.includes("在线接收"));
    await p.locator("#sendFeedback").click();
    const first=await waiting;
    assert.equal(first.message,original+"\n"+question);
    assert.equal(first.redelivery,false);
    await agent.tool("ack",{credential,feedback_id:first.feedbackId});
    const follow=await agent.tool("reply",{credential,feedback_id:first.feedbackId,reply:"附件已收到 · "+key});
    assert.match(follow.next,/studio_session_receive/);
    await p.getByText("附件已收到 · "+key,{exact:true}).waitFor();
    assert.equal(await p.evaluate(()=>window.writes),writes,"no second prompt copied for first receipt");
    await draft.fill(question);await p.locator("#sendFeedback").click();
    await p.waitForFunction(()=>!document.getElementById("message").value);
    const item=await agent.tool("receive",{credential,timeout:0});
    assert.equal(item.message,question);
    await agent.tool("ack",{credential,feedback_id:item.feedbackId});
    await agent.tool("reply",{credential,feedback_id:item.feedbackId,reply});
    await p.getByText(reply,{exact:true}).waitFor();
    await shot("reply-"+key);report.turns.push(host);
    await open();p.once("dialog",d=>d.accept());await control("断开绑定").click();
    await control("复制连接提示词").waitFor();await agent.tool("receive",{credential,timeout:0},true);
  }
  report.checks.push("four host identities: match, compose, receive, acknowledge, reply, disconnect");
  report.checks.push("four first receives: one pairing, protected paste, preserved file and requirements, no second clipboard write");
  for(const [width,height] of [[360,270],[440,395],[820,615]]){
    await p.setViewportSize({width,height});
    await choose("claude");
    const fits=async()=>assert(await p.locator("#dialogbody").evaluate(e=>e.scrollWidth<=e.clientWidth+1));
    await fits();await go();await fits();
    await shot("narrow-"+width);
    const box=await sheet.locator(".receipt-card").boundingBox(),viewport=await p.locator("#dialogbody").boundingBox();
    assert(box.y>=viewport.y-1&&box.y+box.height<=viewport.y+viewport.height+1,"readable next step");await control("取消配对").click();await control("复制连接提示词").waitFor();
  }
  assert.deepEqual(report.errors,[]);report.checks.push("three narrow layouts");report.pass=true;
  console.log(report.checks,report.turns);
 }finally{save();await agent.close();await browser.close()}
})().catch(e=>{console.error(e.stack?.slice(0,490));process.exitCode=1});
