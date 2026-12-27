"use strict";

// This controller observes durable work. It never writes preview fields to S.deck,
// changes the editor's selection to emulate a cursor, or makes up intermediate edits.
const AgentActivity = (() => {
  const el = id => document.getElementById(id);
  const bar = el("agentBar"), glow = el("agentGlow"), focus = el("agentFocus");
  const jobs = el("agentJobs"), follow = el("agentFollow"), stop = el("agentStop");
  const undo = el("agentUndo"), dismiss = el("agentDismiss");
  const history = el("agentHistory"), counter = el("agentSteps");
  const retryStop = el("agentRetryStop"), confirmStop = el("agentConfirmStop");
  let handoff = null, historyKey = "";
  const text = (node, value) => { if (node.textContent !== value) node.textContent = value; };
  let generation = 0, key = "", timer, frame, lastSeq = null, current = null;
  let watch = null, pendingRead = null;
  let interruptNotice = "";
  let options = {}, pool = [], chosen = "", busy = false, disconnected = false;
  let previousBounds = "", previousTarget = "", marked = [], lastList = "", changes = new Map(), paused = new Map(), hidden = new Set();

  function clearMarkers() {
    glow.hidden = true;
    focus.hidden = true;
    previousBounds = previousTarget = "";
    focus.replaceChildren();
    for (const thumb of marked) thumb.classList.remove("agent-current");
    marked = [];
  }

  function reset() {
    pendingRead?.abort();
    interruptNotice = "";
    watch = null;
    ApiTimeline.reset();
    AgentInbox.reset();
    ++generation;
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    clearMarkers();
    closeHistory();
    key = chosen = lastList = historyKey = "";
    lastSeq = current = handoff = null;
    busy = disconnected = false;
    pool = [];
    paused.clear();
    changes.clear();
    hidden.clear();
    bar.hidden = true;
    jobs.replaceChildren();
  }

  function start(id) {
    key = id;
    poll(generation);
  }

  function preferences(value) {
    if (value.followAgentEdits !== options.followAgentEdits) paused.clear();
    const visibilityChanged = value.showAgentEdits !== options.showAgentEdits;
    const interruptsChanged = value.allowAgentInterrupt !== (options.allowAgentInterrupt ?? workspaceOptions.allowAgentInterrupt);
    options = value;
    if (interruptsChanged) SessionDock.interruptPreferenceChanged();
    if (visibilityChanged && key) updateTranscript();
    AgentInbox.setAllowed(value.allowAgentInterrupt);
    if (key) show();
  }

  function following() {
    return current && options.showAgentEdits && (paused.get(current.id) ?? options.followAgentEdits);
  }

  function pause() {
    if (!following()) return;
    paused.set(current.id, false);
    show();
  }

  const userEditing = () => drag || sending || StudioTextEditor.active || stopPlay || viewingBoards ||
    areaMode || document.querySelector("dialog[open], [popover]:popover-open") ||
    document.activeElement?.matches("input, textarea, [contenteditable=true], select:not(#agentJobs)");

  function navigate() {
    const target = current?.target.slide;
    if (!target || !following() || !S?.deck.slides[target] || !current.active ||
        current.stale || disconnected || current.phase !== "editing" || userEditing() || target === pageId) return;
    pickPage(target, true);
    thumbEntries.get(target)?.button.scrollIntoView({block:"nearest"});
  }

  function reposition() {
    if (!key || !current || bar.hidden) return;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(mark);
  }

  function mark() {
    if (!current || key !== docId || bar.hidden || disconnected || current.stale ||
        !options.showAgentEdits || stopPlay || viewingBoards ||
        !(current.phase === "editing" || (current.phase === "done" && current.steps && current.age < 2))) {
      clearMarkers();
      return;
    }
    const target = current.target;
    const ids = new Set([target.slide, ...(target.pages || [])]);
    const next = [...ids].map(id => thumbEntries.get(id)?.button).filter(Boolean);
    for (const node of marked) if (!next.includes(node)) node.classList.remove("agent-current");
    for (const node of next) node.classList.add("agent-current");
    marked = next;
    const layerIds = target.slide === pageId ? target.objects || [] : [];
    const layers = layerIds.map(id => el("canvas").querySelector(':scope > [data-object="' + CSS.escape(id) + '"]'))
      .filter(node => node && node.getClientRects().length);
    if (!layers.length || drag || StudioTextEditor.active) {
      focus.hidden = true;
      return;
    }
    const holder = el("holder"), r = holder.getBoundingClientRect();
    const bounds = [pageId,r.left,r.top,holder.clientWidth,holder.clientHeight,holder.scrollTop,holder.scrollLeft,scale].join();
    const keyframe = layerIds.join();
    if (bounds !== previousBounds || focus.hidden) focus.removeAttribute("data-moving");
    else if (previousTarget !== keyframe) focus.setAttribute("data-moving","");
    previousBounds = bounds;
    previousTarget = keyframe;
    Object.assign(focus.style, {left:r.left+"px",top:r.top+"px",width:holder.clientWidth+"px",height:holder.clientHeight+"px"});
    focus.hidden = false;
    if (focus.childElementCount !== layers.length) {
      focus.replaceChildren(...layers.map(() => nodes("div", "", "agent-box")));
    }
    layers.forEach((layer, i) => {
      const b = layer.getBoundingClientRect();
      Object.assign(focus.children[i].style, {
        transform:"translate("+(b.left-r.left-3)+"px,"+(b.top-r.top-3)+"px)",
        width:(b.width+6)+"px", height:(b.height+6)+"px"
      });
    });
  }

  const titles = {queued:"等待接收",processing:"正在处理请求",editing:"正在编辑",waiting:"等待重试",
    done:"已完成",needs_input:"需要补充",failed:"编辑失败",cancelled:"已打断",undone:"已撤销",expired:"已过期"};
  function describe(job) {
    const target = job.target, deck = S.deck, slide = deck.slides[target.slide];
    const index = deck.order.indexOf(target.slide);
    const first = slide?.elements[target.objects?.[0]];
    const name = first?.name || ({text:"文本",image:"图片",shape:"形状",component:"互动组件"})[first?.type];
    const page = index >= 0 ? "第 "+(index + 1)+" 页" : "";
    const pages = target.pageCount > 1 ? "涉及 "+target.pageCount+" 页" : "";
    const objects = target.objectCount > 1 ?
      (pages ? "" : "本次涉及 ")+target.objectCount+" 个对象" : name;
    return [page, pages, objects, target.label].filter(Boolean).join(" · ");
  }

  // Show only confirmed writes from this room, never inferred tool calls.
  function updateTranscript() {
    const steps = new Map();
    if (options.showAgentEdits !== false) {
      for (const e of changes.values()) {
        if (!steps.has(e.id)) steps.set(e.id, []);
        steps.get(e.id).push(e);
      }
    }
    let changed = false;
    for (const box of el("feedbackLog").querySelectorAll(".chat-writes")) {
      const events = steps.get(box.closest(".feedback").dataset.message) || [];
      const count = options.showAgentEdits === false ? 0 :
        Math.max(Number(box.dataset.count), events.at(-1)?.steps || 0);
      const revision = events.at(-1)?.revision;
      const historical = revision == null || revision < S.revision;
      const key = count + "/" + (revision ?? "") + "/" + historical;
      if (box.dataset.stamp === key) continue;
      box.dataset.stamp = key;
      box.hidden = !count;
      changed = true;
      if (!count) continue;
      const heading = nodes("summary", (historical ? "历史记录 · " : "") + "已写入 " + count + " 步");
      if (historical) heading.title = "这是当时的写入记录，撤销或继续修改后请以当前画布为准";
      if (box.dataset.entireDeck && events.length) {
        const touched = new Set(events.flatMap(ev => ev.target?.pages || []));
        const partial = events.length < count || events.some(ev =>
          (ev.target?.pageCount || 0) > (ev.target?.pages?.length || 0));
        if (touched.size) heading.textContent += " · 涉及" + (partial ? "至少 " : " ") + touched.size + " 页";
      }
      if (!events.length) {
        const label = nodes("small", heading.textContent);
        label.title = heading.title;
        box.replaceChildren(label);
        continue;
      }
      const details = nodes("details");
      details.open = box.firstChild?.open ?? (count <= 3);
      details.append(heading);
      for (const ev of events.slice(-12)) {
        const item = nodes("div");
        item.append(nodes("span", "第 " + ev.steps + " 步"), nodes("span", describe(ev) || "调整文稿"));
        details.append(item);
      }
      box.replaceChildren(details);
    }
    if (changed && followChat) latestMessage();
  }

  function closeHistory() {
    if (history.matches(":popover-open")) history.hidePopover();
  }

  function renderHistory() {
    if (!current || counter.hidden || counter.disabled) return closeHistory();
    const entries = [...changes.values()].filter(e => e.id === current.id).reverse().slice(0,12);
    const stamp = [current.id, entries[0]?.revision, entries.length, S.revision].join();
    if (stamp !== historyKey) {
      historyKey = stamp;
      const rows = entries.map(evt => {
        const li = nodes("li"), item = nodes("button");
        item.type = "button";
        const number = nodes("small", "第 "+evt.steps+" 步");
        const label = describe(evt) || "调整文稿";
        item.append(number,nodes("span",label));
        item.title = label;
        const id = evt.target.slide;
        item.disabled = !id || !S.deck.slides[id];
        item.onclick = () => {
          closeHistory();
          if (!S.deck.slides[id] || userEditing()) return;
          pickPage(id);
          thumbEntries.get(id)?.button.scrollIntoView({block:"nearest"});
        };
        li.append(item);
        return li;
      });
      el("agentStepList").replaceChildren(...rows);
      history.querySelector("strong").textContent = current.steps > entries.length ?
        "最近 "+entries.length+" 步 · 共 "+current.steps+" 步" : "本次已写入";
    }
    const r = counter.getBoundingClientRect();
    history.style.setProperty("--agent-anchor",r.left+"px");
  }

  function showHandoff() {
    current = null;
    clearMarkers();
    closeHistory();
    bar.hidden = false;
    bar.toggleAttribute("data-floating", !!drag || StudioTextEditor.active);
    bar.toggleAttribute("data-muted", false);
    const manual = handoff.phase==="manual";
    const name = handoff.host==="DSH" ? "DeepSeek Harness" : handoff.host;
    const label = disconnected ? "连接中断，停止状态待确认" :
      name + (handoff.checkingIdle && handoff.waiting ? " · 等待原聊天空闲" :
        manual ? " · 等待手动确认" : " · 正在停止旧任务");
    const detail = handoff.reason || (handoff.priority ? "旧任务写入已拦截，确认后优先发送新消息" : "已拦截旧任务写入，等待客户端回执");
    text(el("agentState"),label);
    text(el("agentTarget"),detail);
    el("agentSummary").title = label+" · "+detail;
    jobs.hidden = follow.hidden = dismiss.hidden = counter.hidden = stop.hidden = undo.hidden = true;
    confirmStop.hidden = !manual;
    retryStop.hidden = !manual || !options.allowAgentInterrupt || !handoff.retry;
    confirmStop.disabled = retryStop.disabled = busy || disconnected;
    text(retryStop, handoff.checkOnly ? "重新检查" : "重试停止");
    text(confirmStop, handoff.checkOnly ? "已确认结束" : handoff.waiting ? "我已停止，继续" : "我已停止");
  }

  function show() {
    if (!key || key !== docId) return;
    bar.toggleAttribute("data-handoff",!!handoff?.blocked);
    if (handoff?.blocked) return showHandoff();
    retryStop.hidden = confirmStop.hidden = true;
    const active = pool.filter(j => j.active);
    const ordered = active.slice().sort((a,b) => {
      const rank = j => j.stale ? 4 : ["editing","processing","queued","waiting"].indexOf(j.phase);
      return rank(a)-rank(b);
    });
    const prior = current;
    const results = pool.filter(j => !j.active && (j.age < 8 ||
      (j.id === prior?.id && history.matches(":popover-open"))) && !hidden.has(j.id));
    const choices = [...ordered, ...results];
    current = choices.find(j => j.id === chosen) || ordered[0] || results[0] || null;
    if (!current || (!options.showAgentEdits && !options.allowAgentInterrupt)) {
      closeHistory();
      if (!drag || bar.hasAttribute("data-floating")) bar.hidden = true;
      clearMarkers();
      return;
    }
    if (current.id !== prior?.id) { clearMarkers(); closeHistory(); }
    const job = current, visible = options.showAgentEdits;
    const stale = disconnected || job.stale;
    const rich = visible && !stale;
    if (bar.hidden && (drag || StudioTextEditor.active)) bar.setAttribute("data-floating","");
    if (!drag && !StudioTextEditor.active) bar.removeAttribute("data-floating");
    bar.hidden = false;
    const listKey = [visible, ...choices.map(j => j.id+j.phase+describe(j))].join();
    if (listKey !== lastList) {
      jobs.replaceChildren(...choices.map((j,i) => new Option(
        (i+1)+" · "+j.actor+" "+titles[j.phase]+(visible ? " "+describe(j) : ""), j.id)));
      lastList = listKey;
    }
    jobs.value = job.id;
    jobs.hidden = choices.length < 2;
    const running = job.active && job.phase === "editing";
    glow.hidden = !running || !rich || !!stopPlay;
    bar.toggleAttribute("data-muted", !rich || (!running && job.phase !== "processing"));
    const shortName = job.actor.length > 12 ? job.actor.slice(0,11)+"…" : job.actor;
    const who = job.actor === "Agent" ? "Agent" : shortName+" · Agent";
    const stopped = job.phase==="cancelled" && handoff?.task===job.id &&
      ({interrupted:"客户端已停止",ended:"旧回合已结束",confirmed:"已手动确认停止",withdrawn:"已撤回未送达的留言"})[handoff.phase];
    const queued=job.phase==="queued" && SessionDock.queueHint(job.id);
    const phase = stopped || (disconnected ? "连接中断，状态待确认" : queued || (job.stale ? "暂无新进度，等待确认" : titles[job.phase]));
    const label = (visible ? who : "Agent")+" "+phase;
    const detail = describe(job);
    const info = rich && !["cancelled","undone","failed"].includes(job.phase) ?
      (detail && ["queued","processing"].includes(job.phase) ? "请求来自"+detail : detail) : "";
    const count = job.steps ? (job.phase === "cancelled" ? "已保留 " : "已写入 ") + job.steps +
        (job.active && job.total >= job.steps ? " / "+job.total : "")+" 步" : "";
    const steps = job.phase === "undone" ? "" : !job.steps && job.phase === "cancelled" ? "未写入修改" : count;
    text(el("agentState"),label);
    text(el("agentTarget"),info);
    text(counter,visible || !job.active ? steps : "");
    counter.hidden = !counter.textContent;
    counter.disabled = !visible || ![...changes.values()].some(e => e.id === job.id);
    counter.title = counter.disabled ? "" : "查看已写入步骤";
    renderHistory();
    el("agentSummary").title = [label,info,visible || !job.active ? steps : ""].filter(Boolean).join(" · ");
    follow.hidden = !visible || !job.active;
    follow.setAttribute("aria-pressed",String(!!following()));
    follow.title = following() ? "暂停跟随本次任务" : "跟随本次任务切页";
    follow.setAttribute("aria-label",follow.title);
    stop.hidden = !job.active || !options.allowAgentInterrupt;
    stop.disabled = undo.disabled = jobs.disabled = busy;
    text(stop.querySelector("b"),busy && job.active ? "打断中" : "打断");
    stop.title = "打断当前任务并保留已写入的修改";
    if (!stale && !stop.hidden && !busy && job.phase==="processing" && job.kind!=="direct") {
      reportInterruptButton(job);
    } else interruptNotice = "";
    undo.hidden = !job.canUndo || stale || job.revision !== S.revision;
    dismiss.hidden = job.active;
    if (!busy && rich) navigate();
    reposition();
  }

  function reportInterruptButton(job) {
    const deck = key, room = SessionDock.room, task = job.id, stamp = [deck,room,task].join("/");
    if (!room || document.hidden || interruptNotice === stamp) return;
    interruptNotice = stamp;
    // Wait for a paint and verify pointer access. A hidden, collapsed or
    // covered button must not shorten the pre-commit cancellation window.
    requestAnimationFrame(() => requestAnimationFrame(async () => {
      if (interruptNotice !== stamp) return;
      const rect = stop.getBoundingClientRect();
      if (document.hidden || stop.disabled || !rect.width || !rect.height ||
          !stop.contains(document.elementFromPoint(rect.x + rect.width/2, rect.y + rect.height/2))) {
        interruptNotice = "";
        return;
      }
      try {
        const data = await api("/api/agent/interrupt-visible",{deck,room,task});
        if (!data.recorded && interruptNotice === stamp) interruptNotice = "";
      } catch { if (interruptNotice === stamp) interruptNotice = ""; }
    }));
  }

  function cancelledFeedback(id) {
    if (!S.feedback.some(f => f.id === id && f.state === "pending")) return;
    S.feedback = S.feedback.map(f => f.id === id ? {...f, state:"cancelled", reply:"已打断"} : f);
    el("pending").textContent = S.feedback.filter(f => f.state === "pending").length || "";
    renderDock();
  }

  function receive(data) {
    lastSeq = data.seq;
    pool = data.jobs;
    const status = data.inbox.stop;
    if (handoff?.blocked && status?.task===handoff.task && !status.blocked) {
      const notice = {interrupted:"客户端已停止旧任务",ended:"旧回合已结束",confirmed:"已按你的确认解除等待",withdrawn:"已撤回未送达的留言"};
      if (notice[status.phase]) toast(notice[status.phase]);
    }
    handoff = status ? {...status, link:data.inbox.channel.slice(8), waiting:data.inbox.waiting.length} : null;
    AgentInbox.update(data.inbox, data.events);
    disconnected = false;
    for (const evt of data.events) {
      if (evt.revision != null) changes.set(evt.revision,evt);
      if (evt.phase === "cancelled") cancelledFeedback(evt.id);
    }
    for (const job of pool) {
      if (job.phase === "cancelled") cancelledFeedback(job.id);
      if (job.id === chosen && !job.active && current?.active) chosen = "";
    }
    if (changes.size > 128) changes = new Map([...changes].slice(-64));
    for (const map of [paused,hidden]) {
      for (const id of map.keys()) if (!pool.some(j => j.id === id)) map.delete(id);
    }
    preferences(data.options);
    try { ApiTimeline.receive(data, key); } catch { /* Never interrupt the progress bar or stop button. */ }
    if (data.events.some(e => e.revision != null)) updateTranscript();
  }

  async function poll(epoch, immediate = true) {
    if (!key || key !== docId || epoch !== generation) return;
    const room = SessionDock.room, marker = SessionDock.marker, id = key;
    const live = !document.hidden;
    let resync = false;
    const controller = new AbortController();
    pendingRead?.abort();
    pendingRead = controller;
    const expire = setTimeout(() => controller.abort(), 4500);
    try {
      if (room) {
        const data = await api("/api/agent/status",{
          deck:id, room, since:lastSeq, viewSince:ApiTimeline.cursors(),
          ...(live ? {watch:immediate ? null : watch,sessionSince:marker} : {})
        },{signal:controller.signal});
        if (epoch !== generation || room !== SessionDock.room || id !== docId) return;
        // A receipt refresh and the live read can finish in either order.
        // If the room changed independently, the response may be newer OR
        // older. Don't consume its cursor without applying the same snapshot.
        if (data.session && marker !== SessionDock.marker && data.session.marker !== SessionDock.marker) {
          resync = true;
          return;
        }
        watch = data.watch || null;
        if (data.session && marker === SessionDock.marker) SessionDock.update(data.session,id);
        receive(data);
        if (data.revision > S.revision && !sending && !drag && !StudioTextEditor.active &&
            (!document.querySelector("dialog[open]") || el("sessionSheet"))) await refresh();
      }
    } catch {
      if (epoch !== generation) return;
      watch = null;
      disconnected = true;
      AgentInbox.offline();
      show();
    } finally {
      clearTimeout(expire);
      if (pendingRead === controller) pendingRead = null;
      if (epoch === generation) timer = setTimeout(() => poll(epoch,resync), resync ? 0 : disconnected ? 800 :
        document.hidden ? 1200 : watch ? 18 : current?.active ? 235 : 460);
    }
  }

  async function act(action) {
    if (busy || !current || key !== docId) return;
    const task = current.id, room = SessionDock.room, epoch = ++generation;
    clearTimeout(timer);
    busy = true;
    show();
    try {
      const result = await api("/api/agent/"+action,{deck:key,room,task,
        ...(action==="undo" ? {base:current.revision} : {})},{signal:AbortSignal.timeout(10000)});
      if (epoch !== generation) return;
      chosen = "";
      if (action === "cancel") {
        pool = pool.map(j => j.id === task ? result : j);
        if (result.phase === "cancelled") {
          cancelledFeedback(task);
          if (result.stop?.blocked) {
            handoff = result.stop;
            toast("已拦截旧任务写入，正在核对客户端");
          } else if (pool.some(j=>j.active)) toast(result.steps ? "已打断，保留 "+result.steps+" 步修改" : "已打断当前任务");
        } else toast("任务已经结束，请查看写入结果");
        if (result.kind === "session") SessionDock.refresh().catch(()=>{});
      }
      if (!userEditing() && result.revision > S.revision) await refresh();
    } catch (err) {
      if (epoch !== generation) return;
      toast(err.status ? err.message : "操作结果待确认，正在重新同步");
    } finally {
      if (epoch === generation) {
        busy = false;
        show();
        poll(epoch);
      }
    }
  }

  history.addEventListener("beforetoggle", e => { if (e.newState === "open") renderHistory(); });
  jobs.onchange = () => { chosen = jobs.value; show(); };
  follow.onclick = () => { if (current) { paused.set(current.id,!following()); show(); } };
  let pressed = "";
  stop.addEventListener("pointerdown", () => { pressed = current?.id; });
  stop.onclick = e => {
    if (!e.detail || pressed === current?.id) act("cancel");
    else toast("当前任务已切换，请确认要打断的任务");
    pressed = "";
  };
  async function resolveStop(action) {
    if (busy || disconnected || !handoff?.link || handoff.phase!=="manual" || key!==docId) return;
    const {task,link,host} = handoff;
    if (action==="confirm" && !window.confirm("已在 "+host+" 中停止或确认原任务结束？确认后将允许下一条留言被领取。")) return;
    const epoch = ++generation;
    clearTimeout(timer);
    busy = true;
    show();
    try {
      await api("/api/agent/stop",{deck:key,room:SessionDock.room,link,task,action},{signal:AbortSignal.timeout(10000)});
      if (epoch===generation) await SessionDock.refresh();
    } catch (e) {
      if (epoch===generation) toast(e.status ? e.message : "正在核对停止状态");
    } finally {
      if (epoch===generation) {busy=false;poll(epoch);}
    }
  }
  for (const [button,action] of [[retryStop,"retry"],[confirmStop,"confirm"]]) {
    let target;
    button.onpointerdown=()=>{target=handoff?.task;};
    button.onclick=e=>{
      if (!e.detail || target===handoff?.task) resolveStop(action);
      else toast("停止请求已变化，请重新确认");
      target=null;
    };
  }
  undo.onclick = () => act("undo");
  dismiss.onclick = () => { if (current) hidden.add(current.id); chosen = ""; show(); };
  document.addEventListener("pointerdown", e => {
    if (!current || !e.target.closest?.("#holder,#thumbs,#designRibbon,#panelbody")) return;
    pause();
    focus.hidden = true;
  }, true);
  document.addEventListener("input", e => {
    if (current && e.target.closest?.("#workspace")) pause();
  }, true);
  el("holder").addEventListener("scroll", reposition, {passive:true});
  async function sync() {
    if (!key || key !== docId || busy) return;
    clearTimeout(timer);
    await poll(++generation);
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden) sync(); });
  window.addEventListener("pageshow", e => { if (e.persisted) sync(); });
  window.addEventListener("pagehide", () => {
    ++generation;
    clearTimeout(timer);
    pendingRead?.abort();
  });
  return {reset, start, pause, preferences, reposition, sync, updateTranscript,
    get interruptAllowed(){return options.allowAgentInterrupt ?? workspaceOptions.allowAgentInterrupt ?? true;},
    deliveryChanged:()=>{if(current?.phase==="queued")show();}};
})();

// A task owns its own disclosure. Reattaching it after a chat refresh preserves reading
// position and the reader's choices. No draft goes through the editable canvas or undo stack.
const ApiTimeline = (() => {
  const records = new Map();
  const log = document.getElementById("feedbackLog");
  const button = (title, action) => {
    const b = nodes("button", title);
    b.type = "button";
    b.onclick = action;
    return b;
  };
  function follow() {
    if (followChat && log.clientHeight && !getSelection()?.toString()) latestMessage();
  }
  function discardPreview(rec) {
    rec.request?.abort();
    rec.request = null;
    rec.size?.disconnect();
    if (rec.zoom?.matches(":popover-open")) rec.zoom.hidePopover();
    rec.zoom?.remove();
    rec.panel?.remove();
    rec.box.querySelector(".api-draft-shell")?.remove();
    rec.batch = rec.panel = rec.zoom = rec.size = null;
  }
  function preview(rec, batch) {
    if (batch === rec.batch) return;
    discardPreview(rec);
    if (!batch) return;
    rec.batch = batch;
    const panel = rec.panel = nodes("div","","api-draft");
    const head = nodes("div","","api-draft-head");
    const stage = nodes("div","","api-draft-stage");
    const label = nodes("span","正在载入草稿…");
    const caption = nodes("span","只读草稿 · 尚未写入");
    const zoom = rec.zoom = nodes("div","","api-draft-zoom");
    zoom.popover = "auto";
    zoom.setAttribute("aria-label","只读草稿预览");
    document.body.append(zoom);
    const shell = nodes("div","","api-draft-shell");
    const toggle = button("放大", () => {
      if (zoom.matches(":popover-open")) return zoom.hidePopover();
      zoom.append(panel);
      zoom.showPopover();
      toggle.textContent = "缩小";
    });
    zoom.ontoggle = () => {
      if (rec.zoom === zoom && !zoom.matches(":popover-open")) {
        shell.append(panel);
        toggle.textContent = "放大";
      }
    };
    panel.onkeydown = e => e.stopPropagation();
    let index=0, image=null;
    rec.size = new ResizeObserver(() => {
      if (image && stage.firstChild && stage.clientWidth)
        Classpage.fit(stage.firstChild,stage,image);
    });
    rec.size.observe(stage);
    const prev = button("上一页",()=>load(index-1));
    const next = button("下一页",()=>load(index+1));
    const foot = nodes("div","","api-draft-foot");
    head.append(caption,toggle);
    foot.append(prev,label,next);
    stage.inert = true;
    panel.append(head,stage,foot);
    shell.append(panel);
    rec.box.append(shell);
    async function load(page) {
      const request = rec.request = new AbortController();
      prev.disabled = next.disabled = true;
      try {
        const data = await api("/api/agent/draft",{
          deck:rec.deck, room:SessionDock.room, task:rec.task, batch, draftPage:page
        },{signal:AbortSignal.any([request.signal,AbortSignal.timeout(4500)])});
        if (request.signal.aborted || rec.batch!==batch || rec.deck!==docId) return;
        if (!data.slide) throw Error();
        // No media playback, remote pages or user scripts while inspecting a tentative page.
        for (const obj of Object.values(data.slide.elements)) {
          if (obj.type==="video" || obj.type==="audio") obj.type="component";
        }
        const canvas = nodes("div");
        if (data.web) {
          canvas.textContent = "网页内容将在写入后显示";
        } else {
          Classpage.mount(canvas,data,data.slide,id=>"/asset/"+encodeURIComponent(id));
        }
        stage.style.aspectRatio = data.width+"/"+data.height;
        stage.replaceChildren(canvas);
        stage.hidden=false;
        image = data.web ? null : data;
        if (image) Classpage.fit(canvas,stage,data);
        index=data.index;
        label.textContent = (index+1)+" / "+data.count+" · "+(data.slide.title || "未命名");
        label.title=label.textContent;
        prev.disabled=index===0;
        next.disabled=index+1>=data.count;
        follow();
      } catch {
        if (!request.signal.aborted) {
          label.textContent="暂时无法预览";
          stage.hidden = true;
          prev.disabled = index===0;
          next.disabled = !image || index+1>=image.count;
        }
      }
    }
    load(-1);
  }
  function create(task,deck,running) {
    const box=nodes("details","","api-process");
    const summary=nodes("summary");
    const title=nodes("span");
    const body=nodes("div","","api-steps");
    summary.append(title);
    box.append(summary,body);
    box.open=running;
    box.setAttribute("aria-live","off");
    box.ontoggle=()=>{
      if (!box.open && rec.zoom?.matches(":popover-open")) rec.zoom.hidePopover();
    };
    const rec={task,deck,box,title,body,running,count:0,batch:null,chars:0};
    records.set(task,rec);
    return rec;
  }
  function append(rec,kind,value) {
    const {body}=rec;
    if (kind==="thought") {
      if (!rec.thought) {
        const line=nodes("details","","api-thought");
        const head=nodes("summary");
        const tail=nodes("span");
        const full=nodes("div","","api-thought-text");
        head.append(nodes("span","思考"),tail);
        line.append(head,full);
        body.append(line);
        line.ontoggle=()=>{ if (!line.open) tail.scrollLeft=tail.scrollWidth; };
        rec.thought={line,tail,full};
        rec.count++;
      }
      const {tail,full}=rec.thought;
      full.append(document.createTextNode(value));
      tail.textContent=(tail.textContent+value).slice(-180).replace(/\s+/g," ");
      if (rec.box.open) tail.scrollLeft=tail.scrollWidth;
      rec.latest="思考中";
    } else {
      rec.thought=null;
      const row=nodes("div",value,"api-operation");
      row.dataset.kind=kind;
      body.append(row);
      rec.latest=value;
      rec.count++;
    }
    rec.chars+=value.length;
    while (body.childElementCount>1 && (body.childElementCount>320 || rec.chars>196608)) {
      const node=body.firstChild;
      rec.chars-=node.querySelector(".api-thought-text")?.textContent.length ?? node.textContent.length;
      node.remove();
      body.dataset.partial="true";
    }
    if (rec.thought && rec.chars>196608) {
      rec.thought.full.textContent=rec.thought.full.textContent.slice(-196608);
      rec.chars=rec.thought.full.textContent.length;
      body.dataset.partial="true";
    }
  }
  function finish(rec) {
    if (!rec.running) return;
    rec.running=false;
    rec.output?.remove();
    rec.output=null;
    rec.box.open=false;
    for (const line of rec.body.querySelectorAll("details[open]")) line.open=false;
    discardPreview(rec);
    rec.box.removeAttribute("data-running");
  }
  function attach() {
    for (const row of log.querySelectorAll(".feedback[data-message]")) {
      const rec=records.get(row.dataset.message);
      if (!rec) continue;
      if (!["pending","queued"].includes(row.dataset.state) && rec.running) {
        finish(rec);
        rec.title.textContent="工作过程 · "+rec.count+" 项";
      }
      if (rec.box.parentElement!==row) row.querySelector(".reader-heading")?.after(rec.box);
      const writes = row.querySelector(":scope > .chat-writes");
      if (writes) rec.box.append(writes);
      const meta = row.querySelector(".reader-heading small");
      if (meta && rec.running && meta.textContent.includes("待处理")) meta.textContent=meta.textContent.replace("待处理","处理中");
    }
  }
  function remove(rec) {
    discardPreview(rec);
    const writes=rec.box.querySelector(".chat-writes");
    if (writes) rec.box.after(writes);
    rec.box.remove();
    records.delete(rec.task);
  }
  function reset() {
    for (const rec of records.values()) remove(rec);
  }
  function receive(data,deck) {
    if (!data.options.showAgentEdits) return reset();
    const views=data.views || {};
    let changed=false;
    for (const [task,v] of Object.entries(views)) {
      let rec=records.get(task);
      if (rec && rec.cursor?.[0]!==v.cursor[0]) {remove(rec);rec=null;}
      if (!rec) { rec=create(task,deck,v.running); changed=true; }
      if (v.reset && rec.cursor) {
        rec.body.replaceChildren();
        rec.chars=rec.count=0;
        rec.thought=null;
      }
      if (v.partial) rec.body.dataset.partial="true";
      if (v.events.length && rec.output) {
        rec.output.remove();
        rec.output=null;
        rec.box.dataset.output="";
      }
      for (const [kind,value] of v.events) append(rec,kind,value);
      changed ||= !!v.events.length || rec.running!==v.running || rec.batch!==v.batch;
      rec.cursor=v.cursor;
      if (!v.running) finish(rec);
      if (rec.running) {
        rec.box.dataset.running="true";
        preview(rec,v.batch);
      }
      const title=rec.running ? v.generating || rec.latest || "正在准备" : "工作过程 · "+rec.count+" 项";
      if (title!==rec.title.textContent) rec.title.textContent=title;
      if (rec.box.dataset.output!==(v.generating || "")) {
        changed=true;
        rec.box.dataset.output=v.generating || "";
        if (rec.running && v.generating) {
          if (!rec.output?.parentElement) {
            rec.output=nodes("div","","api-operation");
            rec.body.append(rec.output);
          }
          rec.output.textContent=v.generating;
        } else {
          rec.output?.remove();
          rec.output=null;
        }
      }
    }
    for (const rec of records.values()) {
      if (rec.running && !views[rec.task]) {
        finish(rec);
        rec.title.textContent="工作过程 · "+rec.count+" 项";
        changed=true;
      }
    }
    while (records.size>12) remove(records.values().next().value);
    if (changed) {
      attach();
      follow();
    }
  }
  return {attach,receive,reset,cursors:()=>Object.fromEntries(
    Array.from(records.values(), r=>[r.task,r.cursor]))};
})();
