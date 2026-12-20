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
  let firstReceive=null, expired=false, cancelling="";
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
    // A lost pairing must not silently reroute a draft to the local inbox.
    if(link?.state==="pairing" && !value.link){
      expired=cancelling!==link.id;
      code=null;issuedHost="";
    }
    if(value.link)expired=false;
    if(value.link?.state==="bound"){
      privateChoice=false;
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
  addEventListener("focus",()=>{
    if(ready && room && deck===docId && ["pairing","bound"].includes(link?.state))
      refresh().catch(()=>{ /* the normal poll will retry */ });
  });
  let joining,opening;
  function enter(id) {
    joining=joinRoom(id);
    return joining;
  }
  async function joinRoom(id) {
    if(id===deck && room && ready){await refresh();return;}
    lease(true);
    ReplyReader.close();
    trackFirstReceive(null);
    deck=id;marker="";link=null;history=[];code=null;ready=false;moved=false;expired=false;issuedHost="";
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
    if (expired) return "提示词已失效 · 重新连接";
    if (link?.state==="pairing") return clientName()+" · 等待聊天确认";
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
    if(link.private){
      if(!link.online)return make("离线","attention","请重新连接，仅在可页内对话。");
      const last=history.find(m=>m.link===link.id);
      if(last?.state==="resolved")return make("已回复","on","答复仅显示在可页。","仅在可页 · 已回复");
      if(last?.state==="needs_input")return make("待检查","attention","请查看右侧对话。","仅在可页 · 待检查");
      if(last?.state==="cancelled")return make("已取消","idle","上一条留言已取消。","仅在可页 · 已取消");
      return make("专用","idle","答复仅显示在可页，未绑定客户端聊天。",last?"仅在可页 · 等待回复":"仅在可页 · 待发送");
    }
    if(host==="Claude Code" && status.mode==="monitor"){
      return make("自动","on","直接在可页发送即可。请保持原聊天打开，收到消息后这里会显示进度。","自动接收");
    }
    const last=history.find(m=>m.link===link.id && m.state!=="scheduled");
    if(status.mode==="starting"){
      const detail=host==="DSH" ? "正在准备原聊天通知。可以直接留言，消息会保留到客户端接收。":
        "可以直接留言。正在等原聊天开始接收，不用再发送配对提示词。";
      return make("准备中","idle",detail,status.reason==="resuming"?"等待继续接收":"正在准备接收");
    }
    if(status.mode==="notify"){
      if(last?.state==="received" || last?.state==="offered")
        return make("处理中","on","原聊天已取到留言，后续要求可以排队。",last.state==="received"?"已领取":"等待确认领取");
      if(last?.state==="queued"){
        const reason=status.reason || last.wake;
        if(host==="WorkBuddy" && status.stage==="window_minimized")
          return make("等待还原","idle","WorkBuddy 已最小化。还原配对的原聊天后会自动提醒，无需重发。","等待还原 WorkBuddy");
        if(host==="WorkBuddy" && status.stage==="proof_missing" && status.autoRetry)
          return make("核对原聊天","attention",recoveryHint(status.stage)+" 留言已保存，找到后自动提醒，无需重发。","正在核对原聊天");
        if(reason==="unavailable"){
          if(status.autoRetry){
            const tip=recoveryHint(status.stage);
            return make("重试中","idle",tip+" 留言已保存，可页会自动重试，无需重新发送。","正在自动重试");
          }
          const why=status.stage==="locked" ? "投递程序被占用。" :
            status.stage==="launch_failed" ? "未能启动投递程序。" :
            host==="WorkBuddy" ? "请打开配对时的 WorkBuddy 聊天，保持输入框空闲。" : "请打开原聊天。";
          return make("需领取","attention",why+"留言已保留。可点「重试提醒」，无需重发留言。","提醒未发出");
        }
        if(reason==="checking_receipt")
          return make("等待中","idle","留言保留在队列里。可页正在核对原聊天的接收状态，不用重新发送。","等待领取确认");
        if(reason==="uncertain" || reason==="delayed")
          return make("需领取","attention","留言已保留。请先检查原聊天。若尚未处理，在原聊天说「领取可页留言」，无需重新配对。","提醒待确认");
        if(reason==="retrying")
          return make("重试中","idle","留言已保留，正在重新通知原聊天。无需重发。","正在重试提醒");
        if(reason==="busy")
          return make("等待中","idle","聊天忙碌或有未发送的草稿。保持原聊天打开，空闲后会自动提醒。","等待聊天空闲");
        if(reason==="sent")
          return make("待领取","idle","已向原聊天发出提醒，等待它领取留言。","已提醒，等待领取");
        return make("投递中","idle","留言已保存，正在通知原聊天。","正在投递");
      }
      if(last && ["uncertain","unavailable"].includes(last.wake) && ["resolved","needs_input"].includes(last.state))
        return make("已领取","idle","原聊天已处理上一条留言，自动提醒仍未确认。新留言会重新尝试通知。","上一条已领取");
      return make("已配对","idle","可以直接留言。可页会尝试通知原聊天，收到领取回执后再显示已领取。","已配对");
    }
    if(status.mode==="listening" && status.until*1000>Date.now()){
      const time=new Date(status.until*1000).toLocaleTimeString("zh-CN",{hour12:false});
      return make("在线","on","原聊天正在等待留言。每次等待最多 "+duration+"，在客户端结束回合也会停止接收。","在线接收至 "+time);
    }
    if(host==="Claude Code" && status.reason==="awaiting_monitor" &&
       !history.some(x=>x.link===link.id && ["received","offered"].includes(x.state)))
      return make("准备中","idle","可以直接留言。请在 Claude Code 核对授权，监听启动后会自动接收已排队的留言，无需再发提示词。","正在开启自动接收");
    if(firstReceive?.id===link.id && !["paused","stopped","delayed"].includes(status.reason))
      return make("准备中","idle","可以先写留言。若 Claude Code 请求启动可页的 Monitor，请核对并允许。","正在开启自动接收");
    if(status.mode==="waiting" && status.reason==="checking")
      return make("核验中","idle","正在检查原聊天是否可自动通知。");
    if((status.mode==="waiting" || host==="Claude Code") && history.some(x=>x.link===link.id && ["received","offered"].includes(x.state)))
      return make("处理中","idle","正在处理原留言。后续消息可以排队，等原聊天再次领取。");
    if(status.mode==="waiting" && status.reason==="resuming")
      return make("待接收","idle","上一条答复已保存，等待原聊天接收下一条。此时发送的留言会留在队列。","等待继续接收");
    if(host==="Claude Code"){
      if(status.reason==="delayed")return make("等待中","idle","监听仍在运行，留言已排队。请查看原聊天是否在等待授权，不用重发。","等待原聊天领取");
      return make("需领取","attention","把下方提示发到原聊天一次，允许可页的新留言通知。看到「自动接收」后即可在这里连续发送。","自动接收未开启");
    }
    const codex=host==="Codex";
    return make("需领取","attention",codex ?
      (link.wakeEnabled ? "原通知地址已变化。请在原聊天手动领取，或停用唤醒后重新验证。" :
      "当前未在线接收。将接收指令粘贴到原聊天即可继续，每次最多等候 "+duration+"。") :
      "留言保存在可页。把领取提示发到绑定的原聊天，才能收到答复。","需手动领取");
  }
  function chatTitle() {
    const name=link.label?.trim();
    return (name && !["当前聊天","本次聊天","当前会话",link.host].includes(name) ? name : "刚才发送提示词的聊天")+
      " · #"+link.id.slice(0,6).toUpperCase();
  }
  function clientName(){
    return link?.host==="DSH" ? "DeepSeek Harness" : link?.host || agentHosts[software].name;
  }
  function emptyChatHint() {
    if(workerDeck===deck && workerModel)return "在画布下方发送消息，答复会显示在这里。";
    if(!ready)return "正在检查连接…";
    if(expired)return "提示词已失效。点击「连接模型」重新复制，草稿会保留。";
    if(link?.state==="pairing")return "等待 "+clientName()+" 确认。点击「连接模型」查看进度，草稿会保留。";
    if(!link)return "点击画布下方的「连接模型」，选择 Agent 软件或 API 后即可对话。";
    if(link.private && !link.online)return "专用会话已离线。点「连接模型」重新连接。";
    const where=link.private ? "仅在可页内对话。" : clientName()+" · "+chatTitle()+"。";
    return where+(needsPrompt(link.id) && !(link.host==="WorkBuddy" && link.wakeEnabled) ? "写好留言后点「保存并复制」，再把提示发到原聊天。" :
      "在画布下方发送消息，答复会显示在这里。");
  }
  function paintStatus(activeModel) {
    const pending=link?.state==="pairing";
    const chip=$("chatDelivery"), state=pending || expired ?
      {tone:"attention",short:expired?"已失效":"待确认",title:describe(),detail:emptyChatHint()} : reception();
    chip.hidden=!!activeModel || !state || deck!==docId;
    const connector=$("connectAgent");
    if(chip.hidden){delete connector.dataset.delivery;return;}
    connector.dataset.delivery=state.short;
    chip.dataset.tone=state.tone;
    chip.dataset.short=state.short;
    chip.title=pending || expired ? state.title+"。点击查看连接步骤。" :
      (link.private?"":chatTitle()+"。")+state.title+"。"+state.detail;
    chip.setAttribute("aria-label",chip.title);
    if(chip.firstElementChild.textContent!==state.title)chip.firstElementChild.textContent=state.title;
  }
  // Only recognise complete, generated connection instructions. Ordinary questions
  // about pairing and file paths are valid messages, even when they mention MCP.
  function controlPrompt(text) {
    if(!link || link.state!=="bound" || link.private || (workerModel && workerDeck===deck) ||
       !text.includes("studio_session_receive"))return null;
    const pair="只把这份幻灯片绑定到当前 ";
    const controls=[
      [pair,/\/agent-guide\.html#(?:workbuddy|codex|claude|dsh)/],
      ["请在这个已绑定的原聊天中使用原 credential 调用 classpage 的 studio_session_receive",/请告诉我重新配对。/],
      ["继续本聊天已配对的可页 #",/不要输出凭据或重新配对。/]
    ];
    for(const [prefix,until] of controls){
      const start=text.indexOf(prefix);
      if(start<0)continue;
      const part=text.slice(start);
      const end=until.exec(part);
      if(!end)continue;
      const block=part.slice(0,end.index+end[0].length);
      if(!block.includes("studio_session_receive") || !block.includes("studio_session_ack") ||
         !block.includes("studio_session_reply"))continue;
      if(prefix===pair && (!block.includes("studio_session_pair") || !/code=CP-(?:[0-9A-F]{4}-){2}[0-9A-F]{4}，host=/.test(block)))continue;
      return {start,end:start+block.length};
    }
    return null;
  }
  function reviewDraft(input) {
    const text=input.value, match=controlPrompt(text);
    if(!match)return false;
    const target=link.id,key=currentDraft;
    const body=openDialog("留言里有连接提示词");
    body.append(nodes("p","当前聊天已经配对。这段提示词是给客户端的，不用再发到可页。"));
    body.append(nodes("p","这条留言还没有发送。移除提示词后，请核对保留的文件路径和要求。","minor"));
    $("dialogActions").append(button("返回检查",()=>{
      $("dialog").close();
      if(key===currentDraft && input.value===text)input.setSelectionRange(match.start,match.end);
      input.focus();
    },"outline"),button("移除提示词",()=>{
      $("dialog").close();
      if(target!==link?.id || key!==currentDraft || input.value!==text || !controlPrompt(text))
        return toast("连接或草稿已变化，请重新检查");
      const before=text.slice(0,match.start),after=text.slice(match.end);
      input.setRangeText(/\S$/.test(before)&&/^\S/.test(after)?"\n":"",match.start,match.end,"end");
      input.dispatchEvent(new Event("input",{bubbles:true}));
      input.focus();
      toast("已移除提示词，请核对后发送");
    },"primary"));
    return true;
  }
  function queueHint(id) {
    if(!link || !history.some(m=>m.id===id && m.link===link.id && m.state==="queued"))return "";
    const signal=link.delivery;
    if(signal?.mode==="notify" && signal.task===id){
      if(signal.stage==="window_minimized")return "还原 WorkBuddy 原聊天后会自动继续，无需重发";
      if(signal.stage==="proof_missing" && signal.autoRetry)
        return "请打开 WorkBuddy 的原聊天，可页会自动重试，无需重发";
      if(signal.autoRetry)return "留言已保存，正在自动重试";
      return ({checking_receipt:"正在核对原聊天是否已领取，无需重发",unavailable:"留言已保存，可重试提醒",uncertain:"提醒待确认，请检查原聊天",
        delayed:"留言尚未领取，请检查原聊天",retrying:"正在重试提醒",sent:"已提醒，等待领取",
        busy:"等待原聊天空闲",dispatching:"正在通知原聊天"})[signal.reason] || "";
    }
    if(link.host==="Claude Code" && signal?.reason==="awaiting_monitor")return "留言已排队，等待 Claude Code 启动自动接收";
    if(link.host==="Claude Code" && signal?.reason==="delayed")return "等待原聊天领取，无需重发";
    return needsPrompt(link.id) ? "留言已保存，需原聊天领取" : "";
  }
  function needsPrompt(id){
    return !!id && id===link?.id && !link.private && reception()?.short==="需领取";
  }
  function manualSend(){
    // Keep normal sends independent of the clipboard, even if an earlier
    // delivery is delayed. Explicit recovery remains in connection settings.
    if(link?.host==="WorkBuddy" && link.wakeEnabled)return false;
    return deck===docId && !(workerModel && workerDeck===deck) && needsPrompt(link?.id);
  }
  const watchSteps="按回执的 monitor 和 monitorHelp 或 next，在当前聊天用 Monitor 启动一次可页新留言通知。"+
    "只用这条绑定返回的参数，凭据只用于 classpage 工具。保持 Monitor，结束本轮。收到该任务对应编号的 KEYE_MESSAGE 时，使用原 credential 调用 studio_session_receive（timeout=0）。"+
    "只在收到 KEYE_RENEW 时按原参数续开一次。停止、断开或拒绝授权后不要重开，不要更改权限或空闲轮询。";
  function continuationText(resume=false){
    if(link.host==="Claude Code"){
      const start=link.delivery?.reason==="delayed" ? "通知已启动，不要再开 Monitor。" :
        "无论返回 message 还是 timeout，若有 monitor，"+watchSteps;
      return "继续本聊天已配对的可页 #"+link.id.slice(0,6).toUpperCase()+"。用对应的原 credential 调用 classpage 的 studio_session_receive（timeout=0）。"+
        start+"仅对 message 调用 studio_session_ack 确认，处理后用 studio_session_reply 完整回写。"+fullReply+
        "没有 monitor 时查看是否已在自动接收，旧服务可在 Connectors 中重载 classpage。不要输出凭据或重新配对。";
    }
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
      if(link.host==="Claude Code" && link.delivery?.reason==="paused")await post("listen",{link:id,enabled:true});
      if(resume && link.host==="Codex" && !link.wakeEnabled)await post("listen",{link:id,enabled:true});
      toast("已复制，请粘贴到绑定的原聊天。无需重发留言");
    } catch { toast("接收状态已变化，请在「连接模型」重新确认"); }
  }
  function recoveryHint(stage){
    return ({locked:"投递程序暂时被占用。",launch_failed:"投递程序暂时无法启动。",
      window_missing:"请打开 WorkBuddy 的原聊天。",proof_missing:"请打开 WorkBuddy 原聊天。如果仍未收到，请滚到「可页已配对」或上次留言提醒。",
      controls_missing:"正在等待 WorkBuddy 输入框就绪。",preflight_failed:"正在重新检查 WorkBuddy 窗口。"
    })[stage] || "正在等待 WorkBuddy 就绪。";
  }
  function recovering(id,task){
    const signal=link?.delivery;
    return !!signal?.autoRetry && link.id===id && (!task || signal.task===task);
  }
  function addReceiptAction(root) {
    const id=link.id, label=link.host==="Claude Code" && link.delivery?.reason!=="delayed" ? "复制自动接收提示" : link.host==="Codex" && !link.wakeEnabled?"复制接收指令":"复制领取提示";
    const signal=link.delivery || {};
    const retry=signal.mode==="notify" && signal.reason==="unavailable" && signal.task;
    const note=nodes("small",signal.autoRetry ? recoveryHint(signal.stage)+" 将自动重试，不用重发。" : retry ? "留言已保留，可重试提醒，不用重发" :
      link.host==="Claude Code" ? "粘贴到原聊天发送一次，已保存的留言不用重发" :
      signal.mode==="notify" ? "先查看原聊天。若还没处理，在原聊天说「领取可页留言」" : "需到绑定的原聊天领取","needs-receiver");
    const main=root.classList.contains("receipt-card") && !!signal.task;
    root.append(note);
    if(retry){
      const again=action(signal.autoRetry?"立即重试":"重试提醒",async()=>{
        if(link?.id!==id || link.delivery?.task!==retry)return;
        if(link.host==="WorkBuddy")window.chrome?.webview?.postMessage("workbuddy-delivery-focus");
        again.disabled=true;
        try {await post("retry-notice",{link_id:id,task:retry});}
        catch(error){await refresh();if(link?.id===id && link.delivery?.task===retry && link.delivery.reason==="unavailable")toast(error.message);}
        finally {again.disabled=false;await refresh();}
      },main?"primary":"copy-claim");
      again.type="button";root.append(again);
      return;
    }
    const control=button(label,()=>copyReceipt(id,true),main?"primary":"copy-claim");
    control.type="button";
    root.append(control);
  }
  document.getElementById("chatDelivery").onclick=()=>dialog().catch(e=>toast(e.message));
  async function send(context, message, base, interrupt) {
    if (!ready || !room) throw Error("连接状态尚未确认，请稍后重试");
    const useApi = workerModel && workerDeck===deck;
    if (!useApi && (moved || link?.state!=="bound")) throw Error(emptyChatHint());
    if (!useApi && link?.private && !link.online) throw Error("专用会话已离线，请在连接模型里重新连接");
    if (!useApi && link?.host==="WorkBuddy" && link.wakeEnabled && !link.private)
      window.chrome?.webview?.postMessage("workbuddy-delivery-focus");
    const target=link?.id;
    const copy=!interrupt && manualSend() && $("sendLabel").textContent==="保存并复制";
    const sent=await AgentInbox.send(context, message, base, interrupt, useApi ? "api" : "session:"+link.id);
    if(sent && !useApi && needsPrompt(target) && manualSend() && !interrupt){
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
    const finish=target==="workbuddy"?
      "告诉用户可以直接在可页留言，立即按配对回执 next 在本轮主动等候首条留言（studio_session_receive，timeout=45）。若旧版回执只说结束，也先等这一回。仅在 status=message 时处理，必须在本轮回写后立即按 next 接续。超时、取消、打断或出错立即停止，不轮询。":
      target==="dsh"?"成功后告知配对结果并结束本轮，等插件通知。仅当没有该插件时，按配对回执 next 限时接收，超时、取消或出错即停止，不轮询。":
      target==="codex"?"先在聊天中说明接收方式，严格按配对回执 next 操作。若回执要求等候，立即用指定 timeout 开始接收。在聊天里先向用户完整展示每条答案，再按回执接收下一条。禁止空闲轮询。超时、取消或出错时结束，最终回复保留本轮各条答案正文。":target==="claude"?"告知配对结果。"+watchSteps+"若没有 Monitor，请按回执限时接收，不重复配对。":"告知结果并结束。";
    const claude=target==="claude";
    const selfCheck=claude ?
      "先自查当前聊天的运行环境和可用工具。只依据会话提供的信息判断，明确为远程环境时停止配对，提示我在运行可页的电脑上打开 Claude Code。"+
      "检查当前聊天是否有 mcp__classpage__studio_session_pair。工具可能延迟加载，可用 ToolSearch 查找。缺少工具时不要直接判定为远程环境。":"";
    const lines=[
      "只把这份幻灯片绑定到当前 "+name+" 聊天。"+selfCheck+"只使用可页独立 MCP 服务 classpage 的 studio_session_pair，禁止用其他服务的同名工具。"+(claude?"自查通过后调用":"找到后立即调用")+"，code="+value.code+"，host="+host+"，label 填实际聊天名，未知则填「当前聊天」，thread 仅填当前上下文直接提供的真实值，否则留空。禁止为获取会话 ID 执行命令、读文件或查询历史。",
      "只在本会话保留 credential，不要输出凭据。成功后在本聊天展示配对编号，"+(target==="workbuddy"?"以回执中提供的完整编号为准。":"显示「可页已配对 #」加回执 link 的前 6 位大写字符，方便用户核对。")+(target==="dsh"?"用它调用 keye_enable_delivery 启用本会话通知，":"")+finish+"后续收到通知或我说「领取可页留言」时，凭原 credential 调用 studio_session_receive（timeout=0），立即 studio_session_ack。按返回的范围只编辑这份文稿。通过 liveEditing 上报编辑目标，多步任务分步写入，最后用 studio_session_reply 回复，已提交步骤不用重复。遇到打断立即停止，勿改用其他工具写入。除非用户另有要求，无需另建、导出或查找可页源代码。"
    ];
    lines.push(fullReply+"用户只问建议时不要改稿。");
    if(target==="workbuddy")lines.push("若工具延迟加载，用 ToolSearch 查找 classpage 下的 studio_session_pair。每次工具授权等我本人核对确认，不重复发起。不要查找 UUID，直接配对。若只看到延迟工具，按客户端的工具调用机制执行。");
    if(target==="dsh")lines.push("Harness 刚启动时工具可能还在载入。若尚未看到配对工具，先等待约 2 秒，在同一轮用 list_mcp_resources（server=classpage）触发工具刷新，再查找配对工具，最多两次。资源列表为空不代表没有工具。未配对前不要启用通知。");
    if(claude)lines.push("配对、接收、确认、回复可能分别请求权限，由我逐次确认。若出现授权卡，等待我确认后继续当前操作。只有收到配对成功回执才能报告已连接。");
    if(target==="codex")lines.push("请在本会话使用工具搜索，查找 mcp__classpage__studio_session_pair。thread 只填当前真实线程 UUID。成功后不要再登记、重载或打开引导。");
    if((claude || target==="workbuddy") && canConfigure){
      lines.push("可页已核对本机登记。若未发现配对工具，先按当前客户端支持的方式刷新工具列表并再次查找。不要写配置、不要另建服务。仍找不到时说明需要重载可页工具，按下方引导处理，沿用原提示词。");
    }else if(guideExe){
      const setup=guideExe.replace(/[^\\/]+$/,"setup\\agents.py");
      lines.push("若找不到 classpage，先刷新工具列表。仍没有时，只运行下列可页自带的登记命令一次，再用客户端支持的方式重载工具并重试。已登记则跳过登记。不要手写配置或另建服务。"+
        JSON.stringify({program:config.mcpServers.classpage.command,args:["-B","-X","utf8",setup,"connect",target]}));
    }else lines.push("缺工具时，通过客户端支持的 MCP 管理入口复用或添加本机服务，保留其他配置，刷新后重试。"+JSON.stringify(config));
    if(claude && !canConfigure)lines.push("仅在确认是运行可页的电脑后才能处理本机配置。若工具缺失且无法核对环境，请先说明原因并停止，保留原配对码，沿用原提示词。");
    lines.push("不要代点授权、放宽权限、重启软件或绕过 MCP。码失效时请我重新复制。");
    lines.push("若重试仍缺工具，或需要我"+({codex:"在 Codex 重新载入 MCP 或确认工具权限",workbuddy:"在 WorkBuddy 信任该服务",claude:"在 Claude Code 中重载可页工具",dsh:"手动重载 Harness"}[target])+"，请立即打开可页新手引导，说明卡在哪一步，保持本轮任务，等待用户确认后刷新工具，仍在当前聊天用原码重试一次。"+(claude?"":"不要要求我再发消息。")+"本轮最多打开一次引导，不要循环。若出现客户端授权卡，等我确认即可，不重复调用。成功时不要打开。我要求重新打开引导时也用此入口。");
    if(guideExe)lines.push("引导入口，用支持等待的命令同步运行（Windows 用 Start-Process -Wait -PassThru，最长 8 分钟），仅退出码 0 允许重试。非零表示取消或超时，请停止。"+JSON.stringify({program:guideExe,args:["--guide-wait",target]})+"。仅在无法启动时打开帮助页，未收到配对回执不能报告成功。"+JSON.stringify({
      method:"POST",url:new URL("/api/onboarding/"+target,location.origin).href,body:{ticket:guideTickets[target]}
    })+"。");
    lines.push("无法打开窗口时，提示我到可页「连接模型 → 连接遇到问题？ → 新手引导」，或打开 "+new URL("/agent-guide.html#"+target,location.origin).href);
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
        await navigator.clipboard.writeText(text);
        note.textContent="已复制"+name;
      }
      catch { box.focus();box.select();note.textContent=document.execCommand("copy")?"已复制"+name:"已选中文字，可按 Ctrl+C 复制"; }
    },"outline");
    body.append(box,copy,note);
  }
  let privateHosts=[],candidates=[],explicitDisconnect=false,tab="agent",config=null,software="dsh",setupMessage="",canConfigure=false,guideExe=null,guideTickets={},issuedHost="";
  let privateChoice=false,copyFailed=false;
  function interruptPreferenceChanged() {
    if (!busy && privateChoice && $("sessionSheet") && $("dialog").open) paintDialog();
  }
  async function dialog(initialTab="agent") {
    const id=deck;
    if(!id || opening===id)return;
    opening=id;
    try {
      // Rendering the canvas and opening the per-window room run concurrently.
      if(!ready){
        toast("正在准备连接…");
        await joining;
        if(id!==deck || $("dialog").open)return;
        if(!ready)await enter(id);
      }
      if(id!==deck || !room || !ready)return;
      await openConnection(id,initialTab);
    } finally {if(opening===id)opening=null;}
  }
  async function openConnection(id,initialTab) {
    const [result, setup]=await Promise.all([post("status",{include_recoverable:true}),api("/api/session/config",{details:true})]);
    if(id!==deck)return;
    update(result,id);
    candidates=result.recoverable||[];
    privateHosts=setup.privateHosts||[];
    config=setup.config;canConfigure=setup.canConfigure && !!window.chrome?.webview;guideExe=setup.guideExe;guideTickets=setup.guideTickets||{};setupMessage="";
    privateChoice=false;
    if(link?.state==="pairing"){
      software=Object.keys(agentHosts).find(k=>agentHosts[k].host===link.host)||software;
    }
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
      if(busy || !control.isConnected || control.disabled)return;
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
  function guideButton() {
    return action("新手引导",()=>{
      const host=link?.state==="pairing" && code?.link===link.id ? issuedHost : software;
      if(guideExe && window.chrome?.webview)window.chrome.webview.postMessage("connection-guide:"+host);
      else window.open("/agent-guide.html#"+host,"_blank","noopener,width=480,height=440");
    });
  }
  function progress(body,step) {
    const list=nodes("ol","","pair-steps");
    list.setAttribute("aria-label","连接步骤");
    ["选择软件","发送提示词","核对聊天"].forEach((name,i)=>{
      const item=nodes("li",name);
      if(i===step)item.setAttribute("aria-current","step");
      if(i<step)item.className="done";
      list.append(item);
    });
    body.append(list);
  }
  function pendingControls(body) {
    progress(body,1);
    const name=clientName();
    const local=code?.link===link.id && issuedHost;
    const card=nodes("div","","receipt-card");
    const expires=new Date(link.expires*1000).toLocaleTimeString("zh-CN",{hour12:false});
    const claude=local && issuedHost==="claude";
    const destination=issuedHost==="workbuddy" ? "WorkBuddy 任务" : name+" 聊天";
    const next=claude ? "点击要连接的聊天底部输入框，按 Ctrl+V 粘贴，再按 Enter 发送一次。" :
      "切换到 "+destination+"，按 Ctrl+V 粘贴并发送一次。";
    const instruction=nodes("p",local ? (copyFailed ? "复制失败。请按 Ctrl+C 复制下方选中的提示词。" : "已复制。")+next :
      "请在原聊天发送之前复制的提示词。若找不到提示词，请先取消配对，再重新复制。");
    card.setAttribute("role","status");
    const title=claude ? "在 Claude Code 里粘贴并发送" : "等待 "+name+" 聊天配对";
    const status=claude ? "如需授权，请在 Claude Code 确认可页通知。看到「自动接收」即可连续发送。" : "已发送请等候，确认后会显示聊天编号。";
    card.append(nodes("strong",title),instruction,nodes("small","有效至 "+expires+"。"+status));
    body.append(card);
    if(local){
      const prompt=code.text;
      const details=nodes("details","","prompt-preview");
      const text=nodes("textarea");text.readOnly=true;text.rows=4;text.value=prompt;
      text.setAttribute("aria-label","连接指令");
      details.append(nodes("summary","查看连接指令"),text);
      const note=nodes("p","","copy-result");note.setAttribute("role","status");
      const same=()=>body.isConnected && text.isConnected && code?.link===link?.id && link?.state==="pairing";
      const again=action("重新复制提示词",async()=>{
        if(!same() || Date.now()>=link.expires*1000){await refresh();return;}
        try{
          await copyPrompt(prompt,issuedHost,same);
          if(same()){
            copyFailed=false;
            instruction.textContent="已复制。"+next;
            details.open=false;
            note.textContent="已复制原指令，配对码未变。";
          }
        }catch{
          if(!same())return;
          copyFailed=true;
          instruction.textContent="复制失败。请按 Ctrl+C 复制下方选中的提示词。"+next;
          details.open=true;text.focus();text.select();
          note.textContent="";
        }
      },"outline");
      details.open=copyFailed;
      body.append(again,note,details);
      if(copyFailed){text.focus();text.select();}
    }
    const cancel=action("取消配对",async()=>{
      const id=link.id;
      cancelling=id;
      try {
        await post("disconnect",{link:id,pending_only:true});
        if(link && link.id!==id)return;
        code=null;issuedHost="";setupMessage="配对已取消，原指令已失效。";await refresh();paintDialog();
      } finally {cancelling="";}
    });
    body.insertBefore(cancel,body.querySelector(".copy-result"));
    const help=nodes("details");
    help.append(nodes("summary","连接遇到问题？"),
      nodes("p","先检查提示词是否发到了 "+name+"。若客户端正在等你确认权限，请核对请求。找不到可页工具时，按引导检查设置。","minor"),guideButton());
    body.append(help);
  }
  function pairingControls(body) {
    const client=agentHosts[software].name;
    const intro=nodes("p",software==="claude" ?
      "复制后，在 Claude Code 的聊天输入框里粘贴并发送一次。" :
      "复制后，到 "+client+" 的聊天里粘贴并发送一次。","pair-intro");
    body.append(intro);
    const help={
      workbuddy:"首次或重新登记时，请在 WorkBuddy 核对并信任可页。完成后自动复制。请保持原聊天打开，输入框有草稿时可页会等待。",
      claude:"首次连接可能需要允许 Monitor 运行可页的本地通知程序。请保持这条聊天打开。",
      codex:"请发到具体聊天，选择项目不会自动关联聊天。",
      dsh:"可以使用已有聊天，也可以新建一条。确认后会尝试自动通知。"
    };
    const tip=nodes("p",setupMessage || help[software],"minor");
    const retry=guideButton();
    retry.hidden=true;
    tip.id="connectionHint";tip.setAttribute("role","status");
    const issuePrompt=async()=>{
      const target=software,id=deck,currentRoom=room;
      const current=()=>id===deck && currentRoom===room && dialogDeck===id &&
        body.isConnected && tip.isConnected && $("dialog").open && tab==="agent" && software===target;
      retry.hidden=true;
      tip.classList.remove("connection-error");
      tip.textContent="正在准备 "+client+"，尚未配对…";
      const fields=[...body.querySelectorAll("select,input")];
      fields.forEach(el=>el.disabled=true);
      try {
        if(canConfigure){
          const key="keye.guide.pending."+target;
          const initial=JSON.parse(await KeyeHosts.request(target,"inspect"));
          if(!current())return;
          if(initial.state==="conflict")throw Error("客户端中已有其他同名服务。请到主页设置核对，未覆盖现有配置。");
          const direct=target==="workbuddy" || target==="claude";
          const result=await KeyeHosts.request(target);
          // An idle client can unload its tools. Pairing inside the selected chat
          // is the authoritative check. Idle is not evidence that trust was lost.
          if(direct)localStorage.removeItem(key);
          else if(result==="reload")localStorage.setItem(key,"1");
          if(!current())return;
          const reg=JSON.parse(await KeyeHosts.request(target,"inspect"));
          if(!current())return;
          if(!["managed","external"].includes(reg.state))throw Error("可页服务未登记成功，请检查客户端配置后重试。");
          if(!direct && reg.toolsLoaded && result!=="reload")localStorage.removeItem(key);
          // An actual, newly registered WorkBuddy command can require the
          // user's trust. Do this before the one-use pairing clock starts.
          const activating=target==="workbuddy" && reg.state==="managed" &&
            reg.awaitTools===true && !reg.toolsLoaded && !!reg.registrationId;
          if(activating || (!direct && localStorage.getItem(key))){
            tip.textContent=activating ?
              "首次或重新登记，请在 WorkBuddy 核对可页服务。确认后自动复制，不用再点一次。" :
              "请按引导检查 "+client+"，最后点「复制提示词」。";
            const prepared=await KeyeHosts.request(target,"prepare");
            if(!current())return;
            if(prepared!=="ready"){
              setupMessage="已退出引导，尚未配对。点击复制可继续。";
              paintDialog();return;
            }
            const final=JSON.parse(await KeyeHosts.request(target,"inspect"));
            if(!current())return;
            if(!["managed","external"].includes(final.state) ||
               (activating && (final.state!=="managed" || final.registrationId!==reg.registrationId)))
              throw Error("登记已变化，请重新连接。");
            localStorage.removeItem(key);
          }
        }
        if(!current())return;
        const issued=await post("issue",{target:agentHosts[target].host,automatic:target==="codex",notify_host:target==="workbuddy"?"workbuddy":""});
        if(!current()){
          await api("/api/session/disconnect",{deck:id,room:currentRoom,link:issued.link,pending_only:true}).catch(()=>{});
          if(id===deck && currentRoom===room)await refresh();
          return;
        }
        code={...issued,text:pairingText(issued,config,target)};issuedHost=target;copyFailed=false;
        try {await copyPrompt(code.text,target,current);}
        catch {copyFailed=true;}
        setupMessage="";
        if(id===deck && currentRoom===room){await refresh();if(current())paintDialog();}
      } catch(error) {
        if(current()){tip.textContent=error.message;tip.classList.add("connection-error");retry.hidden=false;}
      } finally {fields.forEach(el=>el.disabled=false);}
    };
    body.append(tip,action("复制连接提示词",issuePrompt,"primary"),retry);
    if(canConfigure)body.append(nodes("small","首次复制时会给所选软件添加可页工具。"+
      (["claude","workbuddy"].includes(software)?"配对后点「去写留言」即可。":"如有引导，请先完成确认。"),"pair-footnote"));
  }
  function privateChatHelp(host) {
    const wrap=nodes("span","","private-help");
    const button=nodes("button","?");
    const tip=nodes("span","使用 "+host+" 的账号和额度新建专用会话，不沿用原聊天记录。"+
      "对话只在可页显示，客户端的聊天列表里看不到。关闭可页后需重新连接。");
    tip.id="privateHelpText";
    tip.popover="auto";
    tip.setAttribute("role","tooltip");
    button.type="button";
    button.setAttribute("aria-label","了解「仅在可页内对话」");
    button.setAttribute("aria-describedby",tip.id);
    button.popoverTargetElement=tip;

    // Keep a hovered tip open on the first click. Escape and outside clicks dismiss it.
    let pinned=false;
    tip.onbeforetoggle=e=>{if(e.newState==="closed")pinned=false;};
    button.onpointerenter=e=>{if(e.pointerType==="mouse")tip.showPopover();};
    button.onfocus=()=>{if(button.matches(":focus-visible"))tip.showPopover();};
    button.onclick=e=>{
      e.preventDefault();
      if(pinned)tip.hidePopover();
      else {tip.showPopover();pinned=true;}
    };
    button.onblur=()=>tip.hidePopover();
    wrap.onpointerleave=()=>{
      if(!pinned && !button.matches(":focus-visible"))tip.hidePopover();
    };
    wrap.append(button,tip);
    return wrap;
  }
  function paintDialog() {
    const body=$("sessionSheet");
    if (!body || dialogDeck!==deck || tab!=="agent")return;
    const stage=link?.state || "choose";
    const changed=stage!==body.dataset.stage;
    body.dataset.stage=stage;
    body.replaceChildren();

    let privateMode = false;
    if(link?.state==="bound") {
      if(link.private) {
        body.append(nodes("h3", link.host+" · 仅在可页内对话"),
          nodes("p",link.online ? "没有绑定客户端中的聊天。请在画布下方发送消息，在右侧「对话」看回复。关闭可页后需重新连接。" :
          "专用会话已中断。请检查本机客户端登录状态，重新连接后确认是否需要重发。","minor"));
        const card=nodes("div","","receipt-card");
        const last=history.find(m=>m.link===link.id);
        card.append(nodes("strong",link.online?(last?"最近留言 · "+(labels[last.state]||"等待确认"):"等待第一条留言"):"已离线"),
          nodes("p",link.online?"发送后，客户端会使用本机登录和额度处理留言。":"上次未完成的任务不会自动重发。"));
        body.append(card);
      } else {
        progress(body,2);
        body.append(nodes("h3","已绑定 · "+clientName()),nodes("div",chatTitle(),"paired-chat"),
          nodes("p","请核对原聊天回复中的编号。编号不一致时，请断开后重新选择聊天。","minor"));
      }
      if(workerModel && workerDeck===deck){
        body.append(nodes("p","当前留言由 API 模型 "+workerModel+" 处理。","minor"),
          action("改由此会话处理",async()=>{
            await api("/api/agent",{enabled:false});workerModel="";workerDeck="";renderDock(true);paintDialog();
          }));
      }
      if(link.private) {
        if(!link.online)body.append(action("重新连接专用会话",()=>connectPrivate(link.host,link.id),"primary"));
      } else {
        const continuation=nodes("details");
        continuation.append(nodes("summary","接收设置"));
        if(link.thread)continuation.append(nodes("p","线程 "+link.thread,"minor"));
        const info=reception(),card=nodes("div","","receipt-card");
        const last=history.find(x=>x.link===link.id);
        const manual=needsPrompt(link.id);
        const queued=manual && history.some(x=>x.link===link.id && x.state==="queued");
        const detail=manual && link.host!=="Claude Code" && !queued && !link.wakeEnabled ?
          "写好留言后点「保存并复制」，再把复制的提示发到原聊天。收到回复后，可在右侧查看。" : info.detail;
        card.append(nodes("strong",info.title),nodes("p",detail,"minor"));
        if(last)card.append(nodes("small","最近留言 · "+(labels[last.state]||"等待确认")));
        if(recovering(link.id))addReceiptAction(card);
        if(link.host==="Claude Code" && link.delivery?.reason==="awaiting_monitor"){
          continuation.append(nodes("p","若客户端明确提示未能启动通知，先检查原聊天的权限与工具加载情况。","minor"),guideButton());
        }
        if(manual){
          addReceiptAction(queued || link.wakeEnabled || link.host==="Claude Code" ? card : continuation);
          copyBox(continuation,continuationText(),"接续提示词");
        }
        if(link.host==="Claude Code" && link.delivery?.mode==="monitor"){
          continuation.append(action("停止自动接收",async()=>{
            await post("listen",{link:link.id,enabled:false});await refresh();
          }),nodes("p","保留配对和留言。再次启用时，需把接收提示发到原聊天一次。","minor"));
        }
        if(link.host==="Codex" && !link.wakeEnabled){
          if(link.delivery?.mode==="listening"){
            card.append(action("暂停在线接收",async()=>{
              await post("listen",{link:link.id,enabled:false});await refresh();
            }));
          }else if(needsPrompt(link.id)){
            if(canConfigure && link.delivery?.seconds!==600){
              continuation.append(action("登记并复制接收指令",async()=>{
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
          continuation.append(action(link.wakeEnabled?"停用空闲唤醒":"验证并启用 Codex 空闲唤醒",async()=>{
            await post("wake",{link_id:link.id,enabled:!link.wakeEnabled});await refresh();
          }));
          continuation.append(nodes("p",link.wakeEnabled?"已登记同线程提醒，忙碌时等待，送达以会话确认为准。":"可选。需要同一台机器上的 Codex 共享服务，仅提醒已验证的空闲线程。","minor"));
        }
        if(link.host==="WorkBuddy")continuation.append(action(link.wakeEnabled?"停用窗口投递":"验证并启用窗口投递",async()=>{
          await post("wake",{link_id:link.id,enabled:!link.wakeEnabled});await refresh();
        }));
        continuation.append(nodes("p",link.wakeEnabled ? "打断时会核对原会话和回合。无法确定时，请在客户端停止后回到可页确认。" :
          "在线等候或手动取件时，可页会先拦截旧任务的写入。请在客户端停止后回到可页确认。","minor"));
      }
      if(!(workerModel && workerDeck===deck) && (!link.private || link.online)){
        const pendingNotice=link.delivery?.mode==="notify" && link.delivery.task && needsPrompt(link.id);
        body.append(action(pendingNotice?"返回对话":"去写留言",()=>{
          $("dialog").close();
          selectInspector("chat");
          showDock("chat",true);
        },pendingNotice?"outline":"primary"));
      }
      body.append(action(link.private?"结束专用会话":"断开绑定",async()=>{
        if(!window.confirm(link.private?"结束可页内的专用会话并取消未完成留言？":"仅断开该聊天并取消未完成留言？其他聊天和 MCP 登记会保留。"))return;
        explicitDisconnect=true;
        try { const privateOnly=link.private;await post("disconnect",{link:link.id});code=null;privateChoice=false;setupMessage=privateOnly?"已结束专用会话。":"已断开该聊天，MCP 登记保留。";await refresh(); }
        finally { explicitDisconnect=false; }
      }));
    } else if(link?.state==="pairing") {
      pendingControls(body);
    } else {
      if(moved)body.append(nodes("p","原绑定已在其他窗口变更，请重新连接。","minor"));
      const host=nodes("select");
      host.setAttribute("aria-label","Agent 软件");
      for(const [id,{name}] of Object.entries(agentHosts)){
        const option=nodes("option",name);option.value=id;host.append(option);
      }
      host.value=software;host.onchange=()=>{software=host.value;privateChoice=false;setupMessage="";paintDialog();};
      if(!privateChoice)progress(body,0);
      if(expired)body.append(nodes("p","提示词已失效，草稿已保留。请重新复制并发送新提示词。","connection-error"));
      body.append(nodes("h3","连接客户端聊天"),host);
      const selectedHost=agentHosts[software].host;
      if (!link && privateHosts.includes(selectedHost)) {
        privateMode=privateChoice;
        const row=nodes("div","","private-chat-option");
        const option=nodes("label");
        const checkbox=nodes("input");
        checkbox.id="privateChat";
        checkbox.type="checkbox";
        checkbox.checked=privateMode;
        checkbox.setAttribute("aria-describedby","privateHelpText connectionHint");
        checkbox.onchange=()=>{
          privateChoice=checkbox.checked;
          setupMessage="";
          paintDialog();
          $("privateChat")?.focus({preventScroll:true});
        };
        option.append(checkbox,"仅在可页内对话");
        row.append(option,privateChatHelp(selectedHost));
        body.append(row);
      }
      if (privateMode) {
        body.querySelector("h3").textContent="在可页中使用 "+selectedHost;
        const tip=nodes("p","将使用 "+selectedHost+" 的账号和额度。想在客户端的原聊天里继续，请取消勾选。"+
          (AgentActivity.interruptAllowed ? "" : "打断功能已在设置中关闭。"),"minor");
        tip.id="connectionHint";
        if(setupMessage)body.append(nodes("p",setupMessage,"minor"));
        body.append(tip,action("开启专用会话",()=>connectPrivate(selectedHost),"primary"));
      } else {
        pairingControls(body);
      }
      if(!link && candidates.length) {
        const group=section(body,"接回此幻灯片的既有会话");
        for(const c of candidates)group.append(action("接回 "+(c.label||c.host),async()=>{
          if(!window.confirm("将此绑定和它的留言接到当前对话框？原窗口将停止接收。"))return;
          await post("recover",{link:c.id});candidates=[];await refresh();
        }));
      }
    }
    // Small windows can still be scrolled to the previous step's bottom button.
    if(changed && !(stage==="pairing" && copyFailed) && body.isConnected){
      const focus=stage==="pairing" ? body.querySelector(".receipt-card") :
        stage==="bound" ? body.querySelector("h3") : null;
      if(focus && $("dialogbody").clientHeight<260)focus.scrollIntoView({block:"start"});
      else $("dialogbody").scrollTop=0;
    }
  }
  return {enter,send,reviewDraft,controlPrompt,refresh,pollQuery,update,describe,dialog,interruptPreferenceChanged,labels,emptyChatHint,paintStatus,needsPrompt,recovering,manualSend,queueHint,addReceiptAction,
    get room(){return room},get marker(){return marker},get history(){return history},get bound(){return link?.state==="bound"},
    get canChat(){return ready && deck===docId && link?.state==="bound" && (!link.private || !!link.online)},
    get pending(){return link?.state==="pairing"},get expired(){return expired},get ready(){return ready}};
})();
