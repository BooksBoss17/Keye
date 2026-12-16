// Exercise the real DSH plugin with an isolated library and a deterministic host.
// No real WorkBuddy, Codex, or DSH process is involved.
"use strict";
const assert=require("node:assert/strict");
const path=require("node:path");
const fs=require("node:fs");
const { DatabaseSync }=require("node:sqlite");
const { randomUUID }=require("node:crypto");
const plugin=require(process.env.CLASSPAGE_DSH_PLUGIN || path.resolve(__dirname,"../dsh_wake.cjs"));
const input=JSON.parse(fs.readFileSync(0,"utf8"));
const db=new DatabaseSync(input.file);
const route=randomUUID().replaceAll("-","");
const thread="fixture-one";
const calls=[];
let action="running",deliver,stopper,dispose,enable;
const intervals=[];
const orig=global.setInterval;
global.setInterval=(fn,ms)=>{intervals.push(fn);return {unref(){}};};
try {
  plugin.apply({
    tools:{register(tool){enable=tool.execute}},
    effect(fn){dispose=fn()},
    sessionController:{
      async state({sessionId}){
        assert.equal(sessionId,thread);
        if(action==="disconnect")db.prepare("UPDATE session_links SET state='revoked' WHERE id=?").run(input.link);
        if(action==="error")throw Error("temporary");
        return {running:action==="running"};
      },
      async prompt(req){
        calls.push(req);
        if(action==="throw")throw Error("lost reply");
        if(action==="missing")return {};
        return {accepted:action==="accepted"};
      }
    }
  },{database:input.file,route});
} finally {global.setInterval=orig}
[deliver,stopper]=intervals;
function row(){return db.prepare("SELECT id,state,wake FROM session_messages WHERE link=? ORDER BY rowid LIMIT 1").get(input.link)}
function due(){db.prepare("UPDATE session_messages SET retry_at=0 WHERE id=?").run(input.task)}
(async()=>{
  try{
    assert.equal(intervals.length,2);
    assert.equal(typeof stopper,"function");
    await enable({credential:input.credential},{agent:{id:thread}});
    await assert.rejects(enable({credential:input.credential},{agent:{id:"wrong"}}));
    await deliver();assert.equal(row().wake,"busy");assert.equal(calls.length,0);
    due();action="error";await deliver();assert.equal(calls.length,0);
    if(input.outcome==="disconnect"){
      action="disconnect";await deliver();assert.equal(calls.length,0);
    }else{
      action="refused";await deliver();assert.equal(row().wake,"busy");
      due();action=input.outcome;await Promise.all([deliver(),deliver()]);
      const expected=action==="accepted"?"sent":"uncertain";
      assert.equal(row().wake,expected);
      due();await deliver();assert.equal(calls.length,2);
      for(const req of calls){
        assert.equal(req.sessionId,thread);
        assert.equal(req.requestId,"keye-"+input.task);
        assert(!req.content[0].text.includes(input.credential));
        assert(!req.content[0].text.includes(input.body));
      }
      // A lost process after entering prompt cannot replay an uncertain submission.
      db.prepare("UPDATE session_messages SET wake='dispatching',retry_at=0 WHERE id=?").run(input.task);
      await deliver();assert.equal(calls.length,2);
      db.prepare("UPDATE session_messages SET wake=? WHERE id=?").run(expected,input.task);
    }
    process.stdout.write(JSON.stringify({passed:true,calls:calls.length,outcome:input.outcome}));
  } finally {dispose();db.close()}
})().catch(error=>{console.error(error.name, error.code || "");process.exitCode=1});
