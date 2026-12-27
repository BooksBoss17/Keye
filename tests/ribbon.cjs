// Disposable editor service only. No provider or desktop account required.
const {ensureConnected,transport}=require("./editor-session-fixture.cjs");
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const {chromium} = require(process.env.STUDIO_PLAYWRIGHT || "playwright-core");
const [home,out] = process.argv.slice(2);
const session = new URL(JSON.parse(fs.readFileSync(path.join(home,"session.json"))).url);
const headers = {Authorization:"Bearer "+new URLSearchParams(session.hash.slice(1)).get("access"),"Content-Type":"application/json"};
async function api(route,body) {
  const r = await fetch(session.origin+route,{method:body?"POST":"GET",headers,body:body && JSON.stringify(body)});
  assert.ok(r.ok,await r.clone().text());
  return r.json();
}
const report = {errors:[],layouts:[],checks:[]};
function layout(){
  const panel=document.getElementById("inspector"), box=s=>document.querySelector(s).getBoundingClientRect();
  const failures=[], visible=el=>el.offsetWidth && el.offsetHeight;
  for(const id of ["#designRibbon",".ribbon-strip","#designBody","#workspace","#conversation","#chatPane","#feedbackLog"]){
    const el=document.querySelector(id);
    if(visible(el)&&el.scrollWidth>el.clientWidth+1) failures.push([id,"overflow",el.scrollWidth-el.clientWidth]);
  }
  const top=box("#workspace").top;
  for(const area of ["#slideRail",".desk","#inspector"]){
    const rect=box(area);
    if(rect.width && Math.abs(rect.top-top)>1)failures.push([area,"misaligned",rect.top,top]);
  }
  if (Math.abs(box("#workspace").bottom-innerHeight)>1 || top+1<box("#designRibbon").bottom) failures.push(["workspace","height"]);
  for(const el of document.querySelectorAll("#designRibbon :is(button,select,input,textarea)")){
    if(!visible(el) || el.closest("[popover]")) continue;
    const r=el.getBoundingClientRect(), name=el.id || el.ariaLabel || el.textContent.slice(0,8);
    if(r.bottom>box(".ribbon-strip").bottom+1 || r.y<box(".ribbon-strip").top-1 || r.right>innerWidth || r.x<0)
      failures.push([name,"outside"]);
    for(const x of [r.x+3,r.right-3,r.x+r.width/2]){
      const hit=document.elementFromPoint(x,r.y+r.height/2);
      if(!el.contains(hit))failures.push([name,"blocked",hit?.id]);
    }
  }
  return {width:innerWidth,height:innerHeight,kind:designBody.dataset.kind,top,failures};
}
(async()=>{
 const {id}=await api("/api/create",{title:"年度计划"});
 const state=()=>api("/api/state/"+id);
 const command=async body=>api("/api/edit/"+id,{request:crypto.randomUUID(),base:(await state()).revision,...body});
 const item={type:"text",text:"下一站，海岸",name:"主标题",x:80,y:64,w:450,h:100,rotation:0,size:38,
  color:"#1d4586",fill:"transparent",align:"left",font:"system-ui",bold:true};
 await command({op:"edit",edits:[
   {path:["slides","p1","elements","a"],value:item},
   {path:["slides","p1","elements","b"],value:{...item,type:"rect",name:"蓝色矩形",text:"",fill:"#77baff",x:96,y:243,w:300}},
   {path:["slides","p1","order"],value:["a","b"]}]});
 const browser=await chromium.launch({channel:process.env.STUDIO_CHANNEL||"msedge"});
 const page=await browser.newPage({viewport:{width:1236,height:828}});
 const shot=name=>page.screenshot({path:path.join(out,name+".png")});
 const resize=async(width,height)=>{
    await page.setViewportSize({width,height});
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
 };
 const matrix=async()=>{
   for(const w of [1920,1440,1281,1280,1236,1151,1150,1072,1024,1023,821,820,641,640,451,450,360]){
     await resize(w,w>=820?790:610);report.layouts.push(await page.evaluate(layout));
   }
   await resize(1236,828);
 };
 const wait=fn=>page.waitForFunction(fn),click=s=>page.click(s), key=s=>page.keyboard.press(s);
 const select=s=>page.locator('#canvas [data-object='+s+']');
 const blank=()=>page.locator('#canvas').click({position:{x:12,y:12}});
 page.on("pageerror",e=>report.errors.push(e.message));
 page.on("console",m=>{if(m.type()==="error")report.errors.push(m.text().slice(0,155))});
 page.setDefaultTimeout(5400);
 try{
  session.searchParams.set("deck",id);
  await page.goto(session.href);await wait(()=>S && SessionDock.ready);
  assert.equal(await page.locator('[data-inspector].on').innerText(),"对话");
  assert.equal(await page.locator('#conversation #feedbackLog,[data-inspector=design]').count(),0);
  // Hover feedback must not change the grid tracks or move adjacent ribbon tools.
  const measureTools=()=>page.evaluate(()=>{
    const rects={};
    for(const el of document.querySelectorAll(".mark-tools, #designRibbon .tools button, #designBody, #designBody input")){
      const {x,y,width,height}=el.getBoundingClientRect();
      if(width && height)rects[el.id || el.className+"-"+Object.keys(rects).length]=[x,y,width,height];
    }
    return rects;
  });
  report.hover=[];
  for(const width of [1236,1281,1280,1151,1150,1024,820,451,450,360]){
    await resize(width,828);
    for (const [active,other] of [["#rectMark","#freeMark"],["#freeMark","#rectMark"]]){
      await click(active);
      assert.equal(await page.getAttribute(active,"aria-pressed"),"true");
      await page.mouse.move(1,1);
      const before=await measureTools();
      for(const target of [active,other]){
        await page.hover(target);
        assert(await page.locator(target).evaluate(el=>el.matches(":hover")));
        const hovered=await measureTools();
        await page.mouse.move(1,1);
        const after=await measureTools();
        report.hover.push({width,active,target,before,hovered,after});
      }
    }
  }
  for(const sample of report.hover){
    assert.deepEqual(sample.hovered,sample.before,"hover moved the ribbon "+sample.width+" "+sample.active+" "+sample.target);
    assert.deepEqual(sample.after,sample.before);
  }
  await key("Escape");
  await page.mouse.move(1,1);
  await resize(1236,828);
  report.checks.push("stable marking buttons on hover and leave");
  await matrix();
  await click(".transition-picker");await click('[data-effect="fade"]');
  await wait(()=>slide().transition==="fade");
  await page.getByLabel("切换时长（秒）",{exact:true}).fill("1.2");await key("Tab");
  await wait(()=>slide().transitionDuration===1.2);
  report.checks.push("page and transition");
  await click('[data-inspector=layers]');await click("[data-object-id=a]");
  await wait(()=>designBody.dataset.kind==="text");
  await matrix();
  await resize(1024,768);await shot("text-1024");await resize(1236,828);
  await click("#editContent");
  const text=page.locator("#objectText");
  await text.fill("海岸线计划");await text.press("Tab");
  await wait(()=>slide().elements.a.text==="海岸线计划");
  assert.equal(await page.locator('#designBody').getByText("位置与大小",{exact:true}).count(),0);
  assert.equal(await page.locator('#designBody :is([aria-label=X],[aria-label=Y],[aria-label=宽度],[aria-label=高度],[aria-label="旋转 °"])').count(),0);
  const handle=await page.locator('#canvas .selected [data-edge="e"]').boundingBox();
  const priorWidth=await page.evaluate(()=>obj("a").w);
  const factor=await page.evaluate(()=>scale);
  const mx=handle.x+handle.width/2,my=handle.y+handle.height/2;
  await page.mouse.move(mx,my);await page.mouse.down();
  await page.mouse.move(mx+(390-priorWidth)*factor,my,{steps:7});await page.mouse.up();
  await wait(()=>Math.abs(obj("a").w-390)<=1/scale);
  assert(await page.locator('[data-inspector=layers].on').isVisible());
  await select("b").click({modifiers:["Shift"]});
  await wait(()=>selected.length===2);
  await matrix();
  await page.getByRole("button",{name:"组合",exact:true}).click();
  await wait(()=>!!obj("b").group && obj("b").group===obj("a").group);
  await page.getByRole("button",{name:"取消组合",exact:true}).click();
  await wait(()=>!obj("b").group);
  await blank();
  report.checks.push("live layers, text, geometry, multiple, group");
  await click("#boardMode");await wait(()=>viewingBoards);
  assert(!await page.isVisible("#designRibbon"));
  assert(await page.evaluate(()=>Math.abs(workspace.getBoundingClientRect().bottom-innerHeight)<1));
  await click("#slideMode");
  await select("a").dblclick({position:{x:30,y:15}});
  await wait(()=>StudioTextEditor.active);
  await matrix();
  await key("Escape");await wait(()=>!StudioTextEditor.active);
  report.checks.push("boards, text and resize");
  await resize(412,720);
  await blank();await click("#designToggle");
  await page.getByLabel("页标题",{exact:true}).fill("秋季路线");await key("Tab");
  await wait(()=>slide().title==="秋季路线");await shot("compact");
  await key("Escape");await select("a").click();
  await click("#designToggle");await click("#editContent");
  assert.equal(await text.inputValue(),"海岸线计划");
  await key("Escape");await key("Escape");
  await select("a").dblclick({position:{x:20,y:9}});
  await wait(()=>StudioTextEditor.active);await click("#designToggle");
  await click('.rt-chars [data-style="bold"]');await wait(()=>StudioTextEditor.active);
  await page.locator(".rt-done button").first().click();await wait(()=>!StudioTextEditor.active);
  await key("Escape");await resize(1236,828);await blank();
  report.checks.push("compact nested design with live text edit");
  await click("#chatTab");
  const credential=await ensureConnected(home,page,id,session);
  await page.fill("#message","这页想突出目的地，标题怎么改？");
  await key("Enter");
  await wait(()=>SessionDock.history.length===1&&!feedbackSending);
  assert(await page.locator("#chatTab.on").isVisible());
  const agent=transport(home);
  try{
    await agent.call("initialize",{protocolVersion:"2024-11-05",capabilities:{},clientInfo:{name:"test",version:"1"}});
    const item=await agent.tool("receive",{credential,timeout:3});
    await agent.tool("ack",{credential,feedback_id:item.feedbackId});
  await click("[data-inspector=layers]");
  await agent.tool("reply",{credential,feedback_id:item.feedbackId,reply:"可以用 **海岸线计划**。\n\n- 保留留白\n- 用蓝色标记起点"});
  }finally{await agent.close()}
  await page.locator("#chatPane .reader-preview strong").waitFor({state:"attached"});
  assert(!await page.isVisible("#chatPane"));
  assert(await page.isVisible("#panelbody"));
  await click("#chatTab");
  assert(await page.isVisible("#chatPane #message"));
  assert.equal(await page.locator("#dockToggle,#dockGrip").count(),0);
  const send=async (message,reply)=>{
    const {feedbackId}=await command({op:"comment",context:{slide:"p1",selection:[],region:null,step:0},message});
    await command({op:"reply",feedbackId,reply});
  };
  await send("路线图放在哪里？","建议放在标题下方，按游览顺序标出三处停靠点。");
  await send("有适合投影的配色吗？","**海蓝色** 适合主标题，辅助标注用深灰色。\n\n正文背景保持白色。");
  await wait(()=>feedbackLog.querySelectorAll(".reader-preview").length===3);
  assert(await page.isVisible("#message"));await page.waitForTimeout(300);await shot("chat");
  assert.deepEqual(await page.locator("#chatPane .reader-prompt").allInnerTexts(),["这页想突出目的地，标题怎么改？","路线图放在哪里？","有适合投影的配色吗？"]);
  assert(await page.locator(".reader-location").first().innerText().then(v=>v.includes("第 1 页")));
  for(let i=0;i<5;i++)await send("第 "+i+" 个细节","步骤 "+i);
  await wait(()=>feedbackLog.querySelectorAll(".reader-preview").length===8);
  await wait(()=>feedbackLog.scrollTop>0);
  // An incoming update may repaint in the same turn, before the scroll event arrives.
  const beforeScroll=await page.evaluate(()=>{
    const log=document.getElementById('feedbackLog');
    latestMessage(true);
    const bottom=log.scrollTop;
    log.scrollTop=0;
    S.feedback=S.feedback.slice();
    renderChat();
    return {bottom,after:log.scrollTop};
  });
  assert(beforeScroll.bottom>28,"conversation fixture should be scrollable");
  assert.equal(beforeScroll.after,0,"an immediate repaint moved the reader");
  await page.locator("#latestReply").waitFor();
  const reading = await page.locator("#feedbackLog .reader-preview").first().elementHandle();
  const readingText = await reading.evaluate(node => {
    const range = document.createRange();
    range.selectNodeContents(node);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    return getSelection().toString();
  });
  assert(readingText.length);
  await send("补充说明","<img src=x onerror=alert(1)> **纯文本**\n\n"+"长内容".repeat(470)+"原文结束");
  await wait(()=>feedbackLog.querySelectorAll(".reader-preview").length===9);
  assert(await reading.evaluate(node => node === document.querySelector("#feedbackLog .reader-preview")));
  assert.equal(await page.evaluate(()=>getSelection().toString()),readingText);
  await page.evaluate(()=>getSelection().removeAllRanges());
  assert.equal(await page.locator("#feedbackLog img").count(),0);
  assert.equal(await page.evaluate(()=>feedbackLog.scrollTop),0);
  await click("#latestReply");
  await wait(()=>Math.abs(feedbackLog.scrollHeight-feedbackLog.clientHeight-feedbackLog.scrollTop)<2);
  const card=await page.locator("#dock").boundingBox();
  const log=await page.locator("#feedbackLog").boundingBox();
  assert(log.y+log.height<=card.y+1,"the input covers the last reply");
  await page.locator(".read-reply").last().click();
  assert((await page.locator("#readerText").innerText()).includes("原文结束"));
  await key("Escape");
  report.checks.push("conversation order, latest, switching panels, floating composer, full text, safe formatting");
  // Hold a live read while a separate receipt advances the same room. The
  // next read must bypass the long wait even without the revision timer.
  const peer=transport(home);
  try {
    await peer.call("initialize",{protocolVersion:"2024-11-05",capabilities:{},clientInfo:{name:"order",version:"1"}});
    await page.fill("#message","核对领取与回复的到达顺序");await click("#sendFeedback");
    await wait(()=>!feedbackSending);
    await page.evaluate(()=>{
      const original=window.fetch;
      const roomCheck=window.roomCheck={original,cursors:[],marker:SessionDock.marker};
      window.fetch=async function(input,init){
        const route=new URL(input.url||input,location.href).pathname;
        if(route.startsWith("/api/revision/"))await new Promise(r=>roomCheck.unblock=r);
        if(route==="/api/agent/status"&&init?.body){
          const cursor=JSON.parse(init.body).watch;
          roomCheck.cursors.push(cursor===null);
          if(roomCheck.cursors.length===1)await new Promise(r=>roomCheck.release=r);
        }
        return original.call(window,input,init);
      };
      AgentActivity.sync();
    });
    await wait(()=>window.roomCheck.release);
    const m=await peer.tool("receive",{credential,timeout:3});
    await peer.tool("ack",{credential,feedback_id:m.feedbackId});
    assert(await page.evaluate(async()=>{await SessionDock.refresh();return roomCheck.marker!==SessionDock.marker}));
    await peer.tool("reply",{credential,feedback_id:m.feedbackId,reply:"顺序核验已完成"});
    await page.evaluate(()=>roomCheck.release());
    await wait(()=>roomCheck.cursors.length>=2);
    assert.deepEqual(await page.evaluate(()=>roomCheck.cursors.slice(0,2)),[true,true]);
    await page.getByText("顺序核验已完成",{exact:true}).waitFor();
    report.checks.push("overlapping receipt refresh does not consume a newer reply cursor");
  }finally{
    await page.evaluate(()=>{if(window.roomCheck){window.fetch=roomCheck.original;roomCheck.release?.();roomCheck.unblock?.()}});
    await peer.close();
  }
  assert.deepEqual(report.errors,[]);
  assert.deepEqual(report.layouts.filter(x=>x.failures.length).slice(0,4),[]);
  report.pass=true;
  console.log("Ribbon and conversation passed",report.layouts.length,"layouts");
 }catch(e){await shot("failure");throw e}
 finally{
  fs.writeFileSync(path.join(out,"report.json"),JSON.stringify(report,null,2));
  await browser.close();
 }
})().catch(e=>{console.error(e);process.exitCode=1});
