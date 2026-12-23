"use strict";

// Messages are serialized at the recipient in SQLite, including across windows.
// The editor only clears a draft after the corresponding receipt arrives.
const AgentInbox = (() => {
  const el = id => document.getElementById(id);
  const menu = el("queueMenu"), badge = el("queueButton"), interrupt = el("interruptFeedback");
  const label = el("sendLabel"), sendButton = el("sendFeedback");
  let inbox = null, allowed = true, pressed = null, active = false;
  let ticket = 0, signature = "";
  const pending = new Map();
  const text = (n, value) => { if (n.textContent !== value) n.textContent = value; };

  function reset() {
    ++ticket;
    inbox = pressed = null;
    active = false;
    signature = "";
    if (menu.matches(":popover-open")) menu.hidePopover();
    interrupt.hidden = badge.hidden = true;
    el("queueItems").replaceChildren();
    el("queueCurrent").textContent = "";
    text(label,"发送");
    sendButton.dataset.mode = "send";
  }

  function position() {
    const r = badge.getBoundingClientRect();
    menu.style.setProperty("--queue-x", r.right+"px");
    const above = r.top > innerHeight*.45;
    menu.toggleAttribute("data-below", !above);
    menu.style.setProperty("--queue-space", (above ? r.top : innerHeight-r.bottom)+"px");
  }
  menu.addEventListener("beforetoggle", e => { if (e.newState==="open") position(); });
  addEventListener("resize",()=>{if(menu.matches(":popover-open"))position()});
  new ResizeObserver(()=>{if(menu.matches(":popover-open"))position()}).observe(el("dock"));

  function paint() {
    const blocked = !!inbox?.stop?.blocked;
    const busy = !!inbox?.head || blocked;
    const waiting = inbox?.waiting || [];
    const copy=!busy && SessionDock.manualSend();
    const prompt = busy ? "排队" : copy ? "保存并复制" : "发送";
    text(label,prompt);
    sendButton.dataset.mode = busy ? "queue" : copy ? "copy" : "send";
    const local = inbox?.channel === "feedback";
    sendButton.title = busy ? (local ? "排队加入本机待办，等待 Agent 领取（Enter）" :
      "排队发送，当前任务结束后依次处理（Enter）") : copy ?
      "保存留言并复制领取提示，请粘贴到绑定的原聊天（Enter）" : "发送（Enter）";
    interrupt.title = local ? "打断当前任务，优先加入文稿待办，等待 Agent 领取" :
      "打断当前任务并优先发送这条消息，保留其他排队消息";
    interrupt.hidden = !busy || !allowed || blocked;
    interrupt.disabled = active || sendButton.disabled;
    badge.hidden = !waiting.length;
    text(el("queueCount"),String(waiting.length));
    badge.title = "查看 "+waiting.length+" 条排队消息";
    if (!waiting.length) {
      if (menu.matches(":popover-open")) menu.hidePopover();
      el("queueItems").replaceChildren();
      signature = "";
      return;
    }
    if (menu.matches(":popover-open")) position();
    const stamp = JSON.stringify([inbox,S.deck.order,allowed,active]);
    if (signature === stamp) return;
    signature = stamp;
    text(el("queueHeading"), "排队消息 · "+waiting.length);
    text(el("queueCurrent"), blocked && inbox.stop.checkOnly ? (inbox.stop.checkingIdle ? "等待 WorkBuddy 原聊天空闲" : "请确认 WorkBuddy 旧任务已结束") :
      blocked ? "正在等待 "+inbox.stop.host+" 停止旧任务" : inbox.current ? "当前任务 · "+inbox.current : "当前任务 · Agent 正在编辑");
    text(el("queueHint"), blocked && inbox.stop.checkOnly ? inbox.stop.reason :
      blocked ? "停止确认前，所有消息都会保留在队列中。你可以继续排队或移除消息。" : (inbox.channel === "feedback" ? "本机待办由 Agent 领取。" : "") +
      (allowed ? "按顺序处理。打断并发送会优先处理所选消息，保留其他排队消息。" : "按顺序处理。已在设置中关闭打断。"));
    const head = inbox.head, channel = inbox.channel;
    const rows = waiting.map((item,i)=>{
      const li = nodes("li"), info = nodes("div","","queue-content");
      const page = S.deck.order.indexOf(item.slide);
      info.append(nodes("small",(blocked && item.id===inbox.stop.priority?"优先发送":"第 "+(i+1)+" 条")+" · "+feedbackRangeLabel(item,page)),
                  nodes("span",item.text));
      li.append(info);
      for (const [op,caption] of [["promote","打断并发送"],["remove","移除"]]) {
        if (op === "promote" && (!allowed || !head)) continue;
        const b = nodes("button",caption);
        b.type = "button";
        b.disabled = active;
        b.dataset.action = op;
        b.title = op === "remove" ? "从队列移除这条消息" : "打断当前任务并优先处理这条消息";
        b.onclick = async () => {
          const version = ticket;
          try {
            const result = await post({channel,action:op,task:item.id,...(op==="promote"?{interrupt:head}:{})});
            if (version === ticket) toast(op==="promote" ? notice(result,channel) : "已从队列移除");
          } catch(e) { if (version === ticket) toast(e.message); }
        };
        li.append(b);
      }
      return li;
    });
    el("queueItems").replaceChildren(...rows);
  }

  function update(value, events) {
    inbox = value;
    let changed = false;
    const states = new Map(events.filter(e=>e.feedback).map(e=>[e.id,e.feedback]));
    if (states.size) {
      const items = S.feedback.map(item=>{
        const state = states.get(item.id);
        if (!state || item.state===state.state && item.reply===state.reply) return item;
        changed = true;
        return {...item,...state};
      });
      if (changed) {
        S.feedback = items;
        el("pending").textContent = items.filter(f=>f.state==="pending").length || "";
        renderDock();
      }
    }
    paint();
  }
  function offline() { inbox = null; paint(); }
  function setAllowed(value) { allowed = value === true; paint(); }

  // A response can disappear after SQLite commits. Keep just the operation ID,
  // routing choices and a digest, not the message text, across a page reload.
  async function prepare(body, slot) {
    const key = JSON.stringify({...body,base:undefined,afterCurrent:undefined,interrupt:undefined});
    const hash = await crypto.subtle.digest("SHA-256",new TextEncoder().encode(key));
    const digest = Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,"0")).join("");
    let previous = pending.get(slot);
    if (!previous) {
      try { previous = JSON.parse(sessionStorage.getItem(slot)); } catch {}
    }
    const entry = previous?.digest === digest ? previous :
      {digest,request:uuid(),base:body.base,afterCurrent:body.afterCurrent,interrupt:body.interrupt};
    pending.set(slot,entry);
    try { sessionStorage.setItem(slot,JSON.stringify(entry)); } catch {}
    return {...body,request:entry.request,base:entry.base,afterCurrent:entry.afterCurrent,interrupt:entry.interrupt};
  }
  function confirmed(slot,request) {
    if (pending.get(slot)?.request !== request) return;
    pending.delete(slot);
    try { sessionStorage.removeItem(slot); } catch {}
  }

  async function post(payload) {
    if (active) throw Error("正在提交，请稍候");
    const version = ticket, deck = docId, room = SessionDock.room;
    const body = {deck,room,...payload};
    const slot = "keye-outbox/"+deck+"/"+room+"/"+payload.action;
    active = true;
    paint();
    let sent;
    try {
      sent = await prepare(body,slot);
      if (version !== ticket) throw Error("文稿已切换，草稿已保留");
      const result = await api("/api/agent/message",sent,{signal:AbortSignal.timeout(10000)});
      confirmed(slot,sent.request);
      if (version !== ticket) return result;
      if (result.revision > S.revision && !drag && !StudioTextEditor.active) {
        await refresh().catch(()=>{});
      }
      return result;
    } catch(error) {
      if (sent && error.status) confirmed(slot,sent.request);
      throw error.status ? error : Error("尚未确认发送，草稿已保留。重试同一消息不会重复提交。");
    } finally {
      if (version === ticket) {
        active = false;
        paint();
        await Promise.allSettled([SessionDock.refresh(), AgentActivity.sync()]);
      }
    }
  }
  function notice(result, channel) {
    if (result.awaitingStop) {
      const status = inbox?.stop;
      if (status?.task===result.interrupted) {
        if (status.checkOnly) return status.reason;
        if (status.phase==="manual") return "新消息已保留，请确认客户端已停止";
        if (status.phase==="withdrawn") return "未送达的旧留言已撤回，新消息优先等待领取";
        if (!status.blocked) return status.phase==="interrupted" ? "客户端已停止，新消息优先处理" : "旧回合已结束，新消息优先处理";
      }
      return "旧任务写入已拦截，等待客户端停止";
    }
    if (channel.startsWith("session:")) return "已取消旧留言，新消息优先等待领取";
    return channel==="feedback" ? "已打断，新消息已优先加入本机待办" : "已打断，优先处理新消息";
  }
  async function send(context, message, base, target, channel) {
    const version = ticket;
    if (channel === "api") {
      if (inbox?.channel.startsWith("api:")) channel = inbox.channel;
      else {
        const profile = await api("/api/agent");
        if (version !== ticket || profile.deck !== docId || !profile.profileId) throw Error("模型连接已变更");
        channel = "api:" + profile.profileId;
      }
    }
    if (version !== ticket) throw Error("文稿已切换，草稿已保留");
    const result = await post({channel,action:"send",actor,base,context,message,
      afterCurrent:!!inbox?.head,...(target ? {interrupt:target} : {})});
    if (version === ticket && result.interrupted)
      toast(notice(result,channel));
    return true;
  }
  interrupt.addEventListener("pointerdown",()=>{ pressed=inbox?.head; });
  function interruptTarget(detail) {
    const id = inbox?.head;
    const matches = allowed && id && (!detail || pressed === id);
    pressed = null;
    return matches ? id : null;
  }
  return {reset, update, offline, paint, setAllowed, send, interruptTarget};
})();
