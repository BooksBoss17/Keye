"use strict";
// Each open window selects a room. Its chat credential stays with the paired agent.
const SessionDock = (() => {
  let room, deck = "", marker = "", link = null, history = [], ready = false;
  let dialogDeck = "", code = null, busy = false, moved = false;
  const labels = {scheduled:"排队中", queued:"等待会话接收", offered:"已交给 MCP，待会话确认", received:"会话已接收", resolved:"已回复", needs_input:"需补充", cancelled:"已取消"};
  const client=crypto.randomUUID().replaceAll("-","");
  function lease(release=false) {
    if(room && deck) return api("/api/session/lease",{deck,room,client,release},{keepalive:release}).catch(()=>{});
  }
  addEventListener("pagehide",()=>lease(true));
  setInterval(()=>lease(),30000);

  function post(action, extra = {}) {
    return api("/api/session/"+action, {deck,room,...extra});
  }
  // The pair result precedes the first receive. Allow queuing in that short
  // window without asking the user for a second prompt or claiming a listener.
  let firstReceive=null;
  function trackFirstReceive(next) {
    if(firstReceive && (next?.id!==firstReceive.id || next.state!=="bound" || next.delivery?.mode!=="manual")){
      clearTimeout(firstReceive.timer);
      firstReceive=null;
    }
    if(link?.state!=="pairing" || next?.state!=="bound" || next.id!==link.id ||
       next.host!=="Claude Code" || next.private || next.delivery?.mode!=="manual")return;
    const pending={id:next.id};
    firstReceive=pending;
    pending.timer=setTimeout(()=>{
      if(firstReceive!==pending)return;
      firstReceive=null;
      if(link?.id!==pending.id || deck!==docId)return;
      renderDock(true);
      AgentActivity.deliveryChanged();
      if(dialogDeck===deck && $("dialog").open && $("sessionSheet"))paintDialog();
    },45000);
  }
  function update(value, id) {
    if (deck !== id) return;
    const changed = !ready || value.marker !== marker;
    trackFirstReceive(value.link);
    const newlyBound=(!ready || !link?.wakeEnabled || link?.id!==value.link?.id) && value.link?.host==="WorkBuddy" && value.link.wakeEnabled && !value.link.private;
    if (link?.state==="bound" && !value.link && !explicitDisconnect) moved=true;
    if(link?.state==="pairing" && !value.link && code?.link===link.id){
      code=null;setupMessage="配对码已失效，请重新生成提示词。";
    }
    if(value.link?.state==="bound"){
      software=Object.keys(agentHosts).find(k=>agentHosts[k].host===value.link.host)||software;
      code=null;setupMessage="";
    }
    if (value.link) moved=false;
    marker = value.marker;
    link = value.link;
    if(newlyBound)window.chrome?.webview?.postMessage("workbuddy-delivery-focus");
    ready = true;
    if (value.messages) history = value.messages;
    if (changed && S && docId===deck) {
      renderDock(true);
      AgentActivity.deliveryChanged();
      if (dialogDeck===deck && $("dialog").open && $("sessionSheet")) paintDialog();
    }
  }
  async function refresh() {
    const id = deck, since = marker;
    if (!id || !room) return;
    const status = await post("status",{since});
    if (marker === since) update(status,id);
  }
  async function enter(id) {
    if(id===deck && room && ready){await refresh();return;}
    lease(true);
    ReplyReader.close();
    trackFirstReceive(null);
    deck=id;marker="";link=null;history=[];code=null;ready=false;moved=false;
    room=null;
    try {
      const key="keye-room/"+id;
      const result=await api("/api/session/room",{deck:id,client,previous:sessionStorage.getItem(key)});
      if(id!==deck)return;
      room=result.room;
      sessionStorage.setItem(key,room);
      await refresh();
    } catch(error){ toast(error.message); }
  }
  function pollQuery() {
    return room ? "?room="+encodeURIComponent(room)+"&since="+encodeURIComponent(marker) : "";
  }
  function describe() {
    if (!ready) return "检查会话连接";
    if (moved) return "绑定已变更";
    if (link?.state==="pairing") return "等待会话配对";
    if (link?.private) return link.host+" · "+(link.online?"专用会话":"离线，重新连接");
    return link?.state==="bound" ? reception().title : "绑定已有会话";
  }
  const fullReply="把用户可读的完整答复回写可页，并在本聊天展示问题和完整答复，保留段落、公式、列表，不要只说已回传。";
  function reception() {
    if (!link || link.state!=="bound") return null;
    const {host,delivery:status={}}=link;
    const seconds=status.seconds||45;
    const duration=seconds>=60 ? Math.floor(seconds/60)+" 分钟" : seconds+" 秒";
    const make=(short,tone,detail,label=short)=>({short,tone,detail,title:host+" · "+label});
    if(link.private)return link.online ?
      make("专用","on","独立会话，答复可在右侧「对话」展开，不会出现在原桌面聊天。","专用会话") :
      make("离线","attention","重新连接后再发送。");
    if(status.mode==="notify"){
      const problem=history.find(x=>x.link===link.id && x.state==="queued" && ["unavailable","uncertain"].includes(x.wake));
      if(problem)return make("待确认","attention","未确认提醒是否送达。请检查原聊天，避免重复发送。","提醒待确认");
      return make("自动","on","消息会通知原聊天，送达以实际领取为准。","原聊天自动通知");
    }
    if(status.mode==="listening" && status.until*1000>Date.now()){
      const time=new Date(status.until*1000).toLocaleTimeString("zh-CN",{hour12:false});
      return make("在线","on","原聊天正在等待留言。每次等待最多 "+duration+"，在客户端结束回合也会停止接收。","在线接收至 "+time);
    }
    if(firstReceive?.id===link.id)
      return make("准备中","idle","可以直接发送首条留言。原聊天开始接收后会自动领取，如有工具权限提示请在 Claude 中确认。","准备接收首条留言");
    if(status.mode==="waiting" && status.reason==="checking")
      return make("核验中","idle","正在检查原聊天是否可自动通知。");
    if((status.mode==="waiting" || host==="Claude Code") && history.some(x=>x.link===link.id && ["received","offered"].includes(x.state)))
      return make("处理中","idle","正在处理原留言。后续消息可以排队，等原聊天再次领取。");
    if(status.mode==="waiting" && status.reason==="resuming")
      return make("待接收","idle","上一条答复已保存，等待原聊天接收下一条。此时发送的留言会留在队列。","等待继续接收");
    const codex=host==="Codex";
    return make("需领取","attention",codex ?
      (link.wakeEnabled ? "原通知地址已变化。请在原聊天手动领取，或停用唤醒后重新验证。" :
      "当前未在线接收。将接收指令粘贴到原聊天即可继续，每次最多等候 "+duration+"。") :
      "留言保存在可页。把领取提示发到绑定的原聊天，才能收到答复。","需手动领取");
  }
  function paintStatus(activeModel) {
    const chip=$("chatDelivery"), state=reception();
    chip.hidden=!!activeModel || !state || deck!==docId;
    const connector=$("connectAgent");
    if(chip.hidden){delete connector.dataset.delivery;return;}
    connector.dataset.delivery=state.short;
    chip.dataset.tone=state.tone;
    chip.dataset.short=state.short;
    chip.title=state.title+"。"+state.detail;
    chip.setAttribute("aria-label",chip.title);
    if(chip.firstElementChild.textContent!==state.title)chip.firstElementChild.textContent=state.title;
  }
  function manualTask(id) {
    return !!link && needsPrompt(link.id) && history.some(x=>x.id===id && x.link===link.id && x.state==="queued");
  }
  function needsPrompt(id){
    return !!id && id===link?.id && !link.private && reception()?.short==="需领取";
  }
  function manualSend(){
    return deck===docId && !(workerModel && workerDeck===deck) && needsPrompt(link?.id);
  }
  function continuationText(resume=false){
    const codex=link.host==="Codex"&&!link.wakeEnabled && (resume || link.delivery?.mode==="waiting");
    return "请在这个已绑定的原聊天中使用原 credential 调用 classpage 的 studio_session_receive（timeout="+
      (codex?45:0)+"）。"+(codex?"若当前工具说明的上限为 600 秒，改用 timeout=600。":"")+
      "只在 status=message 时处理，先用 studio_session_ack 确认，再用 studio_session_reply 提交。"+
      fullReply+" 后续按回执 next 操作。超时、打断、取消或错误时停止等候，不重复轮询。不要显示凭据。若本聊天已丢失凭据，请告诉我重新配对。";
  }
  async function copyReceipt(id,resume){
    if(!needsPrompt(id))return toast("接收状态已变化，请重新查看");
    const target=deck, current=room, hint=continuationText(resume);
    try {
      await navigator.clipboard.writeText(hint);
    } catch {
      toast("请打开「连接模型」复制接续提示词。已保存的留言无需重发");
      return;
    }
    if(target!==deck || current!==room || id!==link?.id)return;
    try {
      if(resume && link.host==="Codex" && !link.wakeEnabled)await post("listen",{link:id,enabled:true});
      toast("已复制，请粘贴到绑定的原聊天。无需重发留言");
    } catch { toast("接收状态已变化，请在「连接模型」重新确认"); }
  }
  function addReceiptAction(root) {
    const id=link.id, label=link.host==="Codex" && !link.wakeEnabled?"复制接收指令":"复制领取提示";
    const note=nodes("small","需到绑定的原聊天领取","needs-receiver");
    const control=button(label,()=>copyReceipt(id,true),"copy-claim");
    control.type="button";
    root.append(note,control);
  }
  document.getElementById("chatDelivery").onclick=()=>dialog().catch(e=>toast(e.message));
  async function send(context, message, base, interrupt) {
    if (!ready || !room) throw Error("连接状态尚未确认，请稍后重试");
    const useApi = workerModel && workerDeck===deck;
    if (!useApi && moved) throw Error("此窗口的绑定已变更，请先选择留言接收方式");
    if (!useApi && link?.state==="pairing") throw Error("配对尚未完成，请先绑定或取消配对");
    if (!useApi && link?.private && !link.online) throw Error("专用会话已离线，请在连接模型里重新连接");
    if (!useApi && link?.host==="WorkBuddy" && link.wakeEnabled && !link.private)
      window.chrome?.webview?.postMessage("workbuddy-delivery-focus");
    const target=link?.id;
    const copy=!interrupt && manualSend() && $("sendLabel").textContent==="保存并复制";
    const sent=await AgentInbox.send(context, message, base, interrupt, useApi ? "api" : link ? "session:"+link.id : "feedback");
    if(sent && !useApi && needsPrompt(target) && !interrupt){
      if(copy)await copyReceipt(target,false);
      else toast("已保存，原聊天需手动领取。请查看右侧「对话」");
    }
    return sent;
  }
  const agentHosts = {
    dsh: {name:"DeepSeek Harness", host:"DSH"},
    workbuddy: {name:"WorkBuddy", host:"WorkBuddy"},
    codex: {name:"Codex", host:"Codex"},
    claude: {name:"Claude Code", host:"Claude Code"},
  };
  function pairingText(value, config, target) {
    const {name,host}=agentHosts[target];
    const finish=target==="codex"?"先在聊天中说明接收方式，严格按配对回执 next 操作。若回执要求等候，立即用指定 timeout 开始接收。在聊天里先向用户完整展示每条答案，再按回执接收下一条。禁止空闲轮询。超时、取消或出错时结束，最终回复保留本轮各条答案正文。":target==="claude"?"告知配对结果，按回执 next 立即限时接收一次，超时结束，不重复配对。":"告知结果并结束。";
    const lines=[
      "只把这份幻灯片绑定到当前 "+name+" 聊天。只使用可页独立 MCP 服务 classpage 的 studio_session_pair，禁止用其他服务的同名工具。找到后立即调用，code="+value.code+"，host="+host+"，label 填当前聊天名，thread 仅填当前上下文直接提供的真实值，否则留空。禁止为获取会话 ID 执行命令、读文件或查询历史。",
      "只在本会话保留 credential，不要输出凭据。成功后"+(target==="dsh"?"用它调用 keye_enable_delivery 启用本会话通知，":"")+finish+"后续收到通知或我说「领取可页留言」时，凭原 credential 调用 studio_session_receive（timeout=0），立即 studio_session_ack。按返回的范围只编辑这份文稿。通过 liveEditing 上报编辑目标，多步任务分步写入，最后用 studio_session_reply 回复，已提交步骤不用重复。遇到打断立即停止，勿改用其他工具写入。除非用户另有要求，无需另建、导出或查找可页源代码。"
    ];
    lines.push(fullReply+"用户只问建议时不要改稿。");
    if(target==="workbuddy")lines.push("若工具延迟加载，用 ToolSearch 查找 classpage 下的 studio_session_pair。每次工具授权等我本人核对确认，不重复发起。不要查找 UUID，直接配对。若只看到延迟工具，按客户端的工具调用机制执行。");
    if(target==="dsh")lines.push("Harness 刚启动时工具可能还在载入。若尚未看到配对工具，先等待约 2 秒，在同一轮用 list_mcp_resources（server=classpage）触发工具刷新，再查找配对工具，最多两次。资源列表为空不代表没有工具。未配对前不要启用通知。");
    if(target==="claude")lines.push("仅限本机 Code。配对、接收、确认、回复可能分别请求权限，由我逐次确认，等待授权即可继续原任务。新会话直接配对。已有聊天在右侧栏 Connectors 看见 Config changed 时，先 Reload → Reload servers → Done，再检查 Classpage。");
    if(target==="codex")lines.push("请在本会话使用工具搜索，查找 mcp__classpage__studio_session_pair。thread 只填当前真实线程 UUID。成功后不要再登记、重载或打开引导。");
    if(guideExe){
      const setup=guideExe.replace(/[^\\/]+$/,"setup\\agents.py");
      lines.push("若找不到 classpage，先刷新工具列表。仍没有时，只运行下列可页自带的登记命令一次，再用客户端支持的方式重载工具并重试。已登记则跳过登记。不要手写配置或另建服务。"+
        JSON.stringify({program:config.mcpServers.classpage.command,args:["-B","-X","utf8",setup,"connect",target]}));
    }else lines.push("缺工具时，通过客户端支持的 MCP 管理入口复用或添加本机服务，保留其他配置，刷新后重试。"+JSON.stringify(config));
    lines.push("不要代点授权、放宽权限、重启软件或绕过 MCP。码失效时请我重新复制。");
    lines.push("若重试仍缺工具，或需要我"+({codex:"在 Codex 重新载入 MCP 或确认工具权限",workbuddy:"在 WorkBuddy 信任该服务",claude:"在 Connectors 重载服务或确认工具权限",dsh:"手动重载 Harness"}[target])+"，请立即打开可页新手引导，说明卡在哪一步，保持本轮任务，等待用户确认后刷新工具，仍在当前聊天用原码重试一次。不要要求我再发消息。本轮最多打开一次引导，不要循环。若出现客户端授权卡，等我确认即可，不重复调用。成功时不要打开。我要求重新打开引导时也用此入口。");
    if(guideExe)lines.push("引导入口，用支持等待的命令同步运行（Windows 用 Start-Process -Wait -PassThru，最长 8 分钟），仅退出码 0 允许重试。非零表示取消或超时，请停止。"+JSON.stringify({program:guideExe,args:["--guide-wait",target]})+"。仅在无法启动时打开帮助页，未收到配对回执不能报告成功。"+JSON.stringify({
      method:"POST",url:new URL("/api/onboarding/"+target,location.origin).href,body:{ticket:guideTickets[target]}
    })+"。");
    lines.push("无法打开窗口时，提示我到可页「连接模型 → 新手引导」，或打开 "+new URL("/agent-guide.html#"+target,location.origin).href);
    return lines.join("\n");
  }
  async function copyPrompt(text,target,valid) {
    try {await navigator.clipboard.writeText(text);}
    catch(error) {
      if(!canConfigure || !target || !valid())throw error;
      if(await KeyeHosts.request(target,"copy-pairing",text)!=="copied")throw error;
    }
  }
  function copyBox(body, text, name) {
    const box=nodes("textarea");box.readOnly=true;box.value=text;box.rows=4;box.setAttribute("aria-label",name);
    const note=nodes("span","","copy-result");note.setAttribute("role","status");
    const copy=button("复制"+name,async()=>{
      try {
        if(name==="连接指令")await copyPrompt(text,issuedHost,()=>box.isConnected && $("dialog").open);
        else await navigator.clipboard.writeText(text);
        note.textContent="已复制"+name;
      }
      catch { box.focus();box.select();note.textContent=document.execCommand("copy")?"已复制"+name:"已选中文字，可按 Ctrl+C 复制"; }
    },"outline");
    body.append(box,copy,note);
  }
  let privateHosts=[],candidates=[],explicitDisconnect=false,tab="agent",config=null,software="dsh",setupMessage="",canConfigure=false,guideExe=null,guideTickets={},issuedHost="";
  // No override survives closing the dialog. Repainting it (including on
  // focus and API tab changes) must not reset an explicit choice.
  let privateChoice = null;
  function interruptPreferenceChanged() {
    if ((!link || link.private) && $("sessionSheet") && $("dialog").open) paintDialog();
  }
  // Refresh the status in place: replacing the dialog during focus drops the first click.
  let refreshRegistration=null;
  window.addEventListener("focus",()=>{
    if(!busy && canConfigure && tab==="agent" && dialogDeck===deck && $("dialog")?.open)refreshRegistration?.();
  });
  async function dialog(initialTab="agent") {
    const id=deck;
    if (!room || !id) return;
    const [result, setup]=await Promise.all([post("status",{include_recoverable:true}),api("/api/session/config",{details:true})]);
    if(id!==deck)return;
    update(result,id);
    candidates=result.recoverable||[];
    privateHosts=setup.privateHosts||[];
    config=setup.config;canConfigure=setup.canConfigure && !!window.chrome?.webview;guideExe=setup.guideExe;guideTickets=setup.guideTickets||{};setupMessage="";
    privateChoice=null;
    tab="agent";
    const parent=openDialog("连接模型");
    const tabs=nodes("div","","connection-tabs");
    tabs.setAttribute("role","group");
    tabs.setAttribute("aria-label","连接方式");
    const body=nodes("div");body.id="sessionSheet";
    function select(key) {
      tab=key;
      tabs.style.setProperty("--segment",key==="agent"?0:1);
      for(const el of tabs.children)el.setAttribute("aria-pressed",String(el.dataset.tab===key));
      body.replaceChildren();
      if(key==="agent")paintDialog();
      else configureAgent(body).catch(error=>{if(body.isConnected && tab==="api")body.textContent=error.message;});
    }
    for(const [key,label] of [["agent","连接 Agent 软件"],["api","连接 API"]]){
      const control=button(label,()=>select(key));control.dataset.tab=key;tabs.append(control);
    }
    parent.append(tabs,body);
    dialogDeck=id;select(initialTab==="api"?"api":"agent");
    $("dialog").addEventListener("close",()=>{dialogDeck="";},{once:true});
  }
  function action(name, handler, cls="outline") {
    const control=button(name,async()=>{
      if(busy)return;
      busy=true;control.disabled=true;
      try{await handler();}finally{busy=false;control.disabled=false;}
    },cls);
    return control;
  }
  async function connectPrivate(host,oldLink) {
    const id=deck, currentRoom=room;
    if(workerModel && workerDeck===id) {toast("请先断开当前 API 连接");return;}
    if(!window.confirm((oldLink ? "重新连接将新开会话，并继续处理未发送的排队留言。" : "将使用 "+host+" 在本机新开可页专用会话。")+
        "发送时会将留言和选定范围的文稿内容交给该客户端，使用其登录和额度。不会接管已有聊天。"))return;
    if(id!==deck || currentRoom!==room)return;
    await post("private",{host,link:oldLink});
    if(id!==deck || currentRoom!==room)return;
    setupMessage="";
    await refresh();
    paintDialog();
    await AgentActivity.sync();
  }
  function pairingControls(body) {
    const claudeHint=canConfigure
      ?"首次使用可登记本机用户级 MCP。已有可页工具时选「仅复制配对提示词」。"
      :"请在 Claude Code 本机会话中配对。首次使用可从「查看本机 MCP 配置」取得服务参数。";
    const hints={
      claude:claudeHint,
      codex:"连接原聊天后，答复保留在 Codex 和可页。先核对自动通知，不可用时由原聊天在线等候。"+(canConfigure?"点登记时仅为可页管理的 Codex 服务设置 11 分钟的工具超时，支持单次等候 10 分钟。":"")+"普通连接每次可等候 45 秒。",
      workbuddy:"首次或重新登记请先刷新并信任可页，再进入要配对的任务。若工具逐次请求授权，请核对后允许本次操作。发送留言时可页会短暂切换到已校验的 WorkBuddy 聊天，并在空白输入框中发送提醒。"
    };
    const tip=nodes("p",setupMessage || hints[software] || "把连接指令发给目标聊天。已有可页工具时可直接配对。","minor");
    tip.id="connectionHint";
    body.append(tip);
    if(link && code?.link===link.id && issuedHost===software) {
      body.append(nodes("p","等待配对 · 配对码 "+code.code+" · 有效至 "+new Date(code.expires*1000).toLocaleTimeString()));
      copyBox(body,pairingText(code,config,issuedHost),"连接指令");
    }
    const issuePrompt=async configure=>{
      const target=software,id=deck,currentRoom=room;
      const current=()=>id===deck && currentRoom===room && dialogDeck===id &&
        body.isConnected && tip.isConnected && $("dialog").open && tab==="agent" && software===target;
      if(configure){
        const key="keye.guide.pending."+target;
        try{
          tip.textContent="正在检查本机登记…";
          const initial=JSON.parse(await KeyeHosts.request(target,"inspect"));
          if(!current())return;
          const fresh=!["managed","external"].includes(initial.state);
          const result=await KeyeHosts.request(target);
          if((fresh && ["workbuddy","claude"].includes(target)) || result==="reload")
            localStorage.setItem(key,"1");
          if(!current())return;
          const registered=JSON.parse(await KeyeHosts.request(target,"inspect"));
          if(!["managed","external"].includes(registered.state))
            throw Error("尚未登记成功，请检查本机 MCP 配置。");
          if(!current())return;
          refreshRegistration?.();
          if(localStorage.getItem(key)){
            tip.textContent="请先按引导检查客户端。确认后会自动复制提示词，退出不会生成新配对码。";
            const prepared=await KeyeHosts.request(target,"prepare");
            if(!current())return;
            if(prepared!=="ready"){
              setupMessage="已退出引导，未生成新配对码。再次点「登记并复制配对提示词」可接着操作。";
              paintDialog();return;
            }
            localStorage.removeItem(key);
          }
        }catch(error){if(current()){setupMessage=error.message;paintDialog();}return;}
      }
      if(!current())return;
      const issued=await post("issue",{target:agentHosts[target].host,automatic:target==="codex",notify_host:target==="workbuddy"?"workbuddy":""});
      if(!current())return;
      code=issued;issuedHost=target;
      let copied=false;
      try{await copyPrompt(pairingText(code,config,target),target,current);copied=true;}catch{}
      if(!current())return;
      setupMessage=(copied?"已复制。":"已生成，可手动复制。")+(target==="claude"?"发到本机 Code 会话。配对及收发留言可能分别请求授权，逐次核对 classpage 和操作后选 Allow once（允许一次）。":target==="workbuddy"?"请发到服务就绪后打开的任务。旧任务没有新工具时，先新建任务再发送。":"发到目标聊天一次即可。")+" 看到「已绑定」即为成功。";
      await refresh();paintDialog();
    };
    const prepareHost=canConfigure;
    const promptLabel=prepareHost?"登记并复制配对提示词":link?"重新生成配对提示词":"复制配对提示词";
    body.append(action(promptLabel,()=>issuePrompt(prepareHost),"primary"));
    if(prepareHost)body.append(action("仅复制配对提示词",()=>issuePrompt(false)));
  }
  function paintDialog() {
    const body=$("sessionSheet");
    if (!body || dialogDeck!==deck || tab!=="agent")return;
    body.replaceChildren();
    refreshRegistration=null;
    let privateMode = false;
    if(link?.state==="bound") {
      body.append(nodes("h3","已绑定 · "+link.host+(link.label?" · "+link.label:"")),
        nodes("p",link.private ? (link.online ?
          (AgentActivity.interruptAllowed ? "可打断当前任务并优先处理新消息。" : "已在设置中关闭打断。") + "关闭可页后需要重新连接。" :
          "专用会话已离线。请确认本机客户端已登录，再重新连接。上次未完成的任务不会自动重发。") :
          "答复请在原聊天中阅读。可页保留预览和全文副本。","minor"));

      if(workerModel && workerDeck===deck){
        body.append(nodes("p","当前留言由 API 模型 "+workerModel+" 处理。","minor"),
          action("改由此会话处理",async()=>{
            await api("/api/agent",{enabled:false});workerModel="";workerDeck="";renderDock(true);paintDialog();
          }));
      }
      if(link.private) {
        if(!link.online)body.append(action("重新连接专用会话",()=>connectPrivate(link.host,link.id),"primary"));
      } else {
        const continuation=nodes("details");continuation.append(nodes("summary","在这条会话中取件"));
        if(link.thread)continuation.append(nodes("p","线程 "+link.thread,"minor"));
        copyBox(continuation,continuationText(),"接续提示词");
        const info=reception(),card=nodes("div","","receipt-card");
        card.append(nodes("strong",info.title),nodes("p",info.detail,"minor"));
        if(link.host==="Codex" && !link.wakeEnabled){
          if(link.delivery?.mode==="listening"){
            card.append(action("暂停在线接收",async()=>{
              await post("listen",{link:link.id,enabled:false});await refresh();
            }));
          }else if(needsPrompt(link.id)){
            addReceiptAction(card);
            if(canConfigure && link.delivery?.seconds!==600){
              card.append(action("登记并复制接收指令",async()=>{
                const id=link.id;
                try {await KeyeHosts.request("codex");}
                catch(error){toast(error.message);return;}
                if(id!==link?.id || !card.isConnected)return;
                await copyReceipt(id,true);
                await refresh();
              }),nodes("p","保留原绑定。登记仅将可页管理的 Codex 服务超时设为 11 分钟，支持单次等候 10 分钟。若仍为 45 秒，请在 Codex 中重载可页 MCP。","minor"));
            }
          }
        }
        body.append(card);
        body.append(continuation);
        if(link.host==="Codex" && link.thread && link.delivery?.mode!=="listening") {
          body.append(action(link.wakeEnabled?"停用空闲唤醒":"验证并启用 Codex 空闲唤醒",async()=>{
            await post("wake",{link_id:link.id,enabled:!link.wakeEnabled});await refresh();
          }));
          body.append(nodes("p",link.wakeEnabled?"已登记同线程提醒，忙碌时等待，送达以会话确认为准。":"可选。需要同一台机器上的 Codex 共享服务，仅提醒已验证的空闲线程。","minor"));
        }
        if(link.host==="WorkBuddy")body.append(action(link.wakeEnabled?"停用窗口投递":"验证并启用窗口投递",async()=>{
          await post("wake",{link_id:link.id,enabled:!link.wakeEnabled});await refresh();
        }));
        continuation.append(nodes("p",link.wakeEnabled ? "打断时会核对原会话和回合。无法确定时，请在客户端停止后回到可页确认。" :
          "在线等候或手动取件时，可页会先拦截旧任务的写入。请在客户端停止后回到可页确认。","minor"));
        if(!link.wakeEnabled && privateHosts.includes(link.host))continuation.append(nodes("p",
          "需要直接打断时，请在设置中允许打断，处理完待办并断开绑定后，勾选「新建可打断专用会话」。","minor"));
      }
      body.append(action("断开绑定",async()=>{
        if(!window.confirm("断开该聊天并取消尚未完成的定向留言？"))return;
        explicitDisconnect=true;
        try { await post("disconnect",{link:link.id});code=null;setupMessage="会话已断开，MCP 登记保留。";await refresh(); }
        finally { explicitDisconnect=false; }
      }));
    } else {
      if(moved){
        body.append(nodes("p","原绑定已在其他窗口变更。可重新配对，或将后续留言发送到此幻灯片的普通待办。","minor"));
        body.append(action("使用普通待办",()=>{moved=false;renderDock(true);paintDialog();}));
      }
      const host=nodes("select");
      host.setAttribute("aria-label","Agent 软件");
      for(const [id,{name}] of Object.entries(agentHosts)){
        const option=nodes("option",name);option.value=id;host.append(option);
      }
      host.value=software;host.onchange=()=>{software=host.value;setupMessage="";paintDialog();};
      body.append(nodes("h3","选择 Agent"),host);
      const selectedHost=agentHosts[software].host;
      if (!link && privateHosts.includes(selectedHost)) {
        const allowed=AgentActivity.interruptAllowed;
        privateMode=privateChoice ?? allowed;
        const option=nodes("label","","private-chat-option");
        const checkbox=nodes("input");
        checkbox.id="privateChat";
        checkbox.type="checkbox";
        checkbox.checked=privateMode;
        checkbox.setAttribute("aria-describedby","connectionHint");
        checkbox.onchange=()=>{
          privateChoice=checkbox.checked;
          setupMessage="";
          paintDialog();
          $("privateChat")?.focus({preventScroll:true});
        };
        option.append(checkbox,allowed ? "新建可打断专用会话" : "新建专用会话");
        body.append(option);
      }
      if (privateMode) {
        const tip=nodes("p","使用 "+selectedHost+" 的账号和额度。答复仅在可页显示，取消勾选可连接原聊天。"+
          (AgentActivity.interruptAllowed ? "" : "打断功能已在设置中关闭。"),"minor");
        tip.id="connectionHint";
        if(setupMessage)body.append(nodes("p",setupMessage,"minor"));
        body.append(tip,action("连接",()=>connectPrivate(selectedHost),"primary"));
      } else {
        pairingControls(body);
      }
      if(link)body.append(action("取消配对",async()=>{
        await post("disconnect",{link:link.id});code=null;setupMessage="配对已取消，旧提示词已失效。";await refresh();paintDialog();
      }));
      if(!link && candidates.length) {
        const group=section(body,"接回此幻灯片的既有会话");
        for(const c of candidates)group.append(action("接回 "+(c.label||c.host),async()=>{
          if(!window.confirm("将此绑定和它的留言接到当前对话框？原窗口将停止接收。"))return;
          await post("recover",{link:c.id});candidates=[];await refresh();
        }));
      }
    }
    // Private clients are managed directly, without pairing or MCP setup.
    if (privateMode) return;
    body.append(action("新手引导",async()=>{
      const host=link?.state==="bound"?Object.keys(agentHosts).find(id=>agentHosts[id].host===link.host)||software:software;
      if(guideExe && window.chrome?.webview){
        window.chrome.webview.postMessage("connection-guide:"+host);
      }
      else window.open("/agent-guide.html#"+host,"_blank","noopener,width=480,height=440");
    }));
    const selected=link?.state==="bound"?Object.keys(agentHosts).find(k=>agentHosts[k].host===link.host):software;
    if(canConfigure && selected){
      const label=nodes("p","正在读取服务登记…","minor");
      body.append(label);
      let remove;
      refreshRegistration=async()=>{
        const state=await KeyeHosts.inspect(selected,label,()=>{
          if(remove?.isConnected)return;
          remove=action("断开 MCP",async()=>{
            explicitDisconnect=true;
            try{
              const result=await KeyeHosts.disconnect(selected);
              if(issuedHost===selected)code=null;
              candidates=(await post("status",{include_recoverable:true})).recoverable||[];
              await refresh();setupMessage=result;paintDialog();toast(result);
            }catch(e){toast(e.message);}
            finally{explicitDisconnect=false;}
          });
          label.after(remove);
        });
        if(state && !state.managed)remove?.remove();
      };
      refreshRegistration();
    }
    const info=nodes("details");info.append(nodes("summary","查看本机 MCP 配置"));
    if(candidates.length){
      const group=section(body,"其他已连接会话");
      for(const c of candidates){
        const row=nodes("div");row.append(nodes("span",c.host+" · "+(c.label||"未命名会话")));
        row.append(action("断开",async()=>{
          if(!window.confirm("断开该会话并取消它尚未处理的留言？"))return;
          await api("/api/session/disconnect-saved",{deck,link:c.id});
          candidates=(await post("status",{include_recoverable:true})).recoverable||[];paintDialog();
        }));group.append(row);
      }
    }
    info.ontoggle=async()=>{
      if(!info.open || info.children.length>1)return;
      try{
        const result=await api("/api/session/config",{});
        const {command,args}=result.mcpServers.classpage;
        copyBox(info,JSON.stringify(result,null,2),"MCP 配置");
        copyBox(info,"[mcp_servers.classpage]\ncommand = "+JSON.stringify(command)+"\nargs = "+JSON.stringify(args),"Codex TOML 配置");
      }
      catch(e){toast(e.message);}
    };
    body.append(info);
  }
  return {enter,send,refresh,pollQuery,update,describe,dialog,interruptPreferenceChanged,labels,paintStatus,needsPrompt,manualSend,manualTask,addReceiptAction,
    get room(){return room},get marker(){return marker},get history(){return history},get bound(){return link?.state==="bound"},
    get pending(){return link?.state==="pairing"},get ready(){return ready}};
})();
