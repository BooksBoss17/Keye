// Test the bundled Codex transport with an in-memory shared server only.
"use strict";
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm"),crypto=require("node:crypto");
const code=fs.readFileSync(process.env.KEYE_TEST_WAKE || path.resolve(__dirname,"../codex_wake.cjs"),"utf8");
const thread=crypto.randomUUID(),task=crypto.randomUUID().replaceAll("-","");
const pairing="CP-"+crypto.randomBytes(6).toString("hex").toUpperCase().match(/.{4}/g).join("-");
const proof=crypto.createHash("sha256").update(pairing).digest("hex");
async function test(kind,want,turns=0){
  const input={action:["verified","unverified"].includes(kind)?"verify":"notify",thread,task,proof};
  const output=[],started=[];
  let watchdog;
  class Socket{
    constructor(){this.events={};queueMicrotask(()=>this.events.open())}
    addEventListener(name,fn){this.events[name]=fn}
    send(raw){
      const m=JSON.parse(raw);
      const respond=result=>queueMicrotask(()=>this.events.message({data:JSON.stringify({id:m.id,result})}));
      switch(m.method){
        case "initialize":respond({});break;
        case "initialized":break;
        case "thread/read":
          if(kind==="late")watchdog();
          respond({thread:{id:kind==="wrong"?crypto.randomUUID():thread,status:{type:kind==="busy"?"active":"idle"}}});
          break;
        case "thread/turns/list":
          respond({data:[{items:[{type:kind==="verified"?"userMessage":"agentMessage",
            content:[{type:"text",text:"studio_session_pair "+pairing}]}]}]});
          break;
        case "turn/start":
          started.push(m.params);
          if(kind==="timeout")watchdog();
          else respond(kind==="lost"?{}:{turn:{id:"stub-turn"}});
          break;
        default:throw Error("Unexpected request");
      }
    }
    close(){}
  }
  vm.runInNewContext(code,{
    WebSocket:Socket,URL,
    setTimeout:(fn,ms)=>{if(ms===6500)watchdog=fn;return 1},
    clearTimeout:()=>{},
    process:{env:{CLASSPAGE_CODEX_WS:"ws://127.0.0.1:1"},stdout:{write:s=>output.push(JSON.parse(s))},exit:()=>{}},
    require:n=>{
      if(n==="node:fs")return {readFileSync:()=>JSON.stringify(input)};
      if(n==="node:child_process")return {spawn:()=>{throw Error("Unexpected process")}};
      assert(["node:crypto","node:readline"].includes(n));return require(n);
    }
  });
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(output.length,1,kind);
  assert.equal(output[0].status,want,kind);
  assert.equal(started.length,turns,kind);
  for(const params of started){
    assert.equal(params.threadId,thread);
    assert(params.input[0].text.includes(task) && !JSON.stringify(params).includes(proof));
  }
}
(async()=>{
  await test("verified","verified");
  await test("unverified","no_proof");
  await test("wrong","not_loaded");
  await test("busy","busy");
  await test("late","unavailable");
  await test("ok","sent",1);
  await test("lost","uncertain",1);
  await test("timeout","uncertain",1);
  console.log("8 Codex cases passed");
})().catch(e=>{console.error(e.stack);process.exitCode=1});
