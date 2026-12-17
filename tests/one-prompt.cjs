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
 const ctx=await browser.newContext({viewport:{width:1236,height:826}});
 const p=await ctx.newPage();
 const editor=new URL(url);editor.searchParams.set("deck",id);editor.searchParams.set("connect","agent");
 p.setDefaultTimeout(5600);
 p.on("pageerror",e=>report.errors.push(e.message));
 const shot=n=>p.screenshot({path:path.join(out,n+".png")});
 const tab=name=>p.locator("#dialog [data-tab="+name+"]");
 const sheet=p.locator("#sessionSheet");
 const select=key=>p.getByRole("combobox",{name:"Agent 软件",exact:true}).selectOption(key);
 const toggle=p.locator("#privateChat");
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
 await p.addInitScript(()=>{
   const webview=new EventTarget(); window.chrome=window.chrome||{}; window.chrome.webview=webview;
   window.qa={registered:{},ready:false,ops:[],clips:0};
   webview.postMessage=v=>{
     if(typeof v!=="string"||!v.includes("-host:"))return;
     const [op,host,request]=v.split(":");
     const send=result=>queueMicrotask(()=>webview.dispatchEvent(new MessageEvent("message",{data:{type:"host-configured",request,result}})));
     if(op==="copy-pairing-host"){
       qa.clips++;qa.native=(qa.native||0)+1;qa.clip=v.split(":").slice(3).join(":");
       return send("copied");
     }
     if(op==="inspect-host")return send(JSON.stringify({state:qa.conflict?"conflict":qa.registered[host]?"managed":"absent",toolsLoaded:qa.loaded,awaitTools:qa.needsTrust,registrationId:qa.registrationId}));
     qa.ops.push(op+":"+host);
     if(op==="configure-host"){
       qa.registered[host]=true;
       return send(qa.reload?"reload":"classpage");
     }
     if(op==="prepare-host"){
       if(qa.pause)qa.resume=()=>send("ready");
       else send(qa.ready?"ready":"cancelled");
     }
   };
   Object.defineProperty(navigator,"clipboard",{value:{writeText:async text=>{if(qa.unfocused)throw Error("Document is not focused");qa.clips++;qa.clip=text}}});
 });
 p.on("request",r=>{if(r.url().endsWith("/api/session/issue"))report.pairings.push(r.postDataJSON().target)});
 try{
   await p.goto(editor.href);await sheet.waitFor();
   const choose=async key=>{await select(key);if(await toggle.count())assert.equal(await toggle.isChecked(),false)};
   const go=()=>action("复制连接提示词").click();
   const count=()=>p.evaluate(()=>qa.ops.filter(x=>x.startsWith("prepare")).length);
   await p.evaluate(()=>{qa.reload=true});
   await choose("codex");await go();await sheet.getByText(/已退出引导/).waitFor();
   assert.equal(await count(),1);assert.equal(report.pairings.length,0);
   await p.evaluate(()=>{qa.pause=true});await go();await p.waitForFunction(()=>qa.resume);
   await close();await p.evaluate(()=>{qa.resume();qa.pause=false;qa.ready=true});
   await open();assert.equal(await p.evaluate(()=>qa.clips),0);assert.equal(report.pairings.length,0);
   report.checks.push("cancel, retry and late return issue no code");
   for(const [key,steps,reload] of [["workbuddy",2],["workbuddy",2,true],["claude",2],["claude",2],["codex",3],["codex",4,true],["dsh",4]]){
     await choose(key);
     await p.evaluate(({key,reload})=>{qa.reload=!!reload;qa.unfocused=key==="claude"||key==="workbuddy"},{key,reload});
     if(key==="claude"){
       const before=await sheet.innerText();
       assert.doesNotMatch(before,/This computer|问候|先发|你好|Connectors|本机 Code/i);
       assert.match(before,/输入框.*粘贴.*发送/);
       await shot("claude-choose");
     }
     const button=await action("复制连接提示词").elementHandle();
     await p.evaluate(()=>window.dispatchEvent(new Event("focus")));
     assert(await button.evaluate(b=>b.isConnected),"focus must keep the button under the pointer");
     await go();
     const box=p.getByLabel("连接指令",{exact:true});await box.waitFor({state:"attached"});
     const prompt=await box.inputValue();
     assert.equal(await count(),steps);
     assert(prompt.includes("studio_session_pair")&&!prompt.includes("继续连接可页"));
     if(key==="dsh")assert(prompt.includes("list_mcp_resources")&&prompt.includes("server=classpage"));
     if(key==="claude"){
       assert.match(prompt,/^只把这份幻灯片绑定到当前 Claude Code 聊天。先自查/);
       for(const key of ["Monitor","KEYE_MESSAGE","KEYE_RENEW"])assert(prompt.includes(key),key);
       assert(!prompt.includes("只等一次"));
       assert.match(prompt,/studio_session_pair[^\r\n]*code=CP-[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{4}，host=Claude Code/);
       for(const text of ["逐次确认","远程","运行环境","ToolSearch","mcp__classpage__studio_session_pair","原码重试一次","本轮最多打开一次引导"])assert(prompt.includes(text),text);
       assert(!/先发问候|This computer|不要要求我再发消息|若找不到 classpage，先刷新工具列表/.test(prompt));
       const card=await sheet.locator(".receipt-card").innerText();
       assert.match(card,/已复制.*底部输入框.*Ctrl\+V.*粘贴.*Enter.*发送/);
       assert.doesNotMatch(card,/问候|先发|不要发|已绑定|This computer|本机 Code/);
       await shot("claude-paste");
     }
     if(key==="workbuddy")assert(prompt.includes("ToolSearch") && prompt.includes("本轮最多打开一次引导"));
     assert(await p.evaluate(v=>qa.clip===v,prompt));
     assert.equal(await p.evaluate(()=>qa.clips),report.pairings.length);
     if(key==="claude")assert(await sheet.getByText("在 Claude Code 里粘贴并发送",{exact:true}).isVisible());
     else assert(await sheet.getByText(/等待 .+ 聊天配对/).isVisible());
     assert.equal(await action("复制连接提示词").count(),0);
     assert.equal(await box.isVisible(),false);
     assert.equal(await sheet.getByRole("combobox").count(),0);
     report.checks.push(key+(reload?" reload":"")+" prepared, issued once, pending");
     await action("取消配对").click();await sheet.getByText(/配对已取消/).waitFor();
   }
   assert.equal(await p.evaluate(()=>qa.native),4);
   report.checks.push("four native clipboard fallbacks and focus without dropping controls");
   assert.equal(report.pairings.length,7);
   await choose("workbuddy");await go();
   await action("重新复制提示词").waitFor();
   const original=await p.evaluate(()=>qa.clip);
   await close();await open();
   await p.setViewportSize({width:440,height:395});
   await shot("pending");
   assert(await sheet.evaluate(e=>e.scrollWidth<=e.clientWidth+1));
   await action("重新复制提示词").click();await sheet.getByText(/配对码未变/).waitFor();
   assert(await p.evaluate(first=>qa.clip===first,original),"Re-copy changed the original prompt");
   assert.equal(report.pairings.length,8);
   await action("取消配对").click();
   report.checks.push("stable prompt re-copy");
   await p.setViewportSize({width:1100,height:730});
   await p.evaluate(()=>{
     qa.reload=false;qa.loaded=false;
     localStorage.setItem("keye.guide.pending.claude","1");
   });
   await choose("claude");await go();await action("取消配对").waitFor();
   assert.equal(await count(),4,"Claude checks tools in the receiving chat");
   assert.equal(await p.evaluate(()=>localStorage.getItem("keye.guide.pending.claude")),null);
   await action("取消配对").click();await action("复制连接提示词").waitFor();
   await p.evaluate(()=>qa.loaded=true);await go();await action("取消配对").waitFor();
   assert.equal(await count(),4,"skip redundant guide for a live service");
   await action("取消配对").click();await action("复制连接提示词").waitFor();
   assert.equal(await p.evaluate(()=>qa.ops.includes("prepare-host:claude")),false);
   report.checks.push("Claude: fresh, previous setup flag, loaded and unloaded all copy directly");
   await p.evaluate(()=>{qa.loaded=false;localStorage.setItem("keye.guide.pending.workbuddy","1")});
   await choose("workbuddy");await go();
   await action("取消配对").waitFor();assert.equal(await count(),4,"unloaded WorkBuddy must use the selected chat to check its tools");
   assert.equal(await p.evaluate(()=>qa.ops.includes("prepare-host:workbuddy")),false);
   assert.equal(await p.evaluate(()=>localStorage.getItem("keye.guide.pending.workbuddy")),null);
   assert(await p.evaluate(()=>qa.clip.includes("host=WorkBuddy") && qa.clip.includes("不重复调用") && !qa.clip.includes("agents.py")));
   await action("取消配对").click();await choose("claude");
   report.checks.push("WorkBuddy fresh, cached, reload and unloaded all copy directly, retaining client approvals");
   await choose("workbuddy");
   const beforeTrust=report.pairings.length,clipsBeforeTrust=await p.evaluate(()=>qa.clips),preflight=await count();
   await p.evaluate(()=>{qa.needsTrust=true;qa.registrationId="fresh";qa.pause=true;qa.resume=null});
   await go();await p.waitForFunction(()=>qa.resume);
   assert.equal(report.pairings.length,beforeTrust,"no ticket during trust check");
   assert.equal(await p.evaluate(()=>qa.clips),clipsBeforeTrust);
   await p.evaluate(()=>{qa.registrationId="different";qa.resume()});
   await sheet.getByText(/登记已变化/).waitFor();
   assert.equal(report.pairings.length,beforeTrust);
   await p.evaluate(()=>{qa.ready=false;qa.pause=false;qa.resume=null});
   await go();await sheet.getByText(/已退出引导/).waitFor();
   assert.equal(report.pairings.length,beforeTrust);
   await p.evaluate(()=>{qa.ready=true;qa.pause=true;qa.resume=null});
   await go();await p.waitForFunction(()=>qa.resume);
   await p.evaluate(()=>{qa.needsTrust=false;qa.loaded=true;qa.pause=false;qa.resume()});
   await action("取消配对").waitFor();
   assert.equal(await count(),preflight+3);
   assert.equal(report.pairings.length,beforeTrust+1);
   assert.equal(await p.evaluate(()=>qa.clips),clipsBeforeTrust+1);
   assert.match(await p.evaluate(()=>qa.clip),/host=WorkBuddy/);
   await action("取消配对").click();
   await p.evaluate(()=>{qa.loaded=false});
   await go();await action("取消配对").waitFor();
   assert.equal(await count(),preflight+3,"idle previously loaded command stays direct");
   assert.equal(report.pairings.length,beforeTrust+2);
   assert.equal(await p.evaluate(()=>qa.clips),clipsBeforeTrust+2);
   await action("取消配对").click();
   report.checks.push("new registration: no premature ticket, reject switched identity, cancel, automatic copy, idle reuse");
   await p.evaluate(()=>qa.conflict=true);
   const total=report.pairings.length;
   await go();await sheet.getByText(/同名服务/).waitFor();
   assert.equal(report.pairings.length,total);
   report.checks.push("conflict cannot issue a prompt");
   assert.deepEqual(report.errors,[]);
   report.pass=true;console.log(report.checks);
 }finally{fs.writeFileSync(path.join(out,"report.json"),JSON.stringify(report,null,2));await browser.close()}
})().catch(e=>{console.error(e.stack?.slice(0,570));process.exitCode=1});
