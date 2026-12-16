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
 fs.mkdirSync(outDir,{recursive:true});
 const id=(await api("/api/create",{title:"会话绑定 · 课堂验收"})).id;
 const initial=await api("/api/state/"+id);const slide=initial.deck.order[0],page=initial.deck.slides[slide];
 const obj={type:"text",name:"引力箭头标注",text:"指向太阳",x:90,y:70,w:250,h:75,rotation:0,size:24,color:"#213f34",fill:"transparent",align:"left",bold:false,font:"system-ui"};
 await api("/api/edit/"+id,{op:"edit",base:0,request:crypto.randomUUID(),edits:[{path:["slides",slide,"elements","arrow"],value:obj},{path:["slides",slide,"order"],value:["arrow"]},{path:["slides","p2"],value:{...page,title:"下一页"}},{path:["order"],value:[slide,"p2"]}]});
 const a=transport(),b=transport();const browser=await chromium.launch({channel:"msedge"});const errors=[];
 try {
  for(const client of [a,b]){await client.call("initialize",{protocolVersion:"2024-11-05",capabilities:{},clientInfo:{name:"harness-qa",version:"1"}});const l=await client.call("tools/list");assert.ok(l.result.tools.some(t=>t.name==="studio_session_pair"))}
  const ctx=await browser.newContext({viewport:{width:1400,height:920},permissions:["clipboard-read","clipboard-write"]});
  const ui=await ctx.newPage(),other=await ctx.newPage();for(const p of [ui,other])p.on("pageerror",e=>errors.push(e.message));
  const url=new URL(uri);url.searchParams.set("deck",id);
  for(const p of [ui,other]){await p.goto(url.href);await p.getByRole("button",{name:"连接模型",exact:true}).waitFor()}
  async function useExisting(p){
   const option=p.locator("#privateChat");
   if(await option.isVisible())await option.uncheck();
   await p.getByRole("button",{name:"复制连接提示词",exact:true}).waitFor();
  }
  async function pair(p,client,host,label){ await p.bringToFront();
   await p.locator("#connectAgent").click();
   await p.getByLabel("Agent 软件",{exact:true}).selectOption(host.toLowerCase());
   await useExisting(p);
   await p.getByRole("button",{name:"复制连接提示词",exact:true}).click();const prompt=p.getByLabel("连接指令",{exact:true});const value=await prompt.inputValue();
   await p.getByRole("button",{name:"重新复制提示词",exact:true}).click();
   await p.getByText(/配对码未变/).waitFor(); assert.ok((await p.evaluate(()=>navigator.clipboard.readText())).replaceAll("\r\n","\n")===value,"clipboard matches the prompt");
   const code=value.match(/CP-[A-F0-9-]{14}/)[0];
   const result=await client.tool("session_pair",{code,host,label});
   await p.getByRole("button",{name:"断开绑定",exact:true}).waitFor();
   assert.match(await p.locator(".paired-chat").innerText(),new RegExp(label+" · #"+result.link.slice(0,6).toUpperCase()));
   await p.locator("#dismiss").click();
   return {code,...result}
  }
  const ca=await pair(ui,a,"Codex","课件审查"),cb=await pair(other,b,"DSH","另一窗口");
  await ui.bringToFront();
  const scopes = ui.getByRole("radiogroup", {name:"修改范围"});
  assert.equal(await scopes.getByRole("radio",{name:"自适应"}).isChecked(),true);
  await ui.locator("[data-inspector=layers]").click();
  await ui.locator("[data-object-id=arrow]").click();
  for (const [name, mode] of [["自适应","auto"],["仅当前页","page"],["全部幻灯片","deck"]]) {
    await scopes.getByRole("radio",{name}).click();
    assert.equal((await scopes.innerText()).trim(),name);
    assert.equal(await scopes.locator("svg:visible").count(),2);
    assert.match(await ui.locator("#feedbackContext").textContent(),/引力箭头标注/);
    await ui.locator("#message").fill("图层定位 "+mode);
    await ui.locator("#sendFeedback").click();
    const item=await a.tool("session_receive",{credential:ca.credential,timeout:5});
    assert.deepEqual(item.context.selection,["arrow"]);
    assert.equal(item.context.adaptive===true,mode==="auto");
    assert.equal(item.context.scope||"page",mode==="page"?"page":"deck");
    assert.equal(item.objects[0].name,"引力箭头标注");
    await a.tool("session_reply",{credential:ca.credential,feedback_id:item.feedbackId,reply:"图层定位成功"});
  }
  async function toggleLayers(enabled) {
    await ui.locator("#settings").click();
    await ui.locator("#editorSettings-tab-agent").click();
    const pref=ui.locator("#prefSendSelection");
    await ui.waitForFunction(()=>!document.querySelector("#prefSendSelection").disabled);
    assert.equal(await pref.isChecked(),!enabled);
    await pref.setChecked(enabled);
    await ui.waitForFunction(value=>workspaceOptions.sendSelection===value,enabled);
    await ui.locator("#editorSettings .prefs-close").click();
  }
  await toggleLayers(false);
  assert.doesNotMatch(await ui.locator("#feedbackContext").textContent(),/引力箭头标注/);
  assert.equal(await ui.locator("#canvas .layer.selected").count(),1);
  const chatInput=ui.locator("#message");
  await chatInput.fill("仅发要求，不附图层");
  await chatInput.evaluate(box=>box.setSelectionRange(4,5));
  await chatInput.press("Control+Enter");
  const multiline="仅发要求\n不附图层";
  assert.equal(await chatInput.inputValue(),multiline);
  assert.equal(await chatInput.evaluate(box=>box.selectionStart),5);
  await chatInput.dispatchEvent("keydown",{key:"Enter",isComposing:true});
  await chatInput.dispatchEvent("keydown",{key:"Enter",keyCode:229});
  await chatInput.dispatchEvent("keydown",{key:"Enter",repeat:true});
  assert.deepEqual(await a.tool("session_receive",{credential:ca.credential,timeout:0}),{status:"timeout"});
  await chatInput.press("Enter");
  const without=await a.tool("session_receive",{credential:ca.credential,timeout:5});
  assert.equal(without.message,multiline);
  await ui.waitForFunction(()=>document.getElementById("message").value==="");
  await chatInput.press("Enter");
  assert.equal(await chatInput.inputValue(),"");
  assert.deepEqual(without.context.selection,[]);
  await a.tool("session_reply",{credential:ca.credential,feedback_id:without.feedbackId,reply:"未指定图层"});
  await toggleLayers(true);
  await ui.locator("#thumbs .thumb").nth(1).click();
  await ui.locator("#thumbs .thumb").first().click();
  await ui.locator("#designBody input[aria-label=主题色]").waitFor();
  await ui.getByLabel("主题色",{exact:true}).fill("#8844cc");
  for (const [label,scope] of [["统一本页主题色","page"],["统一所有幻灯片主题色","deck"]]) {
    await ui.getByRole("button",{name:label,exact:true}).click();
    await ui.waitForFunction(()=>document.getElementById("message").value.toLowerCase().includes("#8844cc"));
    const message=await ui.locator("#message").inputValue();
    assert.match(message,/#8844cc/i);
    assert.deepEqual(await a.tool("session_receive",{credential:ca.credential,timeout:0}),{status:"timeout"});
    const pending=a.tool("session_receive",{credential:ca.credential,timeout:12});
    await ui.waitForFunction(()=>chatDelivery.textContent.includes("在线接收"));
    await ui.getByRole("button",{name:"发送",exact:true}).click();
    const item=await pending;
    assert.equal(item.message,message);assert.equal(item.context.scope||"page",scope);
    assert.deepEqual(item.context.selection,[]);
    await a.tool("session_ack",{credential:ca.credential,feedback_id:item.feedbackId});
    await a.tool("session_reply",{credential:ca.credential,feedback_id:item.feedbackId,reply:"配色范围已确认"});
  }
  await scopes.getByRole("radio",{name:"仅当前页"}).click();
  await b.tool("session_pair",{code:ca.code,host:"WorkBuddy"},true);
  const waiting=a.tool("session_receive",{credential:ca.credential,timeout:12});
  assert.deepEqual((await a.call("ping")).result,{});
  await ui.locator("#canvas [data-object=arrow]").click();
  await ui.locator("#message").fill("请把这一处改为指向中心");await ui.locator("#sendFeedback").click();
  const received=await waiting;assert.equal(received.message,"请把这一处改为指向中心");assert.deepEqual(received.context.selection,["arrow"]);assert.equal(received.objects[0].text,"指向太阳");
  assert.deepEqual(await b.tool("session_receive",{credential:cb.credential,timeout:0}),{status:"timeout"});
  assert.deepEqual((await b.tool("feedback",{id})).feedback,[]);
  await b.tool("session_reply",{credential:cb.credential,feedback_id:received.feedbackId,reply:"误领"},true);
  await ui.getByText(/已交给 MCP，待会话确认/).waitFor();
  await a.tool("session_ack",{credential:ca.credential,feedback_id:received.feedbackId});
  await ui.getByText(/会话已接收/).waitFor();
  const args={credential:ca.credential,feedback_id:received.feedbackId,reply:"已将箭头标注改为指向中心。",edits:[{path:["slides",slide,"elements","arrow","text"],value:"指向中心"}]};
  const receipt=await a.tool("session_reply",args);
  assert.deepEqual(await a.tool("session_reply",args),receipt);
  await ui.getByText(args.reply,{exact:true}).waitFor();
  await ui.waitForFunction(()=>slide().elements.arrow.text==="指向中心");
  const writes=ui.locator("#chatPane .chat-writes details").last();
  await writes.waitFor();
  assert.match(await writes.innerText(),/已写入 1 步/);
  assert.match(await writes.innerText(),/第 1 页/);
  await ui.screenshot({path:path.join(outDir,"paired-editor.png")});
  const turn=ui.locator("#chatPane .feedback").filter({hasText:args.reply});
  assert.equal(await turn.locator(".reader-prompt").innerText(),received.message);
  await turn.locator(".read-reply").click();
  assert.equal(await ui.locator("#readerText").innerText(),args.reply);
  await ui.keyboard.press("Escape");
  assert.equal(await other.getByText(received.message,{exact:true}).count(),0);
  const box=await ui.locator("#canvas").boundingBox();
  const px=box.width/960,py=box.height/540;
  async function draw(button, expectMarquee=true) {
    await ui.mouse.move(box.x+70*px,box.y+50*py);
    await ui.mouse.down({button});
    await ui.mouse.move(box.x+370*px,box.y+180*py,{steps:8});
    if (expectMarquee) await ui.locator("#canvas .marquee").waitFor();
    else assert.equal(await ui.locator("#canvas .marquee").count(),0);
    await ui.mouse.up({button});
  }
  for (const [control,mouse] of [["selectTool","left"],["regionTool","right"]]) {
    await ui.locator("#"+control).click();
    await draw(mouse);
    await ui.locator("#canvas .marquee").waitFor({state:"detached"});
    assert.deepEqual(await ui.locator("#canvas .layer.selected").evaluateAll(nodes=>nodes.map(n=>n.dataset.object)),["arrow"]);
    await ui.locator("#message").fill(control);
    await ui.locator("#sendFeedback").click();
    const msg=await a.tool("session_receive",{credential:ca.credential,timeout:4});
    assert.equal(msg.context.region,null);
    assert.deepEqual(msg.context.selection,["arrow"]);
    assert.deepEqual(msg.objects.map(o=>o.id),["arrow"]);
    await a.tool("session_reply",{credential:ca.credential,feedback_id:msg.feedbackId,reply:"已核对元素"});
  }
  await ui.locator("#areaTool").click();
  assert.equal(await ui.locator("#regionTool").getAttribute("aria-pressed"),"true");
  await draw("left",false);
  assert.equal(await ui.locator("#canvas .marquee").count(),0);
  await draw("right");
  const rightArea=await ui.evaluate(()=>region.slice());
  assert.equal(await ui.locator("#canvas .layer.selected").count(),0);
  await ui.locator("#selectTool").click();
  assert.equal(await ui.locator("#areaTool").getAttribute("aria-pressed"),"true");
  assert.deepEqual(await ui.evaluate(()=>region),rightArea);
  await ui.locator("#areaTool").click();
  assert.equal(await ui.locator("#selectTool").getAttribute("aria-pressed"),"true");
  assert.equal(await ui.locator("#canvas .marquee").count(),0);
  await ui.locator("#areaTool").click();
  assert.equal(await ui.locator("#selectTool").getAttribute("aria-pressed"),"true");
  await ui.evaluate(()=>document.addEventListener("contextmenu",e=>e.preventDefault(),{once:true}));
  await draw("right",false);
  assert.equal(await ui.locator("#canvas .marquee").count(),0);
  await draw("left");
  assert.equal(await ui.locator("#canvas .marquee").count(),1);
  assert.equal(await ui.locator("#canvas .layer.selected").count(),0);
  await ui.locator("#message").fill("框选位置测试");await ui.locator("#sendFeedback").click();
  await ui.getByText("框选位置测试",{exact:true}).waitFor();
  await ui.locator("#thumbs .thumb").nth(1).click();
  await ui.waitForFunction(()=>pageId==="p2");
  const before=(await api("/api/state/"+id)).revision;
  await api("/api/edit/"+id,{op:"edit",base:before,request:crypto.randomUUID(),edits:[{path:["slides",slide,"elements","arrow","text"],value:"发送后的新文字"}]});
  const reg=await a.tool("session_receive",{credential:ca.credential,timeout:4});
  assert.deepEqual(reg.context.selection,[]);assert.ok(reg.context.region[2]>270 && reg.context.region[3]>100);
  assert.equal(reg.context.slide,slide);assert.equal(reg.context.pageNumber,1);assert.equal(reg.revision,before);assert.deepEqual(reg.objects,[]);assert.equal(reg.objectCount,0);
  await a.tool("session_reply",{credential:ca.credential,feedback_id:reg.feedbackId,reply:"已定位框选区域。"});
  const delayed=b.tool("session_receive",{credential:cb.credential,timeout:40});b.cancel(b.seq());assert.deepEqual(await delayed,{status:"cancelled"});
  // A bound editor opens its settings from the live connection status.
  await ui.waitForFunction(()=>SessionDock.manualSend());
  assert(await ui.locator("#connectAgent").isHidden());
  await ui.locator("#chatDelivery").click();
  await ui.getByText("接收设置",{exact:true}).click();
  assert.ok((await ui.getByLabel("接续提示词",{exact:true}).inputValue()).includes("studio_session_receive"));
  ui.once("dialog",d=>d.accept());
  await ui.getByRole("button",{name:"断开绑定",exact:true}).click();
  await ui.getByRole("combobox",{name:"Agent 软件"}).waitFor();
  const selected=ui.getByRole("combobox",{name:"Agent 软件"});
  assert.equal(await selected.inputValue(),"codex");
  for(const [host,name] of [["dsh","DSH"],["workbuddy","WorkBuddy"],["claude","Claude Code"],["codex","Codex"]]){
    await selected.selectOption(host);
    await useExisting(ui);
    await ui.getByRole("button",{name:"复制连接提示词",exact:true}).click();
    const text=await ui.getByLabel("连接指令",{exact:true}).inputValue();
    assert.ok(text.includes("host="+name+"，") && text.includes("studio_session_pair") && text.includes("/agent-guide.html#"+host));
    assert.equal(text.includes("keye_enable_delivery"),host==="dsh");
    assert(!text.includes("继续连接可页"));
    if(host==="claude"){
      assert.match(text,/先自查.*运行环境/);
      assert(text.includes("沿用原提示词")&&text.includes("原码重试一次"));
    }else assert(text.includes("不要要求我再发消息"));
    assert.ok(text.includes("classpage") && !/education[-_]knowledge[-_]base/.test(text));
    if(host==="claude"){
      const pairCode=text.match(/CP-[A-F0-9-]{14}/)[0];
      const result=await a.tool("session_pair",{code:pairCode,host:name,label:"首次接收"});
      assert.equal(result.waitSeconds,45);
      assert(!result.monitor.command.includes(result.credential));
      assert.match(result.monitor.command,/claude_watch\.py/);
      await ui.getByText("Claude Code · 正在开启自动接收",{exact:true}).first().waitFor({state:"attached"});
      assert.equal(await ui.evaluate(()=>SessionDock.manualSend()),false);
      const pending=a.tool("session_receive",{credential:result.credential,timeout:4});
      await ui.waitForFunction(()=>document.querySelector("#chatDelivery").textContent.includes("在线接收"));
      assert.equal((await pending).status,"timeout");
      await ui.waitForFunction(()=>SessionDock.manualSend());
      const restore=ui.getByRole("button",{name:"复制自动接收提示",exact:true});
      await restore.click();
      const resume=await ui.evaluate(()=>navigator.clipboard.readText());
      assert(resume.includes("Monitor") && resume.includes("KEYE_MESSAGE") && !resume.includes(result.credential));
      assert(!resume.includes(pairCode));
      const offer=await a.tool("session_receive",{credential:result.credential,timeout:0});
      assert.deepEqual(offer.monitor,result.monitor);
      const token=offer.monitor.command.split(" ").at(-1);
      assert.match(token,/^[a-f0-9]{64}$/);
      const watcher=spawn(process.env.CLASSPAGE_TEST_PYTHON || "python",["-I","-B","-X","utf8",
        path.join(path.dirname(process.env.CLASSPAGE_TEST_SCRIPT || script),"claude_watch.py"),
        path.join(home,"studio.sqlite"),result.link,token],{windowsHide:true});
      const closed=new Promise(resolve=>watcher.once("exit",resolve));
      try{
        await ui.waitForFunction(()=>document.querySelector("#chatDelivery").firstElementChild.textContent==="Claude Code · 自动接收");
        assert.equal(await ui.evaluate(()=>SessionDock.manualSend()),false);
        assert.equal(await restore.count(),0);
        await ui.locator("#sessionSheet").screenshot({path:path.join(outDir,"claude-auto.png")});
        await ui.locator("#sessionSheet summary").filter({hasText:"接收设置"}).click();
        await ui.getByRole("button",{name:"停止自动接收",exact:true}).click();
        await restore.waitFor();
        await ui.waitForFunction(()=>SessionDock.manualSend());
      }finally{
        if(watcher.exitCode===null)watcher.kill();
        await closed;
      }
      ui.once("dialog",d=>d.accept());
      await ui.getByRole("button",{name:"断开绑定",exact:true}).click();
      await ui.getByRole("combobox",{name:"Agent 软件"}).waitFor();
      continue;
    }
    if(host==="codex")assert.ok(text.includes("mcp__classpage__studio_session_pair") && text.includes("请立即打开可页新手引导"));
    await ui.getByRole("button",{name:"取消配对",exact:true}).click();
    await ui.getByText("配对已取消，原指令已失效。",{exact:true}).waitFor();
    assert.equal(await selected.inputValue(),host);
  }
  await a.tool("session_receive",{credential:ca.credential,timeout:0},true);
  assert.deepEqual(errors,[]);fs.writeFileSync(path.join(outDir,"protocol.json"),JSON.stringify({two_real_stdio_clients:true,claude_preparing_listening_timeout:true,same_deck_two_windows:true,copy_pair:true,waiting_does_not_block_ping:true,one_time:true,no_cross_delivery:true,selection:received.context.selection,region:reg.context.region,flipped_and_edited_before_receive:true,original_text_preserved:true,acknowledged:true,atomic_edit_and_reply:true,idempotent:true,pending_wait_cancelled:true,revoked:true,errors},null,2));
  console.log("Passed real stdio pairing, two simultaneous rooms, click/rectangle, acknowledgement, reply and revocation.");
 }finally{a.close();b.close();await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
