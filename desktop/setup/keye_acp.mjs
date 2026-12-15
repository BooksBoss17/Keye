import * as tool_todo from "@deepseek-ai/dsh-tool-todo";
import * as tool_goal from "@deepseek-ai/dsh-tool-goal";
import * as tool_ask_user from "@deepseek-ai/dsh-tool-ask-user";
import * as tool_skill from "@deepseek-ai/dsh-tool-skill";
import * as time_context from "@deepseek-ai/dsh-time-context";
/* Keye's local bindings to the installed DSH ACP session, question and command services. */
async function post(event, data, signal) {
  const port = process.env.KEYE_HOST_PORT;
  if (!/^\d{1,5}$/.test(port)) throw Error("Keye host unavailable");
  const res = await fetch("http://127.0.0.1:" + port + "/host", {
    method:"POST", signal, redirect:"error",
    headers:{"Content-Type":"application/json","Authorization":"Bearer "+process.env.KEYE_HOST_KEY},
    body:JSON.stringify({event,data})
  });
  if (!res.ok) throw Error("Keye host request failed");
  return res.json();
}
export async function mountKeye(ctx) {
  for(const tool of [tool_todo,tool_ask_user,tool_goal,tool_skill,time_context]){
    await ctx.plugin(tool,tool===tool_todo?{allowParallelInProgress:true}:tool===tool_ask_user?{timeout:-1}:{});
  }
  ctx.on("user-questions/request", (request,next) => {
    // Never use a model-facing question to grant filesystem, shell or connection access.
    if (request.questions.some(q=>q.intent)) return next();
    return post("questions",{questions:request.questions},request.signal);
  });
  const skills=ctx.get("skills");
  if (skills) {
    const catalog=JSON.parse(process.env.KEYE_SKILLS||"[]");
    for(const {name,description,content} of catalog)
      skills.register({name,description,content,source:"runtime",provider:"keye"});
  }
}
// ACP normally completes at the first idle point. The upstream goal driver then
// flushes the session before scheduling another round. Keep this connection alive
// through that checkpoint, leaving all continuation decisions to DSH.
export async function settleKeyeGoal(ctx,agent,signal) {
  const goals=ctx.get("goals");
  if(!goals)return;
  let idleSince=0;
  for(;;){
    signal?.throwIfAborted();
    const goal=goals.get(agent);
    if(agent.status==="idle"){
      if(goal?.phase!=="active"||goal.activation!=="armed")return;
      if(!idleSince)idleSince=Date.now();
      if(Date.now()-idleSince>4000)throw Error("Goal driver did not start a round");
    }else idleSince=0;
    await new Promise(resolve=>setTimeout(resolve,45));
  }
}
export async function runKeyeCommand(ctx, agent, input, signal) {
  if(input!=="/compact") throw Error("Unsupported command");
  const status=await ctx.get('commands').execute(agent,input,[],signal||new AbortController().signal);
  if(!status) throw Error("Command unavailable");
  const {kind,text}=status.result;
  const meter=ctx.get("tokenMeter");
  const used=kind==="success" && meter ? meter.measure(agent.session).totalTokens : null;
  await post("command",{kind,text,used},signal);
  return {stopReason:"end_turn"};
}
