// Disposable editor service. Simulate shell inspection; never register a real
// MCP, send model traffic, or replace a user's existing binding.
"use strict";
const {chromium}=require(process.env.STUDIO_PLAYWRIGHT||"playwright-core");
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const [home,out]=process.argv.slice(2);
const url=new URL(JSON.parse(fs.readFileSync(path.join(home,"session.json"))).url);
const headers={Authorization:"Bearer "+new URLSearchParams(url.hash.slice(1)).get("access"),"Content-Type":"application/json"};
const fixture=process.env.KEYE_TEST_PRIVATE_CLIENTS==="1";
const report={checks:[],errors:[],private:[],pairings:[],supported:[],fixture};
async function api(route,body){
 const res=await fetch(url.origin+route,{headers,method:body?"POST":"GET",body:body&&JSON.stringify(body)});
 assert(res.ok,route+" "+res.status);return res.json();
}
(async()=>{
 const {id}=await api("/api/create",{title:"连接方式测试"});
 const browser=await chromium.launch({channel:process.env.STUDIO_CHANNEL||"msedge"});
 const ctx=await browser.newContext({hasTouch:true,viewport:{width:1236,height:826}});
 const p=await ctx.newPage();
 const editor=new URL(url);editor.searchParams.set("deck",id);editor.searchParams.set("connect","agent");
 p.setDefaultTimeout(5600);
 p.on("pageerror",e=>report.errors.push(e.message));
 const shot=n=>p.screenshot({path:path.join(out,n+".png")});
 const tab=name=>p.locator("#dialog [data-tab="+name+"]");
 const sheet=p.locator("#sessionSheet");
 const select=key=>p.getByRole("combobox",{name:"Agent 软件",exact:true}).selectOption(key);
 const toggle=p.locator("#privateChat");
 const help=sheet.getByRole("button",{name:"了解「仅在可页内对话」",exact:true});
 const tip=sheet.locator("#privateHelpText");
 const checkTip=async(checked=false)=>{
   await tip.waitFor();
   const {x,y,width,height}=await tip.boundingBox(),view=p.viewportSize();
   const b=await help.boundingBox();
   if(view.width>=820)assert(x>=b.x+b.width-1,"show help to the right of the selected client name");
   assert(x>=0&&y>=0&&x+width<=view.width+1&&y+height<=view.height+1,"help inside viewport");
   assert(x>=b.x+b.width-1||y+height<=b.y+1||y>=b.y+b.height-1,"question unobstructed");
   assert(await tip.evaluate(e=>e.scrollWidth<=e.clientWidth+1&&e.scrollHeight<=e.clientHeight+1));
   assert.equal(await toggle.isChecked(),checked);
 };
 const action=name=>sheet.getByRole("button",{name,exact:true});
 const confirm=()=>p.once("dialog",d=>d.accept());
 const setting=()=>api("/api/workspace-options");
 const open=async()=>{await p.click("#connectAgent");await sheet.waitFor()};
 const close=async()=>{await p.click("#dismiss");await sheet.waitFor({state:"hidden"})};
 const checkDefault=async expected=>{
   await p.locator(expected?"#privateChat:checked":"#privateChat:not(:checked)").waitFor();
   assert.equal(await sheet.locator("button.primary").count(),1);
   assert.equal(await sheet.getByRole("button",{name:/可打断专用会话/}).count(),0);
   assert.equal(await action("开启专用会话").isVisible(),expected);
   assert.equal(await action("复制连接提示词").isVisible(),!expected);
   assert.equal(await action("仅复制配对提示词").count(),0);
 };
 let supported=["WorkBuddy","Codex","Claude Code"];
 await p.route("**/api/session/config",async r=>{
   const response=await r.fetch(),config=await response.json();
   if(config.config){
      if(fixture)assert.deepEqual(config.privateHosts.slice().sort(),["Claude Code","Codex","WorkBuddy"]);
      config.privateHosts=supported;config.canConfigure=true;
   }
   await r.fulfill({response,json:config});
 });
 await p.route("**/api/session/private",async r=>{
   report.private.push(r.request().postDataJSON().host);
   if(fixture)await r.continue();
   else await r.fulfill({status:400,json:{error:"test stopped before connecting"}});
 });
 p.on("request",r=>{if(r.url().endsWith("/api/session/issue"))report.pairings.push(r.postDataJSON().target)});
 await p.addInitScript(()=>{
   const webview=new EventTarget();
   window.chrome=window.chrome||{};
   window.chrome.webview=webview;
   window.registrationAttempts=0;
   webview.postMessage=value=>{
      if(typeof value!=="string")return;
      if(value.startsWith("configure-host:"))window.registrationAttempts++;
      if(!/^(inspect|configure|prepare)-host:/.test(value))return;
      const request=value.split(":").at(-1);
      queueMicrotask(()=>webview.dispatchEvent(new MessageEvent("message",{data:{type:"host-configured",request,result:value.startsWith("prepare-")?"ready":value.startsWith("configure-")?"classpage":JSON.stringify({state:window.registrationAttempts?"managed":"absent"})}})));
   };
   Object.defineProperty(navigator,"clipboard",{value:{writeText:async()=>{}}});
 });
 try{
  await p.goto(editor.href);await sheet.waitFor();
  assert.equal((await setting()).allowAgentInterrupt,true);
  await select("dsh");assert.equal(await toggle.count(),0);
  assert(await action("复制连接提示词").isVisible());
  assert.equal(await help.count(),0);
  for(const [key,client] of [["codex","Codex"],["claude","Claude Code"],["workbuddy","WorkBuddy"]]){
    await select(key);await checkDefault(false);report.supported.push(key);
    assert.equal(await sheet.getByRole("checkbox",{name:"仅在可页内对话",exact:true}).count(),1);
    assert.equal(await tip.isVisible(),false);
    await help.hover();await checkTip();
    const message=await tip.innerText();
    for(const term of [client,"账号和额度","只在可页显示","客户端的聊天列表","原聊天记录","关闭可页后需重新连接"])assert(message.includes(term),term);
    if(key==="codex"){
      await shot("help");await tip.hover();await checkTip();
    }
    await p.mouse.move(1,1);await tip.waitFor({state:"hidden"});
  }
  await toggle.focus();await p.keyboard.press("Tab");await checkTip();
  await p.keyboard.press("Escape");await tip.waitFor({state:"hidden"});await checkDefault(false);
  await p.keyboard.press("Enter");await checkTip();
  await p.keyboard.press("Tab");await tip.waitFor({state:"hidden"});
  await help.click();await p.mouse.move(1,1);await checkTip();
  await help.click();await tip.waitFor({state:"hidden"});
  await help.click();await checkTip();await sheet.locator("h3").click();
  await tip.waitFor({state:"hidden"});await checkDefault(false);
  assert.equal(await p.evaluate(()=>window.registrationAttempts),0);
  report.checks.push("isolated help, host text, hover, keyboard, Escape, click, outside dismissal");
  await shot("default");
  for (const [width,height] of [[1072,734],[820,615],[480,370],[360,270]]){
    await p.setViewportSize({width,height});
    await toggle.scrollIntoViewIfNeeded();
    assert(await toggle.evaluate(e=>{
      const b=e.getBoundingClientRect();
      return b.width>=15&&b.height>=15&&document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)===e;
    }));
    assert(await sheet.evaluate(e=>e.scrollWidth<=e.clientWidth+1));
    if(width===480)await shot("compact");
    await help.hover();await checkTip();
    if(width===360)await shot("help-compact");
    await p.mouse.move(1,1);await tip.waitFor({state:"hidden"});
  }
  await help.tap();await checkTip();await help.tap();await tip.waitFor({state:"hidden"});
  report.checks.push("touch, unclipped help in four viewports, keyboard activation and blur");
  await p.setViewportSize({width:1236,height:826});
  await toggle.uncheck();await checkDefault(false);
  assert.equal(await sheet.getByText(/未登记/).count(),0);
  await shot("pair");
  await tab("api").click();await p.getByRole("button",{name:"配置 API",exact:true}).waitFor();
  await tab("agent").click();await checkDefault(false);
  await p.evaluate(()=>window.dispatchEvent(new Event("focus")));await checkDefault(false);
  await select("dsh");assert.equal(await toggle.count(),0);
  await select("workbuddy");await checkDefault(false);
  await close();await open();await checkDefault(false);
  assert.deepEqual(report.private,[]);assert.deepEqual(report.pairings,[]);
  report.checks.push("creation, desktop, supported hosts, narrow layout, focus, tabs, one-time choice");
  await toggle.check();await checkDefault(true);
  await help.click();await checkTip(true);await shot("checked-help");
  await p.keyboard.press("Escape");await tip.waitFor({state:"hidden"});await checkDefault(true);
  p.once("dialog",d=>d.dismiss());await action("开启专用会话").click();
  await checkDefault(true);assert.deepEqual(report.private,[]);
  await toggle.uncheck();await action("复制连接提示词").click();
  await p.getByLabel("连接指令",{exact:true}).waitFor({state:"attached"});
  assert.equal(await toggle.count(),0);
  assert.deepEqual(report.private,[]);assert.deepEqual(report.pairings,["WorkBuddy"]);
  await close();await open();
  assert(await action("取消配对").isVisible());assert.equal(await toggle.count(),0);
  await action("取消配对").click();await checkDefault(false);
  await close();
  assert.equal((await setting()).allowAgentInterrupt,true);
  report.checks.push("no auto-contact, cancelled confirmation, existing prompt, pending pair protected");
  await p.click("#settings");await p.click("#editorSettings-tab-agent");
  await p.waitForFunction(()=>!document.getElementById("prefAllowAgentInterrupt").disabled);
  await p.locator("#prefAllowAgentInterrupt").uncheck();
  await p.waitForFunction(()=>!AgentActivity.interruptAllowed);
  await p.click("#editorSettings .prefs-close");await open();await checkDefault(false);
  await toggle.check();await checkDefault(true);
  assert.match(await p.locator("#connectionHint").innerText(),/打断功能已在设置中关闭/);
  assert.equal((await setting()).allowAgentInterrupt,false);
  await close();await open();await checkDefault(false);
  const other=await ctx.newPage();
  await other.goto(url.href);await other.click("#homeSettings");await other.click("#librarySettings-tab-agent");
  await other.waitForFunction(()=>!document.getElementById("prefAllowAgentInterrupt").disabled);
  assert.equal(await other.locator("#prefAllowAgentInterrupt").isChecked(),false);
  await other.locator("#prefAllowAgentInterrupt").check();
  await other.waitForFunction(()=>!document.getElementById("prefAllowAgentInterrupt").disabled);
  assert.equal((await setting()).allowAgentInterrupt,true);
  await checkDefault(false);
  const advanced=other.locator("#advancedMcp");
  const heading=advanced.locator("summary");
  async function checkAdvancedHover(){
    await other.mouse.move(1,1);
    await heading.scrollIntoViewIfNeeded();
    const style=()=>heading.evaluate(e=>{
      const s=getComputedStyle(e);
      return {color:s.color,line:s.textDecorationLine,background:s.backgroundColor};
    });
    const normal=await style(),rect=await heading.boundingBox(),area=await advanced.boundingBox();
    assert(await advanced.evaluate(e=>[e,e.querySelector("summary")].every(el=>{
      const s=getComputedStyle(el);
      return s.borderTopWidth==="0px" && s.backgroundColor==="rgba(0, 0, 0, 0)";
    })));
    assert(rect.width<area.width-20);
    const open=await advanced.evaluate(e=>e.open);
    await other.mouse.click(area.x+area.width-12,rect.y+rect.height/2);
    assert.equal(await advanced.evaluate(e=>e.open),open);
    assert.deepEqual(await style(),normal);
    await heading.hover();
    const hovered=await style();
    assert.notEqual(hovered.color,normal.color);
    assert.equal(normal.line,"none");
    assert.equal(hovered.line,"none");
    assert.equal(hovered.background,normal.background);
    assert.deepEqual(await heading.boundingBox(),rect);
    await other.mouse.move(1,1);
    assert.deepEqual(await style(),normal);
  }
  await checkAdvancedHover();
  await heading.click();
  const config=await advanced.getByLabel("JSON 配置").inputValue();
  assert(JSON.parse(config).mcpServers.classpage.command);
  assert((await advanced.getByLabel("Codex TOML 配置").inputValue()).includes("[mcp_servers.classpage]"));
  await checkAdvancedHover();
  const gaps=await advanced.locator("#hostConfig").evaluate(el=>{
    const boxes=[...el.children].map(node=>node.getBoundingClientRect());
    return boxes.slice(1).map((b,i)=>b.top-boxes[i].bottom);
  });
  assert.equal(gaps.length,3);
  assert(gaps[0]>=8 && gaps[2]>=8 && gaps[1]>Math.max(gaps[0],gaps[2]));
  await heading.click();
  report.checks.push("advanced MCP text-only hover and configuration spacing");
  await other.close();
  assert.equal((await setting()).allowAgentInterrupt,true);
  report.checks.push("editor off, local override, home on, live preferences without overwriting settings");
  await toggle.check();await checkDefault(true);
  confirm();
  await Promise.all([p.waitForResponse(r=>r.url().endsWith("/api/session/private")),action("开启专用会话").click()]);
  assert.deepEqual(report.private,["WorkBuddy"]);
  if(fixture){
    await action("结束专用会话").waitFor();
    assert.equal(await p.locator("#chatDelivery").getAttribute("data-tone"),"idle");
    await shot("internal-only");
    assert.doesNotMatch(await sheet.innerText(),/已绑定|新手引导|MCP|未登记/);
    assert.match(await sheet.innerText(),/仅在可页内对话/);assert.equal(await toggle.count(),0);
    await close();await open();
    assert.equal(await toggle.count(),0);assert.equal(report.private.length,1);
    confirm();await action("结束专用会话").click();await checkDefault(false);
    report.checks.push("real session manager, isolated WorkBuddy creation, reopen and disconnect");
  }
  await close();supported=[];await open();
  assert.equal(await toggle.count(),0);assert(await action("复制连接提示词").isVisible());
  assert.equal(await p.evaluate(()=>window.registrationAttempts),1);
  assert.deepEqual(report.errors,[]);report.pass=true;console.log(report.checks);
 }catch(e){report.diagnostic=await p.evaluate(()=>({allowed:AgentActivity.interruptAllowed, sheet:!!document.getElementById("sessionSheet"), status:document.getElementById("privateChat")?.checked}));await shot("failure");throw e}
 finally{fs.writeFileSync(path.join(out,"report.json"),JSON.stringify(report,null,2));await browser.close()}
})().catch(e=>{console.error(e.stack?.slice(0,570));process.exitCode=1});
