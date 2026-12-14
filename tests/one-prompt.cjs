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
   assert.equal(await action("连接").isVisible(),expected);
   assert.equal(await action("登记并复制配对提示词").isVisible(),!expected);
   assert.equal(await action("仅复制配对提示词").isVisible(),!expected);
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
     if(op==="inspect-host")return send(JSON.stringify({state:qa.registered[host]?"managed":"absent"}));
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
   const choose=async key=>{await select(key);if(await toggle.count())await toggle.uncheck()};
   const go=()=>action("登记并复制配对提示词").click();
   const count=()=>p.evaluate(()=>qa.ops.filter(x=>x.startsWith("prepare")).length);
   await choose("workbuddy");await go();await sheet.getByText(/已退出引导/).waitFor();
   assert.equal(await count(),1);assert.equal(report.pairings.length,0);
   await p.evaluate(()=>{qa.pause=true});await go();await p.waitForFunction(()=>qa.resume);
   await close();await p.evaluate(()=>{qa.resume();qa.pause=false;qa.ready=true});
   await open();assert.equal(await p.evaluate(()=>qa.clips),0);assert.equal(report.pairings.length,0);
   report.checks.push("cancel, retry and late return issue no code");
   for(const [key,steps,reload] of [["workbuddy",3],["workbuddy",3],["claude",4],["claude",4],["codex",4],["codex",5,true],["dsh",5]]){
     await choose(key);
     await p.evaluate(({key,reload})=>{qa.reload=!!reload;qa.unfocused=key==="claude"||key==="workbuddy"},{key,reload});
     const button=await action("登记并复制配对提示词").elementHandle();
     await p.evaluate(()=>window.dispatchEvent(new Event("focus")));
     assert(await button.evaluate(b=>b.isConnected),"focus must keep the button under the pointer");
     await go();
     const box=p.getByLabel("连接指令",{exact:true});await box.waitFor();
     const prompt=await box.inputValue();
     assert.equal(await count(),steps);
     assert(prompt.includes("studio_session_pair")&&!prompt.includes("继续连接可页"));
     if(key==="dsh")assert(prompt.includes("list_mcp_resources")&&prompt.includes("server=classpage"));
     if(key==="claude")assert(prompt.includes("逐次确认"));
     if(key==="workbuddy")assert(prompt.includes("ToolSearch") && prompt.includes("本轮最多打开一次引导"));
     assert(await p.evaluate(v=>qa.clip===v,prompt));
     assert.equal(await p.evaluate(()=>qa.clips),report.pairings.length);
     assert(await sheet.getByText(/等待配对 · 配对码/).isVisible());
     report.checks.push(key+(reload?" reload":"")+" prepared, issued once, pending");
     await action("取消配对").click();await sheet.getByText(/配对已取消/).waitFor();
   }
   assert.equal(await p.evaluate(()=>qa.native),4);
   report.checks.push("four native clipboard fallbacks and focus without dropping controls");
   assert.equal(report.pairings.length,7);assert.deepEqual(report.errors,[]);
   report.pass=true;console.log(report.checks);
 }finally{fs.writeFileSync(path.join(out,"report.json"),JSON.stringify(report,null,2));await browser.close()}
})().catch(e=>{console.error(e.stack?.slice(0,570));process.exitCode=1});
