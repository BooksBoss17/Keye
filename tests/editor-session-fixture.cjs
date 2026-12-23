"use strict";
// Only initialize the MCP in the isolated workspace provided by the test runner.
const assert=require("node:assert/strict"),path=require("node:path");
const {spawn}=require("node:child_process"),{createInterface}=require("node:readline");
function transport(home){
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


async function ensureConnected(home,view,doc,url){
  await view.waitForFunction(()=>SessionDock.ready);
  if(await view.evaluate(()=>SessionDock.canChat))return;
  const agent=transport(home);
  try {
   await agent.call("initialize",{protocolVersion:"2024-11-05",capabilities:{},clientInfo:{name:"test",version:"1"}});
   const room=await view.evaluate(()=>SessionDock.room);
   const res=await fetch(url.origin+"/api/session/issue",{method:"POST",headers:{
    Authorization:"Bearer "+new URLSearchParams(url.hash.slice(1)).get("access"),
    "Content-Type":"application/json"},body:JSON.stringify({deck:doc,room})});
   assert.ok(res.ok);const ticket=await res.json();
   const pair=await agent.tool("pair",{code:ticket.code,host:"其他 MCP 客户端",label:"界面回归"});
   await view.evaluate(()=>SessionDock.refresh());
   await view.waitForFunction(()=>SessionDock.canChat);
   return pair.credential;
  }finally{await agent.close()}
}
module.exports={ensureConnected,transport};
