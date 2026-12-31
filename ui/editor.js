"use strict";
const $ = (id) => document.getElementById(id),
  nodes = (tag, txt, cls = "") =>
    Object.assign(document.createElement(tag), {
      textContent: txt || "",
      className: cls,
    });
const uuid = () => crypto.randomUUID().replaceAll("-", "");
let docId = "",
  S,
  pageId,
  selected = [],
  region = null,
  step = 0,
  inspector = "chat",
  authoringScope = "auto",
  markKind = "rect",
  markPriorScope = null,
  regionPath = null,
  areaMode = false;
const messageDraft = new Map();
const attachingFiles = new Set();
const attachmentDrafts=new Map();
const readableFile=/\.(?:pdf|docx?|pptx?|png|jpe?g|gif|webp|bmp|tiff?|txt|md|csv)$/i;
function apiFileMode(){
  return workerDeck===docId && !!workerModel;
}
async function attachmentAsset(file){
  if(!readableFile.test(file.name))throw Error("请选择 PDF、Word、PPT、图片或文本文件");
  if(!file.size || file.size>64*1024*1024)throw Error("附件为空或超过 64 MB，请拆分后发送");
  const type=({"png":"image/png","jpg":"image/jpeg","jpeg":"image/jpeg","gif":"image/gif","webp":"image/webp"})[file.name.split(".").pop().toLowerCase()];
  const result=await api("/api/asset",file,{headers:{"Content-Type":type||"application/octet-stream"}});
  return {asset:result.asset,name:file.name};
}
function chatAvailable(){
  return SessionDock.ready && (apiFileMode() || SessionDock.canChat);
}
// Attachments are separate from the editable text. Only include file names on the
// wire, alongside the same ordered, locally stored asset references as before.
function prepareMessageFiles(key,text,context){
  if(!apiFileMode())return text;
  const refs=[...draftImages(key).values()];
  if(!refs.length)return text;
  context.documentAttachments=refs;
  return [text,...refs.map(f=>f.name)].filter(Boolean).join("\n");
}
function legacyApiDraft(key){
  const id="api:"+key;
  // Recover draft markers left by earlier desktop builds without reviving removed files.
  if(restoreDraft(id)==null && !draftImages(id).size){
    const old=restoreDraft(key)||"";
    if(old.includes("【附件 ")){
      let body=old;
      const existing=draftImages(key);
      for(const [token,ref] of existing){
        if(!ref || typeof ref!=="object" || !body.includes(token))continue;
        draftImages(id).set(uuid(),ref);
        existing.delete(token);
        body=body.replaceAll(token,"");
      }
      if(body!==old){
        messageDraft.set(id,body.trimEnd());
        messageDraft.set(key,"");
      }
    }
  }
  return id;
}
function draftImages(key) {
  if(!attachmentDrafts.has(key)){
    let entries=[];
    try{entries=JSON.parse(sessionStorage.getItem("keye-images/"+key)||"[]");}catch{}
    attachmentDrafts.set(key,new Map(entries));
  }
  return attachmentDrafts.get(key);
}
function restoreDraft(key) {
  if (messageDraft.has(key)) return messageDraft.get(key);
  try { return sessionStorage.getItem("classpage-draft/" + key); } catch { return ""; }
}
// The draft belongs to this document and receiver type in this window.
// Page, selection, step and scope are read only when sending.
function composerDraft(apiMode) {
  const key = (apiMode ? "api:" : "") + "chat:" + docId;
  if (messageDraft.has(key)) return key;
  const text = restoreDraft(key);
  if (text != null || draftImages(key).size) {
    messageDraft.set(key, text || "");
    return key;
  }
  // Recover one old draft, never merge unrelated instructions or revive
  // old content after a successful send.
  const page = docId + "/" + pageId;
  const deck = JSON.stringify([docId, "deck", ""]);
  const scene = JSON.stringify([docId, "scene", pageId]);
  const candidates = authoringScope === "deck" ? [deck,page,scene] :
    authoringScope === "scene" ? [scene,page,deck] : [page,deck,scene];
  messageDraft.set(key, "");
  for (const old of candidates) {
    const from = apiMode ? legacyApiDraft(old) : old;
    const body = restoreDraft(from);
    if (!body && !(apiMode && draftImages(from).size)) continue;
    messageDraft.set(key, body || "");
    messageDraft.set(from, "");
    attachmentDrafts.set(key, draftImages(from));
    attachmentDrafts.set(from, new Map());
    break;
  }
  return key;
}
addEventListener("pagehide", () => {
  try {
    if (docId && pageId) {
      const mode = ["page","deck"].includes(authoringScope) && !region && !areaMode ? authoringScope : "auto";
      sessionStorage.setItem("keye-feedback-scope", JSON.stringify({docId,pageId,mode}));
    }
    for(const [key,items] of attachmentDrafts){
      if(items.size && (key.startsWith("api:") || restoreDraft(key)))sessionStorage.setItem("keye-images/"+key,JSON.stringify([...items]));
      else sessionStorage.removeItem("keye-images/"+key);
    }
    for (const [key,text] of messageDraft) {
      if (text) sessionStorage.setItem("classpage-draft/" + key,text);
      else sessionStorage.removeItem("classpage-draft/" + key);
    }
  } catch { /* In-memory drafts remain available if the browser declines storage. */ }
});
let activeEffort=null;
const messageSlider=effortSlider($("messageEffort"),"思考强度",true);
function showEffort(model,definition){
  const picker=$("effortPicker"),menu=$("messageEffort");
  const visible=!!model && !!definition?.levels?.length;
  picker.hidden=!visible;
  if(!visible){messageSlider.release();activeEffort=null;return;}
  const key="keye.effort/"+docId+"/"+definition.revision;
  if(activeEffort===key)return;
  activeEffort=key;
  const label=v=>v?(definition.labels[v]||v):"模型默认";
  menu.replaceChildren(new Option(label(""),""));
  for(const v of definition.levels)menu.append(new Option(label(v),v));
  let value=definition.value;
  try{
    const previous=sessionStorage.getItem(key);
    if(previous===""||definition.levels.includes(previous))value=previous;
  }catch{}
  menu.value=definition.levels.includes(value)?value:"";
  messageSlider.refresh();
  function describe(){
    picker.title="思考强度 · "+label(menu.value)+"。更改只影响后续消息，已排队的消息保持原档位。";
  }
  describe();
  menu.onchange=()=>{
    try{sessionStorage.setItem(key,menu.value)}catch{}
    describe();
  };
}
// Show one provider response at a time. Repeated input in past calls is not occupancy.
const contextMeter=(()=>{
  const ring=$("contextMeter"), tip=$("contextTip"), arc=ring.querySelector(".used");
  const label=tip.querySelector(".context-label"), ratio=tip.querySelector(".context-ratio");
  const count=tip.querySelector(".context-count");
  const format=n=>n.toLocaleString("en-US");
  let last="";
  function hide(){tip.hidden=true;}
  function show(){
    if(ring.hidden||!ring.getClientRects().length)return hide();
    tip.hidden=false;
    const r=ring.getBoundingClientRect(),w=tip.offsetWidth,h=tip.offsetHeight;
    tip.style.left=Math.max(8,Math.min(innerWidth-w-8,r.left+(r.width-w)/2))+"px";
    tip.style.top=(r.top>h+12?r.top-h-6:Math.min(innerHeight-h-8,r.bottom+6))+"px";
  }
  ring.addEventListener("pointerenter",show);
  ring.addEventListener("pointerleave",hide);
  ring.addEventListener("focus",show);
  ring.addEventListener("blur",hide);
  ring.addEventListener("click",show);
  ring.addEventListener("keydown",e=>{if(e.key==="Escape"){hide();e.stopPropagation();}});
  window.addEventListener("blur",hide);
  window.addEventListener("resize",hide);
  document.addEventListener("scroll",e=>{if(e.target===document)hide();},true);
  return function paint(model,definition){
    const reading=definition?.contextUsage,used=reading?.used;
    const size=reading?.window||definition?.contextWindow;
    const key=JSON.stringify([model,definition?.revision,reading,size]);
    if(last===key)return;
    last=key;
    ring.hidden=!model;
    if(!model)return hide();
    const known=Number.isSafeInteger(used)&&used>=0;
    const measured=known&&Number.isSafeInteger(size)&&size>0;
    const percent=measured?Math.min(100,100*used/size):0;
    ring.classList.toggle("has-usage",percent>0);
    ring.classList.toggle("near-limit",percent>=90);
    arc.style.strokeDasharray=percent+" 100";
    label.textContent=reading?.estimated?"上下文窗口 · 压缩后估算":reading?(reading.inputOnly?"上下文窗口 · 最近一轮输入":"上下文窗口 · 最近一轮"):"上下文窗口";
    if(measured){
      const n=Math.round(percent);
      ratio.textContent=percent>0 && n===0?"已用不足 1%（剩余超过 99%）":
        percent<100 && n===100?"已用超过 99%（剩余不足 1%）":n+"% 已用（剩余 "+(100-n)+"%）";
      count.textContent="已用 "+format(used)+" 标记，共 "+format(size);
    }else{
      ratio.textContent=known?"已用 "+format(used)+" 标记":reading?"接口未返回用量":"发送消息后显示用量";
      count.textContent=size?"共 "+format(size)+" 标记":known?"窗口大小未知":"";
    }
    if(!tip.hidden)show();
  };
})();
// Only the native worker owns these prompts. Never treat an answer as tool permission.
const renderNativeLoop=(()=>{
  const form=$("nativeQuestion"),plan=$("nativePlan");
  let token="",planKey="";
  function paintPlan(items){
    const key=JSON.stringify(items);
    if(key===planKey)return;
    planKey=key;
    plan.hidden=!items.length;
    if(!items.length){plan.open=false;return;}
    const done=items.filter(x=>x.status==="completed").length;
    const active=items.find(x=>x.status==="in_progress");
    plan.querySelector("summary").textContent="任务进度 "+done+"/"+items.length+(active?" · "+active.content:done===items.length?" · 计划已完成，正在核对":"");
    plan.querySelector("ol").replaceChildren(...items.map(x=>{
      const li=nodes("li",x.content);li.dataset.state=x.status;return li;
    }));
  }
  return function paint(definition){
    paintPlan(definition?.plan||[]);
    const pending=definition?.question;
    const id=pending?.token||"";
    if(token===id)return;
    token=id;
    form.replaceChildren();
    form.hidden=!id;
    if(!id)return;
    if($("chatPane").hidden)$("chatTab").click();
    const deck=docId;
    const fields=pending.items.map((q,i)=>{
      const group=nodes("fieldset");
      group.append(nodes("legend",q.question));
      for(const option of q.options){
        const label=nodes("label"),input=nodes("input");
        input.type=q.multi?"checkbox":"radio";input.name="choice-"+i;input.value=option;
        label.append(input,document.createTextNode(option));group.append(label);
      }
      const custom=nodes("textarea");custom.rows=2;custom.maxLength=4000;
      custom.placeholder=q.options.length?"补充说明或其他答案":"输入回答";
      custom.setAttribute("aria-label","问题 "+(i+1)+" 的回答");
      group.append(custom);form.append(group);
      return ()=>({id:q.id,selected:[...group.querySelectorAll("input:checked")].map(x=>x.value),custom:custom.value.trim()});
    });
    const error=nodes("div");error.setAttribute("role","alert");
    const buttons=nodes("div","","question-buttons"),skip=nodes("button","跳过"),submit=nodes("button","提交回答","primary");
    skip.type="button";submit.type="submit";buttons.append(skip,submit);form.append(error,buttons);
    const respond=async skipped=>{
      if(id!==token||deck!==docId||submit.disabled)return;
      const answers=fields.map(read=>read());
      if(!skipped&&answers.some(a=>!a.selected.length&&!a.custom)){
        error.textContent="请选择一项、填写回答，或跳过本次提问。";return;
      }
      skip.disabled=submit.disabled=true;
      try{
        await api("/api/agent/answer",{deck,token:id,answers:skipped?answers.map(a=>({id:a.id,selected:[]})):answers});
        if(token===id)form.hidden=true;
      }catch(e){error.textContent=e.message;skip.disabled=submit.disabled=false;}
    };
    skip.onclick=()=>respond(true);
    form.onsubmit=e=>{e.preventDefault();respond(false);};
    form.onkeydown=e=>e.stopPropagation();
  };
})();
let workerEffort=null;
let workerModel = "",
  workerDeck = "";
let scale = 1,
  drag = null,
  stopPlay = null,
  sending = false,
  refreshTicket = 0,
  noticeTimer;
const actor = (() => {
  let k = sessionStorage.studioActor;
  if (!k) {
    k = "编辑者-" + uuid().slice(0, 5);
    sessionStorage.studioActor = k;
  }
  return k;
})();
const slide = () => S.deck.slides[pageId],
  obj = (id) => slide().elements[id],
  source = (id) => "/asset/" + id;
const names = {
  text: "文本框",
  rect: "矩形",
  ellipse: "椭圆",
  arrow: "箭头",
  line: "线条",
  image: "图片",
  formula: "公式",
  table: "表格",
  chart: "图表",
  audio: "音频",
  video: "视频",
  component: "互动演示",
};
const effects = {
  appear: "出现",
  fade: "淡入",
  rise: "浮入",
  zoom: "缩放进入",
  pulse: "强调",
  exit: "淡出",
  flyout: "移出",
  ...Object.fromEntries(
    Object.entries(StudioCatalog.effects).map(([id, e]) => [id, e.label]),
  ),
  "custom-path": "自定义路径",
  component: "执行组件动作",
};
const triggers = { click: "点击时", with: "与上一项同时", after: "上一项之后" };
const transitions = {
  none: "无",
  fade: "淡入淡出",
  push: "推进",
  zoom: "缩放",
  ...Object.fromEntries(
    Object.entries(StudioCatalog.transitions).map(([id, e]) => [id, e.label]),
  ),
};
function toast(msg, duration = 4200) {
  $("toast").textContent = msg;
  $("toast").hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => ($("toast").hidden = true), duration);
}
function button(text, fn, cls = "") {
  const b = nodes("button", text, cls);
  b.onclick = () =>
    Promise.resolve()
      .then(fn)
      .catch((e) => toast(e.message));
  return b;
}
function section(root, title) {
  const s = nodes("div", "", "section");
  s.append(nodes("h3", title));
  root.append(s);
  return s;
}
function field(root, title, val, change, type = "text", choices = null) {
  const label = nodes("label", title),
    input = nodes(
      choices ? "select" : type === "textarea" ? "textarea" : "input",
    );
  if (choices) {
    for (const [k, v] of Object.entries(choices))
      input.append(new Option(v, k));
  } else if (type !== "textarea") input.type = type;
  input.value = val ?? "";
  if (root.closest("#designBody")) {
    if(!choices && (type==="text"||type==="number")){
      input.onkeydown=e=>{
        if(e.isComposing||e.keyCode===229||!["Enter","Escape"].includes(e.key))return;
        e.preventDefault();e.stopPropagation();
        if(e.key==="Escape" || type==="number" && !input.value.trim())input.value=val??"";
        if(!input.reportValidity())return;
        input.blur();
      };
    }
    input.title = choices ? title + " · " + (choices[val] || val) : type === "text" ? (val || title) : title;
  }
  input.setAttribute("aria-label", title);
  if (type === "number") input.step = "any";
  if (root.closest("#designBody")) {
    const initial = input.value;
    input.addEventListener("input", () => {
      input.toggleAttribute("data-modified", input.value !== initial);
      updateSaveStatus();
    });
    input.addEventListener("blur", () => {
      input.removeAttribute("data-modified");
      updateSaveStatus();
    });
  }
  const base = S.revision;
  input.onchange = () =>
    Promise.resolve(
      change(type === "number" ? Number(input.value) : input.value, base),
    ).catch((e) => toast(e.message));
  label.append(input);
  root.append(label);
  if (type==="color") StudioPalette.bind(input,title,title==="填充" ? ()=>change("transparent",base) : null);
  return input;
}
function openDialog(title) {
  stopInlinePreview?.();
  stopInlinePreview = null;
  $("dtitle").textContent = title;
  $("dialogbody").replaceChildren();
  $("dialogbody").scrollTop = 0;
  $("dialogActions").replaceChildren();
  if (!$("dialog").open) $("dialog").showModal();
  return $("dialogbody");
}
$("dismiss").onclick = () => $("dialog").close();
const set = (path, value) => ({ path, value }),
  del = (path) => ({ path, remove: true });
const pp = (...path) => ["slides", pageId, ...path],
  ep = (id, ...path) => pp("elements", id, ...path);
let openedRevision = 0;
function startHistory(state) {
  openedRevision = state.revision;
  state.canUndo = state.canRedo = false;
}
function pageAfterEdit(before, after, current, action) {
  const index = before.order.indexOf(current);
  if (!after.slides[current]) {
    // Undoing an insertion returns to its source. Deleting a page selects
    // the next one, or the previous page if the last page was removed.
    const next = action === "undo" ? index - 1 : index;
    return after.order[Math.max(0, Math.min(next, after.order.length - 1))];
  }
  if (action === "undo" || action === "redo") {
    const restored = after.order.filter(id => !before.slides[id]);
    if (restored.length === 1 && after.order.length === before.order.length + 1 &&
        Math.abs(after.order.indexOf(restored[0]) - after.order.indexOf(current)) === 1) {
      return restored[0];
    }
  }
  return current;
}
async function refresh(force = false, opening = false, localChange = null) {
  const key = docId,
    ticket = ++refreshTicket,
    cur = opening ? await api("/api/open/" + key, {}) : await api("/api/state/" + key+"?since="+openedRevision);
  if (key !== docId || ticket !== refreshTicket) return;
  if (opening) { startHistory(cur); syncInterrupted = false; saveErrors.delete(key); }
  else if (!force && S && cur.revision <= S.revision) return;
  const previous = S;
  S = cur;
  if (historyRevision !== null && historyRevision !== cur.revision && historyPanel.matches(":popover-open")) historyPanel.hidePopover();
  const action = localChange && localChange.page === pageId && localChange.revision === cur.revision &&
    localChange.base === previous?.revision && !viewingBoards ? localChange.op : null;
  const target = !opening && previous && (action || !S.deck.slides[pageId])
    ? pageAfterEdit(previous.deck, S.deck, pageId, action)
    : S.deck.slides[pageId] ? pageId : S.deck.order[0];
  if (target !== pageId) {
    changePageId(target);
    selected = [];
    region = null;
    step = 0;
  }
  selected = selected.filter((id) => obj(id));
  render(!force);
  if (opening && cur.fileWarning) toast(cur.fileWarning);
  if (!force && previous?.deck.slides[pageId]) {
    const before = previous.deck.slides[pageId],
      after = slide();
    const ids = new Set(
      after.order.filter(
        (id) =>
          JSON.stringify(before.elements[id]) !==
          JSON.stringify(after.elements[id]),
      ),
    );
    if (JSON.stringify(before.steps) !== JSON.stringify(after.steps))
      after.steps.forEach((s) => ids.add(s.target));
    for (const id of ids)
      if (!cur.agentEdited) $("canvas")
        .querySelector('[data-object="' + id + '"]')
        ?.classList.add("remote-change");
  }
}
let writes = Promise.resolve();
const failedWrites = new Set();
const saveHint = $("save").title;
const saveErrors = new Set();
let syncInterrupted = false;
function updateSaveStatus() {
  if (!S) return;
  // Server acknowledgement alone does not mean the bound HTMLPPT was saved.
  const changed = S.unsaved || failedWrites.has(docId) || StudioTextEditor.dirty ||
    $("designBody").querySelector("[data-modified]") || saveErrors.has(docId);
  const dirty = !!changed || sending;
  const state = dirty ? "有修改未保存" : "已保存";
  const detail = saveErrors.has(docId) ? "保存失败" : syncInterrupted ? "连接中断" : sending ? "正在同步" : "";
  const text = detail ? state + " · " + detail : state;
  const save = $("save");
  save.dataset.state = dirty ? "dirty" : "saved";
  save.title = text + " · " + saveHint;
  if ($("saved").textContent !== text) $("saved").textContent = text;
}
function command(op, opts = {}, base = S.revision) {
  const key = docId;
  if (["history","undo","redo"].includes(op)) opts = {...opts,since:openedRevision};
  const prior = (op==="undo"||op==="redo") && EditorCommands.takePending();
  const result = writes.then(() => {
    if(prior && (prior.stale || !prior.applied || prior.key!==key || key!==docId))return false;
    return commandNow(key,op,opts,prior?prior.base:base);
  });
  writes = result.catch(() => false);
  return result;
}
async function commandNow(key, op, opts, base, onCommit) {
  const page = pageId;
  sending = true;
  updateSaveStatus();
  try {
    const receipt=await api("/api/edit/" + key, {
      op,
      request: uuid(),
      actor,
      base,
      ...opts,
    });
    onCommit?.(receipt.revision);
    failedWrites.delete(key);
    if (docId === key) await refresh(true, false, {op, page, base, revision:receipt.revision});
    return true;
  } catch (e) {
    if (["history","undo","redo"].includes(op)) {
      if (docId === key) await refresh(true).catch(() => {});
      toast(e.message);
      return false;
    }
    failedWrites.add(key);
    if (docId === key) {
      updateSaveStatus();
      await refresh(true).catch(() => {});
    }
    if (e.status === 409 && docId === key && op === "edit") {
      const body = openDialog("编辑冲突");
      body.append(nodes("p", e.message));
      const retry = opts.edits.every(
        (v) =>
          !v.remove && ["string", "number", "boolean"].includes(typeof v.value),
      );
      if (retry) {
        for (const v of opts.edits) {
          const current = v.path.reduce((a, k) => a?.[k], S.deck);
          body.append(
            nodes("p", "当前：" + String(current).slice(0, 150)),
            nodes("p", "你的修改：" + String(v.value).slice(0, 150)),
          );
        }
        const ver = S.revision;
        $("dialogActions").append(
          button(
            "使用我的修改",
            async () => {
              $("dialog").close();
              await command(op, opts, ver);
            },
            "outline",
          ),
        );
      }
      $("dialogActions").append(button("保留当前内容", () => {
        failedWrites.delete(key);
        updateSaveStatus();
        $("dialog").close();
      }, "primary"));
    } else toast(e.message);
    return false;
  } finally {
    sending = false;
    updateSaveStatus();
  }
}
async function edit(edits, base) {
  return command("edit", { edits }, base);
}
let openingTicket = 0;
async function openDeck(id, leftCurrent=false) {
  const stay = () => {
    if ($("dialog").open) $("dialog").close();
    return false;
  };
  if (docId && window.keyeWindowRouting && (id === docId || await focusExistingDeck(id))) return stay();
  if (!leftCurrent && docId && id !== docId && !await requestLeave()) return false;
  // A second window may have opened the target while the save dialog was up.
  if (docId && await focusExistingDeck(id, true)) return stay();
  if (historyPanel.matches(":popover-open")) historyPanel.hidePopover();
  const ticket = ++openingTicket;
  let state;
  try { state = await api("/api/open/" + id, {}); }
  catch (error) {
    if (ticket === openingTicket) reportDeckWindow("failed", id);
    throw error;
  }
  if (ticket !== openingTicket) return;
  ++refreshTicket;
  if (areaMode || region) clearMark();
  if (viewingBoards) switchRail(false);
  boardIndex=0;
  AgentActivity.reset();
  $("workspace").classList.remove("side-closed");
  EditorCommands.reset();
  docId = id;
  syncInterrupted = false;
  saveErrors.delete(id);
  reportDeckWindow("opened", id, state.desktopPath);
  inspector = "chat";
  followChat = true;
  followedTop = 0;
  let initialScope = "auto", initialPage = state.deck.order[0];
  try {
    const remembered = JSON.parse(sessionStorage.getItem("keye-feedback-scope"));
    sessionStorage.removeItem("keye-feedback-scope");
    if (remembered?.docId === id && ["page","deck"].includes(remembered.mode) &&
        state.deck.order.includes(remembered.pageId)) {
      initialPage = remembered.pageId;
      initialScope = remembered.mode;
    }
  } catch { /* Storage may be unavailable. */ }
  setAuthoringScope(initialScope);
  startHistory(state);
  S = state;
  globalThis.KeyeDeckFonts?.activate(S.deck,source);
  if ($("editorSettings").open) $("editorSettings").close();
  $("settings").disabled = false;
  pageId = initialPage;
  selected = [];
  region = null;
  step = 0;
  if ($("dialog").open) $("dialog").close();
  const joining = SessionDock.enter(id);
  $("connectAgent").disabled = false;
  render();
  await joining;
  if (ticket !== openingTicket) return;
  AgentActivity.start(id);
  history.replaceState(null, "", workspaceURL(id));
  return true;
}
async function library() {
  const body = openDialog("幻灯片库"),
    actions = nodes("div", "", "buttonline");
  actions.append(
    button("＋ 新建", () => {
      const root = openDialog("新建幻灯片"),
        input = nodes("input");
      input.placeholder = "幻灯片名称";
      const options=nodes("div","","create-connect"), connection=ModelProfiles.creation(options);
      const create=button("创建",async()=>{
        const choice=connection.choice(), title=input.value.trim();
        if(!title || !choice || create.disabled)return;
        create.disabled=true;
        try {
          if(!await requestLeave())return;
          const {id}=await api("/api/create",{title});
          if(await openDeck(id,true))await creationMode(choice);
        } finally {create.disabled=false;}
      },"primary");
      root.append(input,options);
      $("dialogActions").append(create);
      input.focus();
    }),
    button("导入 PPT / HTMLPPT / HTML", () => $("file").click()),
    button("PPT 转 HTMLPPT", () => { $("dialog").close(); KeyeImports.show(); }),
    button("打开旧幻灯片目录", () => $("oldfolder").click()),
  );
  body.append(actions);
  const list = nodes("div", "", "importlist");
  body.append(list);
  for (const d of (await api("/api/home")).filter(item => !item.hidden)) {
    const b = button(d.title, () => openDeck(d.id), "deck-row");
    b.append(nodes("small", d.pages + " 页"));
    list.append(b);
  }
}
$("returnHome").onclick = (e) => {
  e.preventDefault();
  requestLeave().then(leave => { if (leave) location.assign(workspaceURL()); });
};
$("file").onchange = async (e) => {
  const files = Array.from(e.target.files);
  e.target.value = "";
  if (!files.length) return;
  if ($("dialog").open) $("dialog").close();
  if (files.length > 1 || !/\.html(ppt)?$/i.test(files[0].name))
    return KeyeImports.add(files, "open", files.length === 1);
  try {
    const res = await openHtmlFile(files[0]);
    if (!res.focused && await openDeck(res.id)) toast("幻灯片已导入");
  } catch (err) {
    toast(err.message);
  }
};
const b64 = (file) =>
  new Promise((ok, bad) => {
    const r = new FileReader();
    r.onload = () => ok(r.result.split(",")[1]);
    r.onerror = bad;
    r.readAsDataURL(file);
  });
$("oldfolder").onchange = async (e) => {
  try {
    const files = Array.from(e.target.files),
      html = files.filter((f) =>
        /^[^/]+\/[^/]+\.(html|htmlppt)$/i.test(f.webkitRelativePath),
      );
    if (html.length !== 1)
      throw Error("请选择包含一份 HTML 或 HTMLPPT 与 images 的幻灯片目录");
    const images = {};
    for (const f of files.filter((f) =>
      /\/images\/\d+\.png$/i.test(f.webkitRelativePath),
    ))
      images[f.name] = await b64(f);
    await openDeck((await importSlideFile(html[0], {"X-Studio-Open":"1"}, images)).id);
  } catch (err) {
    toast(err.message);
  } finally {
    e.target.value = "";
  }
};
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !stopPlay && !document.querySelector("dialog[open], #designRibbon :popover-open")) {
    if(viewingBoards){ switchRail(false); $("slideMode").focus(); return; }
    if (drag) {
      e.preventDefault();
      stopPointer();
      if (areaMode || region) cancelMark();
      paint();
    } else if (region || areaMode) {
      cancelMark();
    } else if ($("workspace").classList.contains("inspector-open")) {
      $("inspectorClose").click();
    }
  }
});
function changePageId(id, following = false) {
  if (pageId === id) return;
  activeAnimation=null; layerAnchor=null;
  if (drag) stopPointer();
  if (areaMode || region) clearMark();
  clearPendingEnter();
  pageId = id;
  // Following a whole-deck edit is not a manual request to narrow the next turn.
  if (!(following && authoringScope === "deck") && workspaceOptions.resetScopeOnPageChange !== false &&
      (authoringScope === "page" || authoringScope === "deck")) {
    setAuthoringScope("auto");
  }
}
function pickPage(id, following = false) {
  if (!following) AgentActivity.pause();
  if(viewingBoards)switchRail(false);
  changePageId(id, following);
  if (areaMode || region) clearMark();
  selected = [];
  step = 0;
  render();
}
const visualKeys = new WeakMap();
function visualKey(page) {
  let key = visualKeys.get(page);
  if (key === undefined) {
    key = JSON.stringify([
      page.order,
      page.elements,
      page.background,
      page.backdrop,
      page.webPage,
    ]);
    visualKeys.set(page, key);
  }
  return key;
}
let mountedPage = null,
  canvasSize = "";
let canvasStamp = null;
function render(preserveFocus = false) {
  document.title = S.deck.title + " · 可页";
  updateSaveStatus();
  $("undo").disabled = !S.canUndo;
  $("redo").disabled = !S.canRedo;
  $("pagepos").textContent =
    String(S.deck.order.indexOf(pageId) + 1).padStart(2, "0") +
    " / " +
    S.deck.order.length;
  $("pagelabel").textContent = $("pagelabel").title = slide().title;
  if (!slide().webPage) $("dimensions").textContent = S.deck.width + " × " + S.deck.height;
  $("pending").textContent =
    S.feedback.filter((f) => f.state === "pending").length || "";
  const focused = document.activeElement;
  drawThumbs();
  if(viewingBoards)renderBoards();
  const stamp = visualKey(slide());
  if (
    mountedDoc !== docId ||
    canvasSize !== S.deck.width + "/" + S.deck.height ||
    stamp !== canvasStamp ||
    mountedPage !== pageId ||
    region
  ) {
    paint();
  } else selectionPaint();
  if (!preserveFocus || !$("panelbody").contains(focused) || focused.closest(".layer-list,.timeline-list")) renderInspector();
  if (!preserveFocus || (!$("designBody").contains(focused) && !StudioTextEditor.active)) renderDesign();
  renderDock();
  AgentActivity.reposition();
}
const thumbObserver = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const pic = entry.target,
        id = pic.dataset.slide;
      if (!pic.isConnected || !S.deck.slides[id]) continue;
      const canvas = nodes("div");
      Classpage.mount(canvas, S.deck, S.deck.slides[id], source);
      pic.replaceChildren(canvas);
      Classpage.fit(canvas, pic, S.deck);
      thumbObserver.unobserve(pic);
    }
  },
  { root: $("thumbs"), rootMargin: "80px" },
);
const thumbEntries = new Map();
let viewingBoards=false,boardIndex=0,boardList=null;
const boardThumbObserver=new IntersectionObserver(entries=>{
  for(const entry of entries){
    const pic=entry.target;
    if(!entry.isIntersecting || !pic.isConnected || !viewingBoards)continue;
    const board=boardList[Number(pic.dataset.board)];
    if(!board)continue;
    const {width,height}=board.width?board:S.deck;
    const c=nodes("canvas"),ratio=Math.min(2*pic.clientWidth/width,720/width,480/height);
    c.width=Math.max(1,Math.round(width*ratio));
    c.height=Math.max(1,Math.round(height*ratio));
    const g=c.getContext("2d");
    g.imageSmoothingQuality="high";
    g.scale(c.width/width,c.height/height);
    for(const key of board.order){
      const o=board.elements[key];
      g.save();
      if(o.ink.masks.length){
        g.translate(o.x+o.w/2,o.y+o.h/2);g.rotate(o.rotation*Math.PI/180);
        g.drawImage(inkCanvas(o),-o.w/2,-o.h/2,o.w,o.h);
      }else{
        const m=inkMatrix(o);
        g.transform(m.a,m.b,m.c,m.d,m.e,m.f);
        g.strokeStyle=g.fillStyle=o.color;
        g.lineWidth=Math.max(o.size,2/ratio);
        g.lineCap=g.lineJoin="round";
        g.beginPath();traceInk(g,o.ink.points,0,true);g.stroke();
      }
      g.restore();
    }
    pic.replaceChildren(c);
    boardThumbObserver.unobserve(pic);
  }
},{root:$("boardThumbs"),rootMargin:"80px"});
function fitBoardPreview(){
  const board=boardList?.[boardIndex];
  if(viewingBoards && board)Classpage.fit($("savedBoard"),$("boardHolder"),board.width?board:S.deck);
}
new ResizeObserver(fitBoardPreview).observe($("boardHolder"));
function renderBoards(){
  const list=$("boardThumbs"),boards=S.deck.boards || [];
  boardIndex=Math.min(boardIndex,Math.max(0,boards.length-1));
  if(boardList!==boards){
    boardList=boards;
    boardThumbObserver.disconnect();
    list.replaceChildren();
    for(const [i,board] of boards.entries()){
      const title="黑板 "+(i+1);
      const thumb=button("",()=>{boardIndex=i;renderBoards();},"thumb");
      thumb.setAttribute("aria-label",title);
      const pic=nodes("span","","pic");
      pic.dataset.board=i;
      pic.style.aspectRatio=(board.width||S.deck.width)+"/"+(board.height||S.deck.height);
      thumb.append(pic,nodes("span",title,"caption"));
      list.append(thumb);
      boardThumbObserver.observe(pic);
    }
  }
  const preview=$("savedBoard");
  $("noBoards").hidden=!!boards.length;
  preview.hidden=!boards.length;
  $("boardPosition").textContent=boards.length?"黑板 "+(boardIndex+1)+" / "+boards.length:"黑板";
  if(!boards.length){preview.replaceChildren();return;}
  const old=list.querySelector("[aria-current]");
  old?.removeAttribute("aria-current");
  old?.classList.remove("on");
  const active=list.children[boardIndex];
  active.classList.add("on");active.setAttribute("aria-current","page");
  active.scrollIntoView({block:"nearest"});
  const board=boards[boardIndex];
  Classpage.mount(preview,board.width?board:S.deck,boardSheet(board));
  fitBoardPreview();
}
function switchRail(show){
  if(!S || show===viewingBoards)return;
  viewingBoards=show;
  if(show){
    if (areaMode || region) cancelMark();
    showInspector(false);
    dismissDesign();
    EditorPreview.reset();stopInlinePreview?.();stopInlinePreview=null;
    if(thumbMenu.matches(":popover-open"))thumbMenu.hidePopover();
  }
  $("workspace").classList.toggle("view-boards",show);
  $("slideMode").setAttribute("aria-pressed",String(!show));
  $("boardMode").setAttribute("aria-pressed",String(show));
  $("slideRail").setAttribute("aria-label",show?"黑板导航":"幻灯片导航");
  $("boardThumbs").hidden=$("boardViewer").hidden=!show;
  if(show)renderBoards();
  else {
    boardThumbObserver.disconnect();
    $("savedBoard").replaceChildren();$("boardThumbs").replaceChildren();
    boardList=null;resize();
  }
}
$("slideMode").onclick=()=>switchRail(false);
$("boardMode").onclick=()=>switchRail(true);
$("leaveBoardView").onclick=()=>{switchRail(false);$("slideMode").focus();};
$("railMode").onkeydown=e=>{
  if(!["ArrowLeft","ArrowRight"].includes(e.key))return;
  e.preventDefault();e.stopPropagation();
  switchRail(e.key==="ArrowRight");
  $(viewingBoards?"boardMode":"slideMode").focus();
};
const thumbMenu = $("thumbMenu");
const removeThumbItem = thumbMenu.querySelector('[data-page-action="delete"]');
let railDeck = null,
  activeThumb = null;
function markThumb(id, active) {
  const entry = thumbEntries.get(id);
  if (!entry) return;
  entry.button.classList.toggle("on", active);
  entry.button.tabIndex = active ? 0 : -1;
  if (active) entry.button.setAttribute("aria-current", "page");
  else entry.button.removeAttribute("aria-current");
}
function drawThumbs() {
  const rail = $("thumbs"),
    deck = S.deck;
  if (railDeck !== deck) {
    for (const [id, entry] of thumbEntries) {
      if (!deck.slides[id]) {
        thumbObserver.unobserve(entry.pic);
        entry.button.remove();
        thumbEntries.delete(id);
      }
    }
    for (const [i, id] of deck.order.entries()) {
      let entry = thumbEntries.get(id);
      if (!entry) {
        const b = button("", () => pickPage(id), "thumb"),
          num = nodes("span", "", "num");
        const wrap = nodes("span"),
          pic = nodes("span", "", "pic"),
          caption = nodes("span", "", "caption");
        wrap.style.minWidth = 0;
        b.dataset.slide = id;
        b.draggable=true;
        b.title="拖动调整页序，右键查看更多操作";
        b.setAttribute("aria-haspopup", "menu");
        pic.dataset.slide = id;
        wrap.append(pic, caption);
        b.append(num, wrap);
        entry = { button: b, num, pic, caption };
        thumbEntries.set(id, entry);
      }
      const slide = deck.slides[id];
      const stamp = visualKey(slide);
      if (entry.stamp !== stamp || entry.aspect !== deck.width / deck.height) {
        entry.aspect = deck.width / deck.height;
        entry.stamp = stamp;
        entry.pic.style.aspectRatio = deck.width + "/" + deck.height;
        thumbObserver.unobserve(entry.pic);
        thumbObserver.observe(entry.pic);
      }
      entry.num.textContent = String(i + 1).padStart(2, "0");
      entry.caption.textContent = slide.title;
      entry.button.setAttribute(
        "aria-label",
        "第 " + (i + 1) + " 页 " + slide.title,
      );
      if (rail.children[i] !== entry.button)
        rail.insertBefore(entry.button, rail.children[i] || null);
      markThumb(id, id === pageId);
    }
    railDeck = deck;
  }
  if (activeThumb !== pageId) {
    markThumb(activeThumb, false);
    markThumb(pageId, true);
    activeThumb = pageId;
    if (!viewingBoards) thumbEntries.get(pageId)?.button.scrollIntoView({block:"nearest",inline:"nearest"});
  }
  if (thumbMenu.matches(":popover-open")) {
    if (thumbMenu.dataset.deck !== docId || thumbMenu.dataset.slide !== pageId) thumbMenu.hidePopover();
    else removeThumbItem.disabled = deck.order.length === 1;
  }
}
function openThumbMenu(thumb, x, y) {
  const id = thumb.dataset.slide;
  if (!S?.deck.slides[id]) return;
  if (id !== pageId) pickPage(id);
  thumb.focus({preventScroll:true});
  thumbMenu.dataset.deck = docId;
  thumbMenu.dataset.slide = id;
  removeThumbItem.disabled = S.deck.order.length === 1;
  thumbMenu.showPopover();
  thumbMenu.style.left = Math.max(0, Math.min(x, innerWidth - thumbMenu.offsetWidth - 4)) + "px";
  thumbMenu.style.top = Math.max(0, Math.min(y, innerHeight - thumbMenu.offsetHeight - 4)) + "px";
  thumbMenu.querySelector("button").focus({preventScroll:true});
}
$("thumbs").addEventListener("contextmenu", e => {
  const thumb = e.target.closest("button.thumb");
  if (!thumb) return;
  e.preventDefault();
  openThumbMenu(thumb, e.clientX, e.clientY);
});
async function renameSlide(deck, id) {
  if (!await finishEdits() || deck !== docId || id !== pageId || !slide()) return;
  const base = S.revision, original = slide().title;
  const body = openDialog("重命名幻灯片");
  const label = nodes("label", "页标题"), input = nodes("input");
  input.id = "renameSlide";
  input.type = "text";
  input.maxLength = 500;
  input.value = original;
  label.append(input);
  body.append(label);
  const dialog = $("dialog");
  const cancel = button("取消", () => dialog.close(), "outline");
  const accept = button("确定", async () => {
    if (accept.disabled || !dialog.open || !input.isConnected) return;
    const title = input.value.trim();
    if (!title) { input.focus(); return; }
    dialog.close();
    if (deck !== docId || id !== pageId || !S.deck.slides[id] || S.revision !== base) {
      toast("幻灯片已变化，请重新命名");
      return;
    }
    if (title !== original) await edit([set(["slides", id, "title"], title)], base);
    if (docId === deck && pageId === id && !dialog.open) thumbEntries.get(id)?.button.focus({preventScroll:true});
  }, "primary");
  input.oninput = () => { accept.disabled = !input.value.trim(); };
  input.oninput();
  input.onkeydown = event => {
    if (event.key === "Enter" && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      accept.click();
    }
  };
  $("dialogActions").append(cancel, accept);
  input.focus();
  input.select();
}
thumbMenu.onclick = async e => {
  const item = e.target.closest("[data-page-action]");
  if (!item || item.disabled) return;
  const {deck, slide:id} = thumbMenu.dataset;
  thumbMenu.hidePopover();
  if (docId !== deck || pageId !== id || !S.deck.slides[id]) return;
  const action = item.dataset.pageAction;
  if (action === "rename") return renameSlide(deck, id);
  if (action === "delete") await deletePage();
  else await addPage(action === "copy");
  if (docId === deck && (document.activeElement === document.body || document.activeElement.closest("#thumbs"))) {
    thumbEntries.get(pageId)?.button.focus();
  }
};
thumbMenu.onkeydown = e => {
  e.stopPropagation();
  const items = [...thumbMenu.querySelectorAll("button:enabled")];
  const i = items.indexOf(document.activeElement);
  if (e.key === "Escape" || e.key === "Tab") {
    thumbMenu.hidePopover();
    thumbEntries.get(pageId)?.button.focus();
    if (e.key === "Escape") e.preventDefault();
  } else if (["ArrowDown","ArrowUp","Home","End"].includes(e.key)) {
    e.preventDefault();
    const next = {ArrowDown:i+1, ArrowUp:i-1, Home:0, End:items.length-1}[e.key];
    items[(next + items.length) % items.length].focus();
  }
};
$("thumbs").addEventListener("keydown", (e) => {
  if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
    const thumb = e.target.closest("button.thumb");
    if (!thumb) return;
    e.preventDefault();
    const rect = thumb.getBoundingClientRect();
    openThumbMenu(thumb, rect.left + 12, rect.bottom);
    return;
  }
  if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;
  e.preventDefault();
  const order = S.deck.order,
    idx = order.indexOf(pageId);
  const n =
    e.key === "Home"
      ? 0
      : e.key === "End"
        ? order.length - 1
        : Math.max(
            0,
            Math.min(order.length - 1, idx + (e.key === "ArrowUp" ? -1 : 1)),
          );
  pickPage(order[n]);
  thumbEntries.get(pageId).button.focus();
});
function resize() {
  if (!S) return;
  scale = EditorLayout.fit(S.deck);
  EditorRotation.position();
  AgentActivity.reposition();
  if (slide().webPage) $("dimensions").textContent = "网页 · "+$("holder").clientWidth+" × "+$("holder").clientHeight;
}
function selectionPaint() {
  for (const box of $("canvas").querySelectorAll("[data-object]"))
    box.classList.toggle("selected", selected.includes(box.dataset.object));
  EditorPreview.positionGrips();
  EditorCommands.handles();
  EditorRotation.position();
  $("selectionStatus").textContent = selected.length
    ? "已选 " + selected.length + " 个对象"
    : "";
}
// Keep a small set of detached, non-playing pages for repeated comparisons.
const recentPages = new Map();
let mountedDoc = null, settleEntry = null;
function paint() {
  const entering = mountedDoc !== docId || mountedPage !== pageId;
  settleEntry?.();
  settleEntry = null;
  EditorPreview.reset();
  const canvas = $("canvas"),
    key = pageId,
    stamp = visualKey(slide());
  if (docId !== mountedDoc) {
    recentPages.clear();
  } else if (
    mountedPage !== pageId &&
    canvasStamp &&
    canvas.childElementCount <= 250 &&
    !canvas.querySelector("video,audio,iframe,.editor-component")
  ) {
    const fragment = document.createDocumentFragment();
    for (const layer of Array.from(canvas.children)) {
      if (layer.classList.contains("layer")) {
        layer.classList.remove("remote-change", "selected");
        fragment.append(layer);
      }
    }
    recentPages.delete(mountedPage);
    recentPages.set(mountedPage, { stamp: canvasStamp, fragment });
    if (recentPages.size > 3)
      recentPages.delete(recentPages.keys().next().value);
  }
  const cached = recentPages.get(key);
  recentPages.delete(key);
  if (cached && cached.stamp === stamp) {
    Classpage.styleCanvas(canvas, S.deck, slide(), source);
    canvas.replaceChildren(cached.fragment);
  } else Classpage.mount(canvas, S.deck, slide(), source, false, false, true, {deck:docId,page:pageId});
  EditorPreview.mount(canvas);
  if (entering) settleEntry = Classpage.enterStack(canvas, slide());
  paintMarkTools();
  mountedDoc = docId;
  canvasStamp = stamp;
  mountedPage = pageId;
  selectionPaint();
  if (drag?.kind === "box" && drag.moved) drag.marquee = selectionBox(drag.bounds);
  else if (drag?.kind === "region") drag.marquee = marquee(drag.bounds, drag.points);
  else if (region) marquee(region, regionPath);
  const size = S.deck.width + "/" + S.deck.height;
  canvasSize = size;
  resize();
}
function marquee(bounds, points) {
  if (!points) {
    const box = nodes("div", "", "marquee");
    drawMark(box, bounds);
    $("canvas").append(box);
    return box;
  }
  const svg = document.createElementNS("http://www.w3.org/2000/svg","svg");
  svg.setAttribute("class","marquee free-mark");
  svg.setAttribute("aria-hidden","true");
  svg.append(document.createElementNS(svg.namespaceURI,"polygon"));
  drawMark(svg, bounds, points);
  $("canvas").append(svg);
  return svg;
}
function drawMark(node, bounds, points) {
  if (points) {
    node.firstElementChild.setAttribute("points", points.join(" "));
  } else {
    const [x,y,w,h] = bounds;
    Object.assign(node.style,{left:x+"px",top:y+"px",width:w+"px",height:h+"px"});
  }
}
function markPoint(d, x, y) {
  const clip = (v, limit) => Math.round(Math.max(0,Math.min(v,limit)));
  return [clip(x,S.deck.width),clip(y,d.rect.height/d.scale)];
}
function traceMark(d, event) {
  const x = (event.clientX-d.rect.left)/d.scale, y = (event.clientY-d.rect.top)/d.scale;
  const next = markPoint(d,x,y);
  const last = d.points.at(-1);
  if (last && Math.hypot(next[0]-last[0],next[1]-last[1])*d.scale < 1.5) return;
  // Bound long pen strokes while keeping the same contour for display and delivery.
  if (d.points.length >= 256) d.points = d.points.filter((_,i)=>i%2===0);
  d.points.push(next);
}
function markBounds(points) {
  const xs=points.map(p=>p[0]), ys=points.map(p=>p[1]);
  const x=Math.min(...xs),y=Math.min(...ys);
  return [x,y,Math.max(...xs)-x,Math.max(...ys)-y];
}
function finishMark(bounds, points = null) {
  const [, , w, h] = bounds;
  if (!w || !h || Math.max(w,h)*scale < 4) return cancelMark();
  if (points) {
    const [x,y] = points[0];
    const distinct = points.find(p=>p[0]!==x || p[1]!==y);
    if (!distinct || !points.some(([a,b])=>(distinct[0]-x)*(b-y)!==(distinct[1]-y)*(a-x))) {
      cancelMark();
      return toast("请用任意标记圈出一个区域");
    }
  }
  selected = [];
  markPriorScope ??= authoringScope;
  setAuthoringScope("page");
  markKind = points ? "freehand" : "rect";
  region = bounds;
  regionPath = points;
  areaMode = false;
  paintMarkTools();
  render();
}
new ResizeObserver(resize).observe($("holder"));
let thumbnailWidth = 0;
new ResizeObserver(([entry]) => {
  if (!S || entry.contentRect.width === thumbnailWidth) return;
  thumbnailWidth = entry.contentRect.width;
  for (const c of $("thumbs").querySelectorAll(".pic .slide-canvas"))
    Classpage.fit(c, c.parentElement, S.deck);
}).observe($("thumbs"));
function choose(ids, fromTimeline=false) {
  if (!fromTimeline) activeAnimation=null;
  if (region || areaMode) clearMark();
  selected = ids;
  selectionPaint();
  if (inspector === "layers") {
    const list=$("panelbody").querySelector(".layer-list");
    list?.syncSelection();
    if (ids.length===1 && !list?.contains(document.activeElement))
      list?.querySelector(".on")?.scrollIntoView({block:"nearest",inline:"nearest"});
  } else {
    renderInspector();
    if (!fromTimeline && inspector==="time")
      $("panelbody").querySelector(".current .step-pick")?.scrollIntoView({block:"nearest",inline:"nearest"});
  }
  renderDesign();
  renderDock();
}
function paintMarkTools() {
  const marking = areaMode || !!region || drag?.kind==="region";
  $("canvas").classList.toggle("selecting-area", marking);
  for (const button of [$("rectMark"), $("freeMark")]) {
    const active = marking && button.id === (markKind==="freehand" ? "freeMark" : "rectMark");
    button.setAttribute("aria-pressed", String(active));
  }
  $("markShortcut").hidden = !!region;
  $("cancelMarkButton").hidden = !region;
}
function clearMark() {
  if (drag?.kind==="region") stopPointer();
  region = null;
  regionPath = null;
  areaMode = false;
  $("canvas").querySelector(".marquee")?.remove();
  if (markPriorScope !== null) {
    const previous = markPriorScope;
    markPriorScope = null;
    setAuthoringScope(previous);
  }
  paintMarkTools();
}
function cancelMark() {
  clearMark();
  renderDock();
}
function startMark(kind) {
  if (!S || viewingBoards || drag) return;
  if (region) return toast("请先发送或按 Ctrl+D 取消当前标记");
  if (areaMode && markKind===kind) return cancelMark();
  choose([]);
  markKind = kind;
  markPriorScope = authoringScope;
  setAuthoringScope("page");
  areaMode = true;
  paintMarkTools();
  renderDock();
}
$("cancelMarkButton").onclick = () => {
  cancelMark();
  $("holder").focus({preventScroll:true});
};
$("rectMark").onclick = () => startMark("rect");
$("freeMark").onclick = () => startMark("freehand");
document.addEventListener("keydown", e => {
  if (!S || stopPlay || e.isComposing || (!areaMode && !region && drag?.kind!=="region") ||
      document.querySelector("dialog[open],:popover-open")) return;
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase()==="d") {
    e.preventDefault();
    e.stopImmediatePropagation();
    cancelMark();
  }
}, true);
$("holder").oncontextmenu = event => {
  if (areaMode || region) {event.preventDefault();return;}
  if (!EditorPreview.context(event)) EditorCommands.context(event);
};
function coord(ev) {
  const r = $("canvas").getBoundingClientRect();
  return [(ev.clientX - r.left) / scale, (ev.clientY - r.top) / scale];
}
$("holder").onpointerdown = (e) => {
  const viewport = $("holder");
  if (e.target === viewport) {
    const bounds = viewport.getBoundingClientRect();
    if (e.clientX >= bounds.left + viewport.clientWidth || e.clientY >= bounds.top + viewport.clientHeight) return;
  }
  if (e.target.closest("#rotateHandle")) {
    e.preventDefault();
    if (!S || drag || !e.isPrimary || e.button !== 0 || StudioTextEditor.active || sending) return;
    viewport.focus({preventScroll:true});
    drag = EditorRotation.begin(e);
    if (drag) capturePointer(e);
    return;
  }
  if (!S || e.button !== 0 || drag || e.target.closest("input,textarea,.rt-editing")) return;
  if (region) {
    if (!e.altKey || e.ctrlKey || e.metaKey) return;
    // Detach the previous bounds before capturing the replacement. An earlier
    // send can finish while the user is drawing the next message's mark.
    clearMark();
  }
  // Decide at pointer-down. Releasing Alt before the mouse must not change the gesture.
  const area = areaMode || (e.altKey && !e.ctrlKey && !e.metaKey);

  const at = coord(e);
  let box = e.target.closest("[data-object]");
  // Live controls report selection from inside their iframe. An inert preview
  // (auto or step) cannot send that message, so let the layer handle the click.
  if (!area && e.button === 0 && box?.classList.contains("editor-component") &&
      e.target.closest(".visual")?.querySelector("iframe.component-frame:not([inert])")) return;
  if (box?.classList.contains("ink-object")) {
    // Transparent parts of a stroke's rectangular bounds do not hide other objects.
    const candidates = document.elementsFromPoint(e.clientX,e.clientY)
      .filter(n=>n.matches("#canvas > .layer[data-object]"));
    box = candidates.find(node => {
      if (!node.classList.contains("ink-object")) return true;
      const object = obj(node.dataset.object), bounds = node.getBoundingClientRect();
      if (selected.includes(node.dataset.object) && e.clientX > bounds.right-10 && e.clientY > bounds.bottom-10) return true;
      const p = inkMatrix(object).inverse().transformPoint({x:at[0],y:at[1]});
      const [x,y,w,h] = object.ink.view, c = node.querySelector("canvas");
      const px = Math.floor((p.x-x)*c.width/w), py = Math.floor((p.y-y)*c.height/h);
      return c.getContext("2d").getImageData(px-1,py-1,3,3).data.some((v,i)=>i%4===3 && v>0);
    });
  }
  const id = box?.dataset.object;
  if (!area && EditorCommands.brushClick(id)) { e.preventDefault(); return; }
  viewport.focus({preventScroll:true});
  if (area) {
    if (selected.length) choose([]);
    const points = areaMode && markKind==="freehand" ? [] : null;
    if (!areaMode) markKind = "rect";
    drag = { kind:"region", at, points, bounds:[at[0], at[1], 0, 0], base:S.revision };
    // A temporary Alt drag can cross a live iframe before its pointer capture
    // reaches the renderer. Keep the frame inert until the parent gets pointerup.
    paintMarkTools();
    drag.marquee = marquee(drag.bounds, points);
    capturePointer(e);
    if (points) traceMark(drag,e);
    return;
  } else if (id) {
    const edge=e.target.closest(".scale-dot")?.dataset.edge;
    const r = box.getBoundingClientRect(),
      resizing = !!edge ||
        !e.target.closest(".component-grip") && selected.includes(id) &&
        e.clientX > r.right - 10 &&
        e.clientY > r.bottom - 10;
    const copy = e.ctrlKey && !resizing, previous = [...selected];
    const textClick = !resizing && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey &&
      previous.length===1 && previous[0]===id && obj(id).type==="text" &&
      !obj(id).pptTableLocked && !StudioTextEditor.active && !sending &&
      e.clientX>r.left+4 && e.clientX<r.right-4 && e.clientY>r.top+4 && e.clientY<r.bottom-4;
    const members = obj(id).group ? slide().order.filter(k=>obj(k).group===obj(id).group) : [id];
    if (!resizing && !copy && e.shiftKey && !selected.includes(id)) {
      choose([...new Set([...selected,...members])]);
    } else if (!selected.includes(id)) choose(members);
    drag = {
      kind: resizing ? "resize" : "move",
      at,
      base: S.revision,
      ids: [...selected],
      delta: [0, 0],
      edge, copy, previous, toggle: !resizing && (copy || (e.shiftKey && previous.includes(id))),
      members, textClick, clicked:id, constrained:e.shiftKey && previous.includes(id),
    };
  } else {
    // Start only on empty space. Keep object drags, touch scrolling and AI marks separate.
    if (e.pointerType === "touch") { choose([]); return; }
    drag = {kind:"box", at, previous:[...selected], extend:e.shiftKey || e.ctrlKey || e.metaKey};
    $("canvas").classList.add("box-selecting");
  }
  capturePointer(e);
};
function capturePointer(e) {
  drag.rect = $("canvas").getBoundingClientRect();
  drag.scale = scale;
  drag.pointer = e.pointerId;
  if (drag.kind === "move" || drag.kind === "resize") {
    $("canvasSpace").classList.add("positioning");
    drag.nodes = Array.from(
      $("canvas").querySelectorAll(".layer.selected"),
      (n) => [n.dataset.object, n],
    );
    if (drag.kind === "resize") {
      drag.boxes = new Map();
      drag.limits = new Map(drag.nodes.map(([id, node]) => [id, EditorCommands.textBounds(obj(id), node)]));
    }
    if (drag.kind === "move" && workspaceOptions.autoSnap !== false) {
      drag.guides = guideGeometry(drag.ids);
      drag.lines = {};
      for (const axis of ["x", "y"]) {
        const g = nodes("i", "", "align-guide guide-" + axis);
        g.hidden = true;
        $("canvas").append(g);
        drag.lines[axis] = g;
      }
    }
  }
  $("canvas").setPointerCapture(e.pointerId);
  e.preventDefault();
}
function edges(o) {
  const radians = (o.rotation * Math.PI) / 180;
  const w =
    Math.abs(o.w * Math.cos(radians)) + Math.abs(o.h * Math.sin(radians));
  const h =
    Math.abs(o.w * Math.sin(radians)) + Math.abs(o.h * Math.cos(radians));
  const cx = o.x + o.w / 2,
    cy = o.y + o.h / 2;
  return { x: [cx - w / 2, cx, cx + w / 2], y: [cy - h / 2, cy, cy + h / 2] };
}
function selectionBox(bounds) {
  const box = marquee(bounds);
  box.classList.add("object-box");
  return box;
}

function finishSelectionBox(d) {
  if (!d.moved) return choose(d.extend ? d.previous : []);
  const [x,y,w,h] = d.bounds;
  const members = new Set(), partial = new Set();
  const tolerance = 1e-6; // Ignore floating point noise at exact edges, not a partial pixel.
  for (const id of slide().order) {
    const o = obj(id);
    if (o.pptHidden) continue;
    const r = edges(o);
    if (r.x[0] >= x-tolerance && r.y[0] >= y-tolerance &&
        r.x[2] <= x+w+tolerance && r.y[2] <= y+h+tolerance) members.add(id);
    else if (o.group) partial.add(o.group);
  }
  const contained = [...members].filter(id => !partial.has(obj(id).group));
  choose(d.extend ? [...new Set([...d.previous.filter(id=>obj(id)), ...contained])] : contained);
}

function guideGeometry(ids) {
  const height = slide().webPage ? parseFloat($("canvas").style.height) : S.deck.height;
  const active = new Set(ids),
    fixed = {
      x: [0, S.deck.width / 2, S.deck.width],
      y: [0, height / 2, height],
    };
  const moving = { x: [], y: [] };
  for (const id of slide().order) {
    const points = edges(obj(id)),
      target = active.has(id) ? moving : fixed;
    for (const axis of ["x", "y"]) target[axis].push(...points[axis]);
  }
  for (const axis of ["x", "y"]) {
    const lo = Math.min(...moving[axis]),
      hi = Math.max(...moving[axis]);
    moving[axis] = [lo, (lo + hi) / 2, hi];
  }
  return { fixed, moving };
}
function snapDelta(d, axis, delta) {
  const line = d.lines[axis];
  line.hidden = true;
  if (Math.abs(delta) < 1) return delta;
  let best = 4 / d.scale,
    offset = 0,
    aligned = null;
  for (const edge of d.guides.moving[axis])
    for (const target of d.guides.fixed[axis]) {
      const diff = target - (edge + delta);
      if (Math.abs(diff) < best) {
        best = Math.abs(diff);
        offset = diff;
        aligned = target;
      }
    }
  if (aligned !== null) {
    line.hidden = false;
    line.style[axis === "x" ? "left" : "top"] = aligned + "px";
  }
  return delta + offset;
}
let frame = 0,
  latestPoint = null;
function flushPointer() {
  frame = 0;
  if (!drag || !latestPoint) return;
  const d = drag,
    { clientX, clientY, shiftKey } = latestPoint;
  latestPoint = null;
  if (d.kind === "rotate") return EditorRotation.preview(d,{clientX,clientY,shiftKey});
  const x = (clientX - d.rect.left) / d.scale,
    y = (clientY - d.rect.top) / d.scale;
  const [a, b] = d.at;
  if (d.kind === "box") {
    if (!d.moved && Math.hypot(x-a,y-b)*d.scale < 4) return;
    d.moved = true;
    d.bounds = markBounds([d.at,[x,y]]);
    if (!d.marquee) d.marquee = selectionBox(d.bounds);
    else drawMark(d.marquee,d.bounds);
    return;
  }
  if (d.kind === "region") {
    if (d.points) traceMark(d,{clientX,clientY});
    d.bounds = markBounds(d.points || [markPoint(d,a,b),markPoint(d,x,y)]);
    drawMark(d.marquee, d.bounds, d.points);
    return;
  }
  let dx = Math.round(x - a),
    dy = Math.round(y - b);
  if (d.kind === "move" && !d.moved) {
    if ((d.toggle || d.textClick) && Math.hypot(x-a,y-b)*d.scale < 4) return;
    d.moved = true;
  }
  if (d.kind === "move" && shiftKey && (d.constrained || !d.toggle || d.copy)) {
    if (Math.abs(dx)>=Math.abs(dy))dy=0;
    else dx=0;
  }
  if (d.guides) {
    dx = snapDelta(d, "x", dx);
    dy = snapDelta(d, "y", dy);
  }
  d.delta = [dx, dy];
  for (const [id, node] of d.nodes) {
    const o = obj(id);
    if (d.kind === "move") {
      node.style.translate = dx + "px " + dy + "px";
      continue;
    }
    const limit = d.limits.get(id);
    let box;
    if (d.edge) box = EditorCommands.scaleBox(o, d.edge, dx, dy, shiftKey, limit);
    else {
      const w = Math.max(1, o.w + dx), h = Math.max(1, o.h + dy);
      box = limit ? limit(w, h) : { w, h };
    }
    d.boxes.set(id, box);
    if (d.edge) {
      // Native Office surfaces may have a sub-pixel translation baked into
      // transform. Move from their actual CSS origin, not from that offset.
      if (!d.origin) d.origin = [parseFloat(node.style.left), parseFloat(node.style.top)];
      node.style.left = d.origin[0] + (box.x - o.x) + "px";
      node.style.top = d.origin[1] + (box.y - o.y) + "px";
    }
    Object.assign(node.style, {width:box.w+"px", height:box.h+"px"});
    const body = limit && node.querySelector(".visual > .rt-body");
    if (body) {
      if (box.textFrameScale) body._frameScale = box.textFrameScale;
      StudioRichText.fit(body);
    }
  }
}
$("canvas").onpointermove = (e) => {
  if (!drag || e.pointerId !== drag.pointer) return;
  if (drag.points) traceMark(drag,e);
  latestPoint = e;
  if (!frame) frame = requestAnimationFrame(flushPointer);
};
function stopPointer() {
  canvasStamp = null;
  cancelAnimationFrame(frame);
  frame = 0;
  latestPoint = null;
  drag?.marquee?.remove();
  if (drag?.lines) Object.values(drag.lines).forEach((n) => n.remove());
  const previous = drag;
  drag = null;
  if (previous?.kind==="box") $("canvas").classList.remove("box-selecting");
  if (previous?.kind==="region") paintMarkTools();
  $("canvasSpace").classList.remove("positioning");
  if (previous?.kind === "rotate") EditorRotation.end(previous);
}
$("canvas").onpointerup = (e) => {
  if (!drag || e.pointerId !== drag.pointer) return;
  latestPoint = e;
  cancelAnimationFrame(frame);
  flushPointer();
  const d = drag;
  stopPointer();
  if (d.kind === "box") return finishSelectionBox(d);
  if (d.kind === "rotate") return EditorRotation.commit(d);
  if (d.kind === "region") {
    EditorPreview.suppressContext();
    finishMark(d.bounds, d.points);
    return;
  }
  if (!d.moved && d.textClick && d.base===S.revision && selected.length===1 && selected[0]===d.clicked) {
    if (!e.ctrlKey && !e.shiftKey && !e.metaKey && !e.altKey) editTextBox(d.clicked,e);
    return;
  }
  if (!d.moved && d.toggle) {
    choose(d.previous.includes(d.clicked) ? d.previous.filter(k=>!d.members.includes(k)) :
      [...new Set([...d.previous,...d.members])]);
    return;
  }
  if (d.delta.every((v) => !v)) return;
  if (d.boxes) {
    const ops = [];
    for (const [id, box] of d.boxes)
      for (const [key, value] of Object.entries(box))
        if (obj(id)[key] !== value) ops.push(set(ep(id, key), value));
    if (ops.length) edit(ops, d.base);
    return;
  }
  if (d.copy) {
    for (const [,node] of d.nodes)node.style.removeProperty("translate");
    EditorCommands.duplicate(d.ids,d.delta,d.base);
    return;
  }
  const ops = [];
  for (const id of d.ids)
    for (const [i, key] of ["x", "y"].entries())
      ops.push(set(ep(id, key), obj(id)[key] + d.delta[i]));
  edit(ops, d.base);
};
function cancelPointer(e) {
  if (!drag || drag.pointer !== e.pointerId) return;
  stopPointer();
  if (areaMode || region) cancelMark();
  paint();
}
window.addEventListener("blur", () => {
  if (drag?.kind === "resize" || drag?.kind === "rotate" || drag?.kind === "region" || drag?.kind === "box") cancelPointer({pointerId:drag.pointer});
});
$("canvas").onpointercancel = cancelPointer;
$("canvas").onlostpointercapture = cancelPointer;
const canvasText = () => {
  if (!$("objectText")) return;
  EditorCommands.showHome();
  if (compactRibbon.matches && !$("designBody").matches(":popover-open")) $("designToggle").click();
  if (!$("objectText").closest(".details-sheet").matches(":popover-open")) $("editContent").click();
  $("objectText").focus();
};
async function openFormula(oid=null) {
  const before=oid&&obj(oid),base=S.revision,originalPage=pageId,originalDoc=docId;
  const data=await StudioEquation.open({xml:before?.omml,standalone:true,font:before?.font || StudioRichText.defaultFont});
  if(!data||pageId!==originalPage||docId!==originalDoc)return;
  if(!before)return insert("formula",data);
  if(before.richText){
    const doc=structuredClone(before.richText);
    doc.paragraphs[0].runs[0].omml=data.omml;
    return edit([set(ep(oid,"richText"),doc)],base);
  }
  return edit([set(ep(oid,"text"),data.text),set(ep(oid,"omml"),data.omml)],base);
}
function editTextBox(id,event) {
  const o=obj(id),runs=o.richText?.paragraphs;
  if(o.pptTableLocked)return toast("此表格含复杂结构，请在源文件中修改后再导入");
  if(o.type==="formula" && (!runs || (runs.length===1&&runs[0].runs.length===1&&runs[0].runs[0].kind==="math")))
    return openFormula(id);
  if(o.type==="text"||o.type==="formula")return StudioTextEditor.begin(id,event);
  canvasText();
}
$("canvas").ondblclick = event => {
  if (areaMode || region || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
      StudioTextEditor.active || event.target.closest("input,textarea,.scale-dot")) return;
  const id=document.elementFromPoint(event.clientX,event.clientY)?.closest("#canvas [data-object]")?.dataset.object;
  if(id&&obj(id))editTextBox(id,event);
};
function defaultObject(kind) {
  return {
    type: kind,
    name: names[kind],
    text:
      {
        text: "输入文字",
        formula: "",
        table: "项目\t数值\n项目一\t",
        chart: "甲\t4\n乙\t7\n丙\t5",
      }[kind] || "",
    x: Math.round(S.deck.width * 0.2),
    y: Math.round(S.deck.height * 0.28),
    w: S.deck.width * 0.32,
    h: kind === "line" ? 3 : kind === "arrow" ? 28 : S.deck.height * 0.18,
    rotation: 0,
    size: kind === "table" || kind === "chart" ? 18 : 32,
    color: "#172D49",
    fill: ["rect", "ellipse", "line", "arrow"].includes(kind)
      ? S.deck.theme.accent
      : "transparent",
    bold: false,
    align: "left",
    font: ["text", "formula", "table"].includes(kind) ? StudioRichText.defaultFont : "system-ui",
  };
}
async function insert(kind, extra = {}, steps = []) {
  const id = uuid(),
    o = { ...defaultObject(kind), ...extra };
  const originalDoc = docId,
    originalPage = pageId;
  const edits = [set(ep(id), o), set(pp("order"), [...slide().order, id])];
  if (steps.length) {
    const actions = steps.map(step => ({...step, target:id}));
    edits.push(set(pp("steps"), [...slide().steps, ...actions]));
  }
  choose([]);
  if (
    (await edit(edits)) &&
    originalDoc === docId &&
    originalPage === pageId &&
    obj(id)
  )
    choose([id]);
}
// The pictograms describe existing object types. The canvas still uses its own geometry.
const insertPaths = {
  model:"M12 2 3 7v10l9 5 9-5V7z M3 7l9 5 9-5M12 12v10M7.5 4.5l9 5",
  demo:"M3 4h18v14H3z M10 8l5 3-5 3z M8 21h8",
  text:"M4 7V4h16v3M12 4v16m-4 0h8",
  table:"M2 4h20v16H2z M2 9h20M2 14h20M9 9v11M16 9v11",
  formula:"M19 7V3H5l8 9-8 9h14v-4",
  line:"M3 3l18 18",
  arrow:"M2 9h12V5l8 7-8 7v-4H2z",
  "left-arrow":"M22 9H10V5l-8 7 8 7v-4h12z",
  "double-arrow":"M2 12l6-7v4h8V5l6 7-6 7v-4H8v4z",
  rect:"M2 4h20v16H2z",
  rounded:"M6 4h12q4 0 4 4v8q0 4-4 4H6q-4 0-4-4V8q0-4 4-4z",
  ellipse:"M2 12a10 8 0 1 0 20 0 10 8 0 1 0-20 0z",
  triangle:"M12 3 22 21H2z",
  diamond:"M12 2 22 12 12 22 2 12z",
  parallelogram:"M6 4h16l-4 16H2z",
  star:"M12 2l3 7h7l-5.5 4.8 2 7L12 17l-6.5 3.8 2-7L2 9h7z",
  callout:"M2 4h20v13H10l-5 4 1-4H2z",
  copyMotion:"M7 7V3h13v14h-3 M4 7h12v14H4z M7 11h6 M7 15h5",
  pasteMotion:"M8 5H4v16h16V5h-4 M8 3h8v5H8z M8 12h8 M8 16h6",
};
function insertIcon(type) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg","svg");
  svg.setAttribute("viewBox","0 0 24 24");
  svg.setAttribute("aria-hidden","true");
  const path = document.createElementNS(svg.namespaceURI,"path");
  path.setAttribute("d", insertPaths[type]);
  svg.append(path);
  return svg;
}
function setupInsertMenu(trigger, groups) {
  const menu = $(trigger.getAttribute("popovertarget"));
  const rows = [];
  for (const [title, choices] of groups) {
    const grid = nodes("div","","insert-grid");
    if (title) {
      menu.append(nodes("div",title,"insert-heading"));
      grid.setAttribute("role","group");
      grid.setAttribute("aria-label",title);
    }
    const row = [];
    for (const [name,kind,shape] of choices) {
      const entry = button(title ? "" : name, async () => {
        menu.hidePopover();
        if (kind==="formula") return StudioTextEditor.active ? StudioTextEditor.inline() : openFormula();
        if (StudioTextEditor.active && !await StudioTextEditor.finish(true)) return;
        const options = shape ? {name,shape} : {name};
        if (["triangle","diamond","star"].includes(shape)) options.w = options.h = S.deck.height * 0.24;
        await insert(kind, options);
      }, "insert-choice");
      entry.type = "button";
      entry.setAttribute("role","menuitem");
      entry.setAttribute("aria-label",name);
      entry.tabIndex = -1;
      if (title) entry.title = name;
      entry.prepend(insertIcon(shape || kind));
      grid.append(entry);
      row.push(entry);
    }
    menu.append(grid);
    if (title) rows.push(row);
    else for (const entry of row) rows.push([entry]);
  }
  const items = rows.flat();
  items[0].autofocus = true;
  function position() {
    const rect = trigger.getBoundingClientRect();
    menu.style.setProperty("--menu-left", rect.left+"px");
    menu.style.setProperty("--menu-top", Math.round(rect.bottom+5)+"px");
  }
  menu.addEventListener("beforetoggle", e => {
    const opening = e.newState==="open";
    trigger.setAttribute("aria-expanded", String(opening));
    if (opening) {
      position();
      menu.scrollTop = 0;
    }
  });
  window.addEventListener("resize", () => {
    if (menu.matches(":popover-open")) position();
  });
  trigger.addEventListener("keydown", e => {
    if (!["ArrowDown","ArrowUp"].includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    if (!menu.matches(":popover-open")) trigger.click();
    items.at(e.key==="ArrowUp" ? -1 : 0).focus();
  });
  menu.addEventListener("keydown", e => {
    // A menu key must never nudge or delete the underlying slide selection.
    e.stopPropagation();
    if (e.key==="Escape" || e.key==="Tab") {
      if (e.key==="Escape") e.preventDefault();
      menu.hidePopover();
      trigger.focus({preventScroll:true});
      return;
    }
    const index = items.indexOf(e.target);
    if (index<0) return;
    let next;
    if (e.key==="Home") next = items[0];
    else if (e.key==="End") next = items.at(-1);
    else if (e.key==="ArrowLeft" || e.key==="ArrowRight") {
      next = items[(index + (e.key==="ArrowLeft" ? -1 : 1) + items.length) % items.length];
    } else if (e.key==="ArrowUp" || e.key==="ArrowDown") {
      const r = rows.findIndex(row => row.includes(e.target));
      const row = rows[(r + (e.key==="ArrowUp" ? -1 : 1) + rows.length) % rows.length];
      next = row[Math.min(rows[r].indexOf(e.target), row.length-1)];
    } else return;
    e.preventDefault();
    next.focus();
  });
}
setupInsertMenu($("textTool"), [
  ["", [["文本框","text"],["表格","table"],["公式","formula"]]],
]);
setupInsertMenu($("shapeTool"), [
  ["线条与箭头", [["直线","line"],["右箭头","arrow"],["左箭头","arrow","left-arrow"],["双向箭头","arrow","double-arrow"]]],
  ["基本形状", [["矩形","rect"],["圆角矩形","rect","rounded"],["椭圆","ellipse"],["三角形","rect","triangle"],
    ["菱形","rect","diamond"],["平行四边形","rect","parallelogram"],["五角星","rect","star"],["对话气泡","rect","callout"]]],
]);
setupLocalWorks(async ({component, steps}) => {
  if (StudioTextEditor.active && !await StudioTextEditor.finish(true)) return;
  if (!S || viewingBoards || slide().webPage) {
    toast("请选择普通幻灯片再插入作品。");
    return;
  }
  const item = structuredClone(component);
  delete item.group;
  delete item.locked;
  delete item.hidden;
  const angle = (item.rotation || 0) * Math.PI / 180;
  const c = Math.abs(Math.cos(angle)), s = Math.abs(Math.sin(angle));
  const scale = Math.min(1, S.deck.width / (c*item.w + s*item.h), S.deck.height / (s*item.w + c*item.h));
  item.w *= scale;
  item.h *= scale;
  item.x = (S.deck.width-item.w)/2;
  item.y = (S.deck.height-item.h)/2;
  await insert("component", item, steps);
});
// Read intrinsic dimensions only. Upload the original bytes, including all GIF frames.
async function insertedImageBox(file, deck) {
  const image = new Image(), url = URL.createObjectURL(file);
  try {
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(Error("无法读取图片，请检查文件是否完整"));
      image.src = url;
    });
    const {naturalWidth:w, naturalHeight:h} = image;
    if (!w || !h) throw Error("无法读取图片尺寸");
    const scale = Math.min(deck.width * 0.32 / w, deck.height * 0.5 / h);
    return {w:w * scale, h:h * scale};
  } finally {
    URL.revokeObjectURL(url);
  }
}
$("asset").onchange = async (e) => {
  const f = e.target.files[0], originalDoc = docId, originalPage = pageId;
  try {
    if (f) {
      const kind = f.type.split("/")[0];
      const size = kind === "image" ? await insertedImageBox(f, S.deck) : {};
      const res = await api("/api/asset", f);
      if (docId !== originalDoc || pageId !== originalPage) return toast("已切换页面，请重新插入素材");
      await insert(kind, { asset: res.asset, name: f.name, ...size });
    }
  } catch (err) {
    toast(err.message);
  } finally {
    e.target.value = "";
  }
};
function emptySlide() {
  return {
    title: "新幻灯片",
    notes: "",
    background: S.deck.theme.paper,
    reference: "",
    backdrop: "",
    transition: "fade",
    order: [],
    elements: {},
    steps: [],
  };
}
async function addPage(copy) {
  const key = docId, id = uuid(),
    order = [...S.deck.order];
  order.splice(order.indexOf(pageId) + 1, 0, id);
  const added = await edit([
    set(["slides", id], copy ? structuredClone(slide()) : emptySlide()),
    set(["order"], order),
  ]);
  if (added && docId === key && S.deck.slides[id]) pickPage(id);
}
$("addpage").onclick = () => addPage(false);
$("duppage").onclick = () => addPage(true);
async function shiftPage(offset) {
  const a = [...S.deck.order],
    idx = a.indexOf(pageId),
    j = idx + offset;
  if (j < 0 || j >= a.length) return;
  [a[idx], a[j]] = [a[j], a[idx]];
  await edit([set(["order"], a)]);
}
$("pageup").onclick = () => shiftPage(-1);
$("pagedown").onclick = () => shiftPage(1);
function deletePage() {
  if (S.deck.order.length === 1) return toast("至少保留一页");
  return edit([
    del(["slides", pageId]),
    set(
      ["order"],
      S.deck.order.filter((k) => k !== pageId),
    ),
  ]);
}
$("delpage").onclick = deletePage;
async function removeObjects() {
  if (!selected.length) return;
  const keys = new Set(selected);
  await edit([
    ...selected.map((k) => del(ep(k))),
    set(
      pp("order"),
      slide().order.filter((k) => !keys.has(k)),
    ),
    set(
      pp("steps"),
      slide().steps.filter((s) => !keys.has(s.target)),
    ),
  ]);
}
function duplicateObjects() { return EditorCommands.duplicate(); }
function panel() {
  renderInspector();
  renderDesign();
}
function renderInspector() {
  stopInlinePreview?.();
  stopInlinePreview = null;
  const body = $("panelbody");
  const sameView = body.dataset.view===inspector && body.dataset.page===pageId && body.dataset.deck===docId;
  const previousTop = sameView ? body.querySelector(".layer-list,.timeline-list")?.scrollTop : 0;
  if (!sameView) layerAnchor=null;
  body.dataset.page=pageId;
  body.dataset.deck=docId;
  body.replaceChildren();
  body.dataset.view = inspector;
  syncAnimationCues();
  for (const trigger of document.querySelectorAll("[data-inspector]")) {
    const on = inspector === trigger.dataset.inspector;
    trigger.classList.toggle("on", on);
    trigger.setAttribute("aria-pressed", String(on));
  }
  if (inspector !== "chat") closeCommands();
  $("chatPane").hidden = inspector !== "chat";
  body.hidden = inspector === "chat";
  if (!body.hidden) {
    renderObjectList(body);
    const list=body.querySelector(".layer-list,.timeline-list");
    if (list && previousTop) list.scrollTop=previousTop;
    if (list && !sameView) list.querySelector(".current,.on")?.scrollIntoView({block:"nearest",inline:"nearest"});
  }
  else if (followChat) latestMessage();
}

const compactRibbon = matchMedia("(max-width: 1023px), (max-height: 540px)");
function sizeRibbon() {
  const body = $("designBody");
  dismissDesign();
  body.popover = compactRibbon.matches ? "auto" : null;
  if (!compactRibbon.matches) body.scrollTop = 0;
}
compactRibbon.addEventListener("change", sizeRibbon);
sizeRibbon();

// Keep long fields in the top layer, outside the fixed-height strip. Native
// popovers handle outside clicks, Escape and nested compact-mode panels.
function ribbonPopup(root, title, id) {
  const trigger = nodes("button", title, "ribbon-more");
  const sheet = nodes("section", "", "details-sheet");
  trigger.id = id;
  sheet.popover = "auto";
  sheet.setAttribute("aria-label", title);
  trigger.popoverTargetElement = sheet;
  const head = nodes("header");
  const close = button("×", () => sheet.hidePopover());
  close.setAttribute("aria-label","关闭" + title);
  head.append(nodes("strong",title),close);
  sheet.append(head);
  sheet.addEventListener("beforetoggle", event => {
    if (event.newState !== "open") return;
    const rect = trigger.getBoundingClientRect();
    sheet.style.setProperty("--origin", Math.round(rect.left) + "px");
    sheet.style.setProperty("--top", Math.round(rect.bottom + 6) + "px");
  });
  root.append(trigger,sheet);
  return sheet;
}
function dismissDesign() {
  for (const sheet of $("designRibbon").querySelectorAll(":popover-open")) {
    if (sheet.matches(":popover-open")) sheet.hidePopover();
  }
}
function renderDesign() {
  EditorCommands.sync();
  const body = $("designBody");
  body.replaceChildren();
  body.dataset.kind = StudioTextEditor.active ? "typing" : !selected.length ? "page" :
    selected.length === 1 ? obj(selected[0]).type : "multiple";
  if (StudioTextEditor.active)return StudioTextEditor.tools(body);
  if (!selected.length) {
    const a = section(body, "页面");
    field(a, "页标题", slide().title, (v, b) => edit([set(pp("title"), v)], b));
    field(
      a,
      "背景颜色",
      slide().background,
      (v, b) => edit([set(pp("background"), v), set(pp("backdrop"), "")], b),
      "color",
    );
    const transitionSection = section(body, "幻灯片切换");
    const current = slide().transition;
    const loc = stepLocation();
    const picker = button("", async () => {
      const key = await MotionGallery.pickTransition(current);
      if (key && key !== current && here(loc)) {
        await edit([set(pp("transition"), key)], loc.base);
        if (here(loc)) $("designBody").querySelector(".transition-picker")?.focus();
      }
    }, "transition-picker");
    picker.setAttribute("aria-label", "切换效果：" + transitions[current]);
    picker.setAttribute("aria-haspopup", "dialog");
    picker.append(MotionArt.pageIcon(current), nodes("span", transitions[current]));
    const effectLabel = nodes("label", "切换效果");
    effectLabel.append(picker);
    transitionSection.append(effectLabel);
    const duration = field(
      transitionSection,
      "切换时长（秒）",
      slide().transitionDuration ?? 0.3,
      (v, b) => edit([set(pp("transitionDuration"), v)], b),
      "number",
    );
    duration.min = 0;
    duration.max = 20;
    duration.step = 0.1;
    return;
  }
  const id = selected[0],
    o = obj(id),
    a = section(
      body,
      selected.length === 1 ? names[o.type] || "对象" : "选中 " + selected.length + " 个对象",
    );
  a.classList.add("object-info");
  const originalPage = pageId,
    originalIDs = [...selected];
  const props = (k, v, b) =>
    edit(
      originalIDs.map((id) =>
        set(["slides", originalPage, "elements", id, k], v),
      ),
      b,
    );
  const penSize = (value, base) => {
    if (!Number.isFinite(value) || value <= 0 || value > 1000) return toast("笔画粗细范围为 0 至 1000（不含 0）");
    const [x,y,w,h] = o.ink.view, extra = Math.max(0, value-o.size);
    const dw = extra*o.w/w, dh = extra*o.h/h;
    const updated = {...o,size:value,x:o.x-dw/2,y:o.y-dh/2,w:o.w+dw,h:o.h+dh,
      ink:{...o.ink,view:[x-extra/2,y-extra/2,w+extra,h+extra]}};
    return edit([set(["slides",originalPage,"elements",id],updated)],base);
  };
  let appearanceHost = body;
  if (selected.length === 1) {
    field(a, "名称", o.name, (v, b) => props("name", v, b));
    if (o.type === "component") {
      const playback = section(body, "组件播放");
      const options = ribbonPopup(a,"组件设置","componentOptions");
      appearanceHost = options;
      const mode = o.playbackMode || "";
      const changeOption = key => (v, base) => {
        const path = ["slides", originalPage, "elements", id, key];
        return edit([v ? set(path, v) : del(path)], base);
      };
      field(playback, "播放方式", mode, changeOption("playbackMode"), "text", {
        "": "兼容原稿", auto: "自动展示", step: "分步播放",
        interactive: "自主交互", hybrid: "混合控制",
      });
      const help = {
        "": "沿用原稿设置。手动操作后，翻页仍会执行预设动作。",
        auto: "进入页面时播放。点画面翻页，局部控件只影响这段演示。",
        step: "下一步切换阶段。可单独暂停或重播当前片段。",
        interactive: "可先自动示范。操作后保留结果，翻页推进其他内容。",
        hybrid: "按步引导，也可随时接管。接管后自动跳过本模型后续预设。",
      };
      options.append(nodes("p", help[mode], "minor"));
      const effects = slide().steps.filter(s => s.target === id && s.effect === "component");
      if (mode === "auto" || mode === "step") {
        field(playback, "局部播放", o.localPlayback || "", changeOption("localPlayback"), "text", {
          "": "不显示控件", pause: "暂停与继续", replay: "重播", basic: "暂停、重播", full: "暂停、重播、倍速",
        });
        if (o.localPlayback)
          options.append(nodes("p", "仅在组件使用可页时钟或标记了 CSS 动画时显示，按钮位于右下角。", "minor"));
      }
      if (mode === "auto" && o.actions?.length)
        field(playback, "进入时动作", o.entryAction || "", changeOption("entryAction"), "text",
          Object.fromEntries([["","组件自行启动"], ...o.actions.map(x => [x,x])]));
      if (mode === "interactive" || mode === "hybrid") {
        field(playback, "跨页返回", o.rememberState ? "save" : "reset",
          (v,b) => props("rememberState", v === "save", b), "text",
          {reset: "重新进入", save: "恢复已提交状态"});
        if (o.rememberState) options.append(nodes("p","只在本次放映内有效，需组件支持保存和恢复。","minor"));
      }
      if (effects.length && !Classpage.enabled(slide(), effects[0]))
        options.append(nodes("p", "放映时跳过 " + effects.length + " 个组件动作，原步骤保留。", "minor"));
      if (mode === "step" && !effects.length)
        options.append(nodes("p","尚未绑定动作。请在动画窗格添加组件动作。","minor"));
      for (const [key, val] of Object.entries(o.parameters || {})) {
        const title =
          {
            angle: "初始入射角（°）",
            medium: "初始介质",
            normal: "显示法线",
            latitude: "观察纬度（°）",
            longitude: "初始经度（°）",
            axis: "显示地轴",
            daylight: "昼夜分界",
          }[key] || key;
        field(
          options,
          title,
          val,
          (next, b) =>
            edit(
              [
                set(
                  ["slides", originalPage, "elements", id, "parameters", key],
                  typeof val === "boolean" ? next === "true" : next,
                ),
              ],
              b,
            ),
          typeof val === "number" ? "number" : "text",
          typeof val === "boolean"
            ? { true: "开", false: "关" }
            : key === "medium" && ["air-glass", "glass-air"].includes(val)
              ? { "air-glass": "空气 → 玻璃", "glass-air": "玻璃 → 空气" }
              : null,
        );
      }
      const details = nodes("details");
      details.append(nodes("summary", "编辑组件源码"));
      options.append(details);
      field(details, "HTML", o.html, (v, b) => props("html", v, b), "textarea");
      field(
        details,
        "参数 JSON",
        JSON.stringify(o.parameters || {}),
        (v, b) => props("parameters", JSON.parse(v), b),
        "textarea",
      );
      field(
        details,
        "动作名称（逗号分隔）",
        (o.actions || []).join(", "),
        (v, b) =>
          props(
            "actions",
            v
              .split(",")
              .map((k) => k.trim())
              .filter(Boolean),
            b,
          ),
      );
    } else if (o.richText || o.type==="formula") {
      a.append(button(o.type==="formula"&&!o.richText?"编辑公式":"编辑文字与公式",()=>editTextBox(id),"rt-add-formula"));
    } else if (!["image", "video", "audio", "ink"].includes(o.type)) {
      const content = ribbonPopup(a, ["chart", "table"].includes(o.type) ? "编辑数据" : "编辑内容", "editContent");
      const f = field(
        content,
        o.type === "table"
          ? "表格（Tab 分列）"
          : o.type === "chart"
            ? o.pptChart ? "数据（每行一个类别，按系列用 Tab 分列）" : "数据（名称与数值用 Tab 分隔）"
            : o.type === "formula" ? "公式（如 a/b）" : "内容",
        o.text,
        (v, b) => props("text", v, b),
        "textarea",
      );
      f.id = "objectText";
      if(o.type==="text")$("editContent").title="双击文本框或按 F2 直接改字";
      f.rows = 3;
      if(o.type==="text")content.append(button("编辑文字与公式",()=>editTextBox(id),"rt-add-formula"));
    }
  }
  const media = selected.every(k => ["image", "video", "audio"].includes(obj(k).type));
  if (media) {
    const turn = section(body, "旋转");
    turn.classList.add("media-rotation");
    for (const [label, delta] of [["左转 90°", -90], ["右转 90°", 90]]) {
      turn.append(button(label, () => EditorRotation.step(delta), "outline"));
    }
  } else {
    renderAppearance(appearanceHost, o, props, penSize);
  }
  if (o.type === "ink" && selected.length === 1) return;
  const actions = nodes("div", "", "object-actions");
  body.append(actions);
  const more = ribbonPopup(actions, "对象操作", "objectOptions");
  const row = nodes("div", "", "buttonline");
  more.append(row);
  row.append(
    button("置底", () => EditorCommands.reorder(false)),
    button("置顶", () => EditorCommands.reorder(true)),
    button("复制", duplicateObjects),
    button("删除", removeObjects),
  );
  if (selected.length > 1) {
    a.classList.add("multi-info");
    groupSelection(a);
  } else groupSelection(more);
  actions.append(button("添加动画", addStep));
}
function renderAppearance(appearanceHost, o, props, penSize) {
  const s = section(appearanceHost, o.type === "ink" ? "笔迹" : "外观"),
    grid = nodes("div", "", "fieldgrid");
  if (appearanceHost === $("designBody")) s.classList.add("appearance");
  s.append(grid);
  field(grid, o.type === "ink" ? "笔画颜色" : "文字颜色", o.color, (v, b) => props("color", v, b), "color");
  if (o.type === "ink" && selected.length === 1) {
    field(grid, "笔画粗细", o.size, penSize, "number");
    s.append(button("删除笔画", removeObjects));
    return;
  }
  const fill=field(
    grid,
    "填充",
    o.fill === "transparent" ? "#ffffff" : o.fill,
    (v, b) => props("fill", v, b),
    "color",
  );
  fill.classList.toggle("unfilled",o.fill==="transparent");
  field(s, "字体", StudioTextEditor.fontName(o.font), (v, b) => props("font", v, b), "",
        StudioTextEditor.fontChoices(o.font));
  const size = field(s, "字号", o.size, (v, b) => props("size", v, b), "number");
  size.parentElement.classList.add("font-size");
  const btns = nodes("div", "", "buttonline");
  s.append(btns);
  const bold = button("加粗", () => props("bold", !o.bold));
  bold.setAttribute("aria-pressed", String(selected.every(k=>obj(k).bold)));
  bold.title="加粗（Ctrl+B）";
  if (selected.every(k => obj(k).type === "text" && !obj(k).pptTableLocked)) {
    const shortcuts = nodes("div");
    shortcuts.id = "fontShortcuts";
    shortcuts.setAttribute("role", "group");
    shortcuts.setAttribute("aria-label", "快速文字格式");
    bold.id = "fastBold";
    bold.setAttribute("aria-label", "切换加粗");
    bold.textContent = "B";
    shortcuts.append(bold);
    for (const [id, label, delta] of [["fontUp", "增大字号", 2], ["fontDown", "减小字号", -2]]) {
      const change = button("A", () => EditorCommands.textStyle(delta));
      change.append(nodes("sup", delta > 0 ? "+" : "−"));
      change.id = id;
      change.title = label;
      change.setAttribute("aria-label", label);
      shortcuts.append(change);
    }
    btns.append(shortcuts);
  } else btns.append(bold);
  btns.append(button("透明填充", () => props("fill", "transparent")));
  field(s, "对齐", o.align, (v, b) => props("align", v, b), "", {
    left: "左对齐",
    center: "居中",
    right: "右对齐",
  });
}
function groupSelection(root) {
  const acts = nodes("div", "", "buttonline");
  root.append(acts);
  if (selected.length >= 2) {
    acts.append(
      button("组合",()=>EditorCommands.group(false)),
    );
  }
  if (selected.some(id=>obj(id).group))
    acts.append(button("取消组合",()=>EditorCommands.group(true)));
}
function setAuthoringScope(scope) {
  if (scope !== authoringScope) clearPendingEnter();
  authoringScope = scope;
  // AI 自定义沿用本页边界，保留专用创作指令。
  const mode = scope === "scene" ? "page" : scope;
  $("authoringScope").querySelector('input[value="' + mode + '"]').checked = true;
}
function feedbackSelection() {
  // A previous selection must not silently restrict an explicit whole-deck API request.
  return authoringScope === "deck" || workspaceOptions.sendSelection === false || region
    ? [] : selected.filter(id => obj(id));
}
function feedbackRangeLabel(ctx, pageIndex) {
  const page = pageIndex < 0 ? "原页已删除" : "第 " + (pageIndex+1) + " 页";
  if (ctx.mark) return (ctx.mark.type==="freehand" ? "任意标记 · " : "矩形标记 · ") + page;
  if (ctx.adaptive) return "自适应 · " + page;
  if (ctx.scope === "deck") return "全部幻灯片";
  return (ctx.scope === "scene" ? "AI 自定义" : "仅当前页") + " · " + page;
}
let currentDraft = "",
  shownFeedback,
  shownPageOrder,
  shownSessionMarker,
  feedbackSending = false;
function updateSendState(){
  const content=$("message").value.trim() || (apiFileMode() && draftImages(currentDraft).size);
  $("sendFeedback").disabled=!chatAvailable() || feedbackSending || attachingFiles.has(currentDraft) || !content;
  AgentInbox.paint();
}
function paintFiles(){
  const list=$("apiFiles"), key=currentDraft;
  const items=apiFileMode()?draftImages(key):null;
  const locked=feedbackSending || attachingFiles.has(key);
  $("addFeedbackFiles").disabled=locked;
  const stamp=JSON.stringify([key,items?[...items.keys()]:[]]);
  if(list.dataset.stamp!==stamp){
    list.dataset.stamp=stamp;
    list.hidden=!items?.size;
    list.replaceChildren();
    if(items)for(const [id,ref] of items){
      const chip=ReplyReader.fileChip(ref.name);
      const remove=nodes("button","×");
      remove.type="button";
      remove.title="移除 "+ref.name;
      remove.setAttribute("aria-label",remove.title);
      remove.onclick=()=>{
        if(key!==currentDraft || !apiFileMode() || feedbackSending || attachingFiles.has(key))return;
        items.delete(id);
        clearPendingEnter();
        paintFiles();
        updateSendState();
        $("message").focus({preventScroll:true});
      };
      chip.append(remove);
      list.append(chip);
    }
    list.scrollLeft=list.scrollWidth;
  }
  for(const b of list.querySelectorAll("button"))b.disabled=locked;
}
function paintConnection(){
  const connected=chatAvailable(), active=apiFileMode();
  const control=$("connectAgent");
  const shell=$("conversation");
  const field=$("message");
  SessionDock.paintStatus(active);
  // Keep the original control and its focus while switching between connection and model actions.
  if(connected && active){
    if(control.parentElement===shell)$("contextMeter").after(control);
    const label = "API · " + workerModel;
    if (control.title !== label) {
      control.title = label;
      control.setAttribute("aria-label",label);
      control.replaceChildren(nodes("span","API · ","model-prefix"),workerModel);
    }
  }else{
    if(control.parentElement!==shell)shell.prepend(control);
    control.removeAttribute("aria-label");
    control.textContent=control.title="连接模型";
  }
  control.hidden=connected && !active;
  composer.hidden=!connected;
  $("dock").classList.toggle("connected",connected);
  field.disabled=!connected;
  if(!connected){
    clearPendingEnter();
    closeCommands();
    composer.classList.remove("file-hover");
  }
}
function renderDock() {
  if ($("editorSettings").open) updateConnectionSettings();
  renderChat();
  const empty=logPane.querySelector(".chat-empty p");
  if(empty){
    const hint=SessionDock.emptyChatHint();
    if(empty.textContent!==hint)empty.textContent=hint;
  }
  const scope = authoringScope;
  const key = composerDraft(apiFileMode());
  if (key !== currentDraft) {
    closeCommands();
    clearPendingEnter();
    clearPathFlash();
    currentDraft = key;
    $("message").value = restoreDraft(key) || "";
  }
  paintConnection();
  paintFiles();
  updateSendState();
  const activeModel=workerDeck===docId && workerModel;
  if(!activeModel||workerEffort?.engine!=="native")closeCommands();
  showEffort(activeModel,workerEffort);
  contextMeter(activeModel,workerEffort);
  renderNativeLoop(activeModel?workerEffort:null);
  const fileHint=apiFileMode()
    ? "添加 PDF、图片、Word 或 PPT。发送时会把附件文字和图片交给所选 API。"
    : "添加文件路径";
  $("addFeedbackFiles").title=fileHint;
  $("addFeedbackFiles").setAttribute("aria-label",fileHint);
  const layers = feedbackSelection().map(id => obj(id).name || id);
  const where = layers.length ? layers.join("、") : region ? (regionPath ? "任意标记" : "矩形标记") :
    areaMode ? "请先标记" : scope === "auto" ? "" : "整页";
  $("message").placeholder = scope === "deck" ? "输入整份幻灯片的修改要求" :
    scope === "scene" ? "描述要演示的过程或互动方式" : activeModel&&workerEffort?.engine==="native" ? "输入修改要求、拖入文件，或输入 / 查看命令" : "输入修改要求，或将文件拖到这里";
  const pageLabel = "第 " + (S.deck.order.indexOf(pageId) + 1) + " 页";
  const details = scope === "deck" ? ["共 " + S.deck.order.length + " 页", selected.length && "不限选区"] :
    [pageLabel, scope === "scene" && "AI 自定义", where, step > 0 && "放映第 " + step + " 步"];
  const context = $("feedbackContext");
  const info = details.filter(Boolean);
  context.firstElementChild.textContent = info[0];
  context.lastElementChild.textContent = info.length>1 ? " · " + info.slice(1).join(" · ") : "";
  context.title = context.textContent;
  sizeMessage();
}
let followChat = true;
let followedTop = 0;
const logPane = $("feedbackLog");
// Scroll events are delivered after layout. A reply can arrive after the
// reader scrolls up but before the corresponding event has been dispatched.
function rememberChatPosition() {
  if (!logPane.clientHeight) return;
  followChat = logPane.scrollHeight - logPane.clientHeight - logPane.scrollTop < 28;
  followedTop = logPane.scrollTop;
  $("latestReply").hidden = followChat;
}
function latestMessage(explicit = false) {
  if (!explicit && logPane.scrollTop + 1 < followedTop) rememberChatPosition();
  if (!explicit && !followChat) return;
  followChat = true;
  logPane.scrollTop = logPane.scrollHeight;
  followedTop = logPane.scrollTop;
  $("latestReply").hidden = true;
}
$("latestReply").onclick = () => latestMessage(true);
logPane.addEventListener("scroll", rememberChatPosition);
new ResizeObserver(() => {
  if (logPane.clientHeight && followChat) latestMessage();
}).observe(logPane);

// Retain only finished entries still in this window's transcript. Keep their
// actual nodes in place so a receipt cannot reset a selection or open details.
const chatRows = new WeakMap();
function reconcileChat(entries) {
  const keep = new Set(entries);
  for (const row of Array.from(logPane.children)) {
    if (!keep.has(row)) row.remove();
  }
  let next = logPane.firstElementChild;
  for (const row of entries) {
    if (next === row) next = next.nextElementSibling;
    else logPane.insertBefore(row, next);
  }
}

function renderChat() {
  if (S.feedback === shownFeedback && S.deck.order === shownPageOrder && shownSessionMarker === SessionDock.marker) return;
  shownSessionMarker = SessionDock.marker;
  shownFeedback = S.feedback;
  shownPageOrder = S.deck.order;
  const oldScroll = logPane.scrollTop;
  if (oldScroll + 1 < followedTop) rememberChatPosition();
  const prior = new Map();
  for (const row of logPane.children) {
    if (chatRows.has(row)) prior.set(row.dataset.message, row);
  }
  // Local feedback and paired conversations use opposite query orders.
  // Their task sequence is shared. Older imports may predate task tracking.
  const entries = [...S.feedback, ...SessionDock.history.slice().reverse()]
    .sort((a,b) => (a.chatOrder ?? 0) - (b.chatOrder ?? 0))
    .map(f => {
      const page = S.deck.order.indexOf(f.context.slide);
      const location = feedbackRangeLabel(f.context, page);
      const status = f.link ? SessionDock.labels[f.state] : {
        pending: "待处理",
        scheduled: "排队中",
        needs_input: "需要补充",
        resolved: "已处理",
        cancelled: "已打断",
      }[f.state];
      const stats=f.context.nativeResult;
      const receipt=stats?(stats.edits?"已写入 "+stats.edits+" 项修改":"未改稿"):"";
      const level=f.context.apiEffort;
      const effort=level===undefined?"":" · "+(level==="none"||level==="off"?"Off":level||"模型默认");
      const actor = f.host || f.label || (stats ? "内置 Agent" : "Agent");
      const header = actor + " · " + (receipt || status || f.state) + " · " + location + effort;
      const finished = f.id && ["resolved","cancelled","needs_input"].includes(f.state);
      const stamp = finished && JSON.stringify([docId,SessionDock.room,header,f]);
      const existing = prior.get(f.id);
      if (existing && stamp && chatRows.get(existing) === stamp) {
        prior.delete(f.id);
        return existing;
      }
      const row = nodes("div", "", "feedback");
      if (stamp) chatRows.set(row,stamp);
      row.dataset.message = f.id;
      row.dataset.state = f.state;
      const meta = nodes("small",actor + " · " + (receipt || status || f.state) + effort);
      meta.title = f.label || header;
      row.append(meta);
      ReplyReader.add(row, f, header, location);
      const steps = nodes("div","","chat-writes");
      steps.dataset.count = f.chatSteps || 0;
      if (f.context.scope === "deck" && !f.context.adaptive) steps.dataset.entireDeck = "true";
      steps.hidden = true;
      row.querySelector(".reader-heading").after(steps);
      if(stats)row.append(nodes("small",(stats.attachments?"已读取 "+stats.attachments+" 个附件 · ":"")+stats.rounds+" 轮调用"+(stats.batches>1?" · "+stats.batches+" 批修改":"")+(stats.recoveries?" · 已恢复 "+stats.recoveries+" 次":"")+(stats.previews?" · "+stats.previews+" 次预览":"")+
        (stats.summaries?" · 已压缩 "+stats.summaries+" 次":"")+(stats.recoveredDraft?" · 已续作":"")+(stats.tokens?" · "+stats.tokens+" tokens":""),"native-receipt"));
      if (f.state==="queued" && (SessionDock.needsPrompt(f.link) || SessionDock.recovering(f.link,f.id))) {
        SessionDock.addReceiptAction(row);
      } else if(f.state==="queued" && ["busy","sent","uncertain","unavailable","dispatching"].includes(f.wake)) {
        row.append(nodes("small",({busy:"聊天忙碌，稍后提醒",sent:"已发出提醒，等待原聊天领取",
          uncertain:"提醒结果未确认，等待会话领取",unavailable:"留言已保存，正在重试提醒。请保持原聊天打开。",
          dispatching:"正在确认提醒是否送达"})[f.wake]));
      }
      return row;
    });
  if (!entries.length) {
    const empty = nodes("div","","chat-empty");
    empty.append($("chatTab").querySelector("svg").cloneNode(true),
      nodes("strong","还没有对话"),nodes("p","在下方输入框发送消息，答复会显示在这里。"));
    entries.push(empty);
  }
  // Replacing the list can itself clamp scrollTop. Only movement before
  // the replacement represents the reader's choice.
  followedTop = 0;
  reconcileChat(entries);
  try { ApiTimeline.attach(); } catch { /* Optional work display. */ }
  AgentActivity.updateTranscript();
  if (followChat) latestMessage();
  else logPane.scrollTop = oldScroll;
}
function showComposer(focus = false) {
  selectInspector("chat", true);
  renderDock();
  if (focus) $(chatAvailable() ? "message" : "connectAgent").focus({preventScroll:true});
}
for (const radio of $("authoringScope").querySelectorAll("input")) {
  radio.onclick = () => {
    if ((areaMode || region) && radio.value !== "page") clearMark();
    setAuthoringScope(radio.value);
    renderDock();
  };
}
const enterHoldMs = 700;
const enterCancelled = "已取消发送，草稿已保留";
let pendingEnter = null;
function clearPendingEnter() {
  if (!pendingEnter) return;
  clearTimeout(pendingEnter.timer);
  pendingEnter = null;
}
function cancelHeldEnter() {
  clearPendingEnter();
  toast(enterCancelled, 1600);
}
// A release in a different window, draft or IME session must not send.
for (const type of ["blur", "compositionstart"]) $("message").addEventListener(type, clearPendingEnter);
window.addEventListener("blur", clearPendingEnter);
document.addEventListener("visibilitychange", clearPendingEnter);
const nativeCommands=$("nativeCommands");
function closeCommands(){
  if(nativeCommands.matches(":popover-open"))nativeCommands.hidePopover();
}
function showCommands(value){
  const menu=nativeCommands;
  if(workerEffort?.engine!=="native"||!workerModel||workerDeck!==docId||!/^\/[a-z]*$/.test(value))return closeCommands();
  for(const b of menu.children)b.hidden=!b.dataset.command.startsWith(value)||b.dataset.command===value;
  if(!menu.querySelector("button:not([hidden])"))return closeCommands();
  if(!menu.matches(":popover-open"))menu.showPopover();
  const r=$("message").getBoundingClientRect();
  menu.style.width=Math.min(374,r.width)+"px";
  menu.style.left=Math.max(8,Math.min(innerWidth-menu.offsetWidth-8,r.left))+"px";
  menu.style.top=Math.max(8,r.top-menu.offsetHeight-5)+"px";
}
for(const b of nativeCommands.children)b.onclick=()=>{
  closeCommands();
  const input=$("message");input.value=b.dataset.command;
  input.dispatchEvent(new Event("input",{bubbles:true}));input.focus();
};
document.addEventListener("pointerdown",e=>{
  if(!nativeCommands.contains(e.target)&&e.target!==$("message"))closeCommands();
});
nativeCommands.addEventListener("keydown",e=>{
  if(e.key==="Escape"){e.stopPropagation();closeCommands();$("message").focus();}
});
window.addEventListener("resize",closeCommands);
const nativeFieldSizing = CSS.supports("field-sizing","content");
function sizeMessage() {
  if (nativeFieldSizing) return;
  const input = $("message");
  if (!input.clientWidth) return;
  const scroll = input.scrollTop;
  input.style.height = "auto";
  input.style.height = input.scrollHeight + "px";
  input.scrollTop = scroll;
}
if (!nativeFieldSizing) {
  let lastWidth;
  new ResizeObserver(([entry]) => {
    if (lastWidth === entry.contentRect.width) return;
    lastWidth = entry.contentRect.width;
    sizeMessage();
  }).observe($("message"));
}
$("message").oninput = (e) => {
  sizeMessage();
  clearPathFlash();
  showCommands(e.target.value);
  clearPendingEnter();
  messageDraft.set(currentDraft, e.target.value);
  updateSendState();
};
async function sendFeedback(interrupt) {
  clearPendingEnter();
  const key = currentDraft,
    message = $("message").value;
  if (!chatAvailable() || feedbackSending || attachingFiles.has(key)) return;
  if (!message.trim() && !(apiFileMode() && draftImages(key).size)) return;
  if (SessionDock.reviewDraft($("message"))) return;
  if ($("toast").textContent === enterCancelled) $("toast").hidden = true;
  feedbackSending = true;
  paintFiles();
  $("sendFeedback").disabled = true;
  AgentInbox.paint();
  try {
    const scope = authoringScope;
    if (drag?.kind==="region" || (areaMode && !region)) return toast("请先在画布上完成标记");
    const context = { slide: pageId, selection: feedbackSelection(), region, step };
    if (region) context.mark = regionPath ? {type:"freehand",points:regionPath} : {type:"rect"};
    if (scope === "auto") {
      context.scope = "deck";
      context.adaptive = true;
    } else if (scope !== "page") context.scope = scope;
    const deck = docId, profile=workerEffort?.revision, receiver=workerModel;
    if(workerModel && workerDeck===docId && activeEffort)context.apiEffort=$("messageEffort").value;
    const outgoing=prepareMessageFiles(key,message.trim(),context);
    if(deck!==docId || key!==currentDraft || profile!==workerEffort?.revision || receiver!==workerModel)
      throw Error("当前文稿或连接已变化，请检查后重新发送");
    if (await SessionDock.send(context, outgoing, S.revision, interrupt)) {
      if (context.region && region === context.region && deck === docId && pageId === context.slide) clearMark();
      if (deck === docId) {
        selectInspector("chat");
        latestMessage(true);
      }
      draftImages(key).clear();
      if ((restoreDraft(key)||"") === message) {
        messageDraft.set(key, "");
        if (key === currentDraft) {
          clearPathFlash();
          $("message").value = "";
        }
      }
    }
  } catch(error) {
    toast(error.message);
    await SessionDock.refresh().catch(()=>{});
  } finally {
    feedbackSending = false;
    if (S) renderDock();
  }
}
// Keep the composer focused until the click is complete. A blur between
// mouse-down and mouse-up can change the dock geometry. Never send on press.
$("sendFeedback").addEventListener("mousedown", e => {
  if (e.button === 0 && document.activeElement === $("message")) e.preventDefault();
});
$("sendFeedback").onclick = () => sendFeedback();
$("interruptFeedback").onclick = e => {
  const target = AgentInbox.interruptTarget(e.detail);
  if (target) sendFeedback(target);
  else toast("当前任务已变化，请重新确认");
};
$("message").onkeydown = (e) => {
  if(nativeCommands.matches(":popover-open") && !e.isComposing){
    if(e.key==="ArrowDown"||e.key==="Tab"&&!e.shiftKey){
      e.preventDefault();e.stopPropagation();nativeCommands.querySelector("button:not([hidden])")?.focus();return;
    }
    if(e.key==="Escape"){e.stopPropagation();closeCommands();return;}
    if(e.key==="Enter")closeCommands();
  }
  if (!e.repeat) clearPendingEnter();
  // Let the IME commit a candidate without also sending the message.
  if (e.key !== "Enter" || e.defaultPrevented || e.isComposing || e.keyCode === 229 ||
      e.altKey || e.shiftKey || e.metaKey) return;
  e.preventDefault();
  if (e.repeat) return;
  if (!e.ctrlKey) {
    if ($("sendFeedback").disabled) return;
    if (workspaceOptions.holdEnterToCancel === false) {
      $("sendFeedback").click();
      return;
    }
    pendingEnter = {
      start: e.timeStamp, code: e.code, draft: currentDraft, text: e.currentTarget.value,
      deck: docId, page: pageId, scope: authoringScope,
      timer: setTimeout(cancelHeldEnter, enterHoldMs),
    };
    return;
  }
  // Use the native undo history in WebView2. Keep the draft in sync on fallback.
  const box = e.currentTarget;
  if (!document.execCommand?.("insertText", false, "\n")) {
    box.setRangeText("\n", box.selectionStart, box.selectionEnd, "end");
    box.dispatchEvent(new InputEvent("input", {bubbles:true, inputType:"insertLineBreak"}));
  }
};
$("message").onkeyup = (e) => {
  if (!pendingEnter || e.key !== "Enter") return;
  const press = pendingEnter;
  clearPendingEnter();
  if (press.code !== e.code || e.isComposing || e.keyCode === 229 || e.defaultPrevented ||
      e.ctrlKey || e.altKey || e.shiftKey || e.metaKey ||
      document.activeElement !== e.currentTarget || currentDraft !== press.draft ||
      press.deck !== docId || press.page !== pageId || press.scope !== authoringScope ||
      e.currentTarget.value !== press.text) return;
  // The main thread may have been busy when the 700 ms timer was due.
  if (e.timeStamp - press.start >= enterHoldMs) return cancelHeldEnter();
  $("sendFeedback").click();
};
$("connectAgent").onclick = () => SessionDock.dialog(apiFileMode()?"api":"agent").catch(e=>toast(e.message));
function findText() {
  const body = openDialog("查找幻灯片内容"),
    input = nodes("input"),
    list = nodes("div", "", "importlist");
  input.placeholder = "输入文字、公式或对象名称";
  input.setAttribute("aria-label", "搜索幻灯片");
  body.append(input, list);
  const run = () => {
    list.replaceChildren();
    const q = input.value.trim().toLowerCase();
    for (const [i, id] of S.deck.order.entries()) {
      const page = S.deck.slides[id],
        items = page.order.filter((k) =>
          (page.elements[k].name + " " + page.elements[k].text)
            .toLowerCase()
            .includes(q),
        );
      if (
        !q ||
        items.length ||
        (page.title + " " + page.notes).toLowerCase().includes(q)
      ) {
        list.append(
          button(
            i + 1 + "　" + page.title,
            () => {
              $("dialog").close();
              pickPage(id);
              if (q && items.length) choose([items[0]]);
            },
            "deck-row",
          ),
        );
      }
    }
  };
  input.oninput = run;
  run();
  input.focus();
}
$("search").onclick = findText;
async function enableProfile(key, profile) {
  const r=await api("/api/agent",{enabled:true,id:key,profile});
  workerModel=r.model;workerDeck=r.deck;workerEffort=r.effort;
  if(docId===key)renderDock();
}
async function creationMode(choice) {
  if(choice.mode==="agent")await SessionDock.dialog("agent");
  if(choice.mode==="api"){
    try{await enableProfile(docId,choice.profile);}
    catch(error){toast(error.message);await SessionDock.dialog("api");}
  }
}
async function configureAgent(body) {
  const key=docId;
  const [info,rows]=await Promise.all([api("/api/agent"),ModelProfiles.list()]);
  if(key!==docId || !body.isConnected || !body.parentElement.querySelector('[data-tab="api"][aria-pressed="true"]'))return;
  body.replaceChildren();
  workerModel=info.model;workerDeck=info.deck;workerEffort=info.effort;
  if(info.model)body.append(nodes("p",(info.deck===key?"当前模型":"本窗口其他文稿的模型")+" · "+info.model));
  const label=nodes("label","已验证的 API 配置"),select=nodes("select");
  const selected=ModelProfiles.readyPicker(select,rows,info.profileId);
  label.append(select);body.append(label);
  const capability=nodes("p","","minor");
  const explain=()=>{
    const r=selected();
    capability.textContent=!r?"打开「配置 API」选择处理方式，保存后测试连接。":
      r.engine==="native"?"内置 Agent 可按要求修改幻灯片。一次任务可能多次调用 API。":
      "直接编辑 · 支持图片。可在「配置 API」切换为内置 Agent。";
  };
  select.addEventListener("change",explain);explain();body.append(capability);
  const start=button("连接所选模型",async()=>{
    const r=selected();if(!r||key!==docId)return;
    start.disabled=true;
    try{await enableProfile(key,{id:r.id,revision:r.revision});$("dialog").close();}
    finally{start.disabled=!selected();}
  },"primary");
  start.disabled=!selected();
  body.append(start,button("配置 API",async()=>{await ModelProfiles.manage();await configureAgent(body);},"outline"));
  if(info.model)body.append(button("停止接收新反馈",async()=>{
    await api("/api/agent",{enabled:false});
    workerModel="";workerDeck="";$("dialog").close();renderDock();
  },"outline"));
}
let copiedSteps = [];
let activeAnimation = null;
let stopInlinePreview = null;
function replaceEffect(step, key, target) {
  if (step.effect === key) return;
  for (const field of ["path", "direction", "bookmark", "unit", "action", "pptMotion"])
    delete step[field];
  step.effect = key;
  if (key === "custom-path") step.path = "M 0 0 L 0.25 0";
  if (key === "component") step.action = target.actions[0];
}
function previewStep(container, step) {
  const canvas = nodes("div"),
    size = { width: 280, height: 130 };
  const sample = {
    ...slide(),
    order: [step.target],
    elements: {
      [step.target]: { ...obj(step.target), x: 20, y: 20, w: 240, h: 90 },
    },
    steps: [{ ...step, trigger: "with", delay: 0 }],
  };
  container.replaceChildren(canvas);
  Classpage.mount(canvas, size, sample, source, true);
  Classpage.fit(canvas, container, size);
  const cancel = Classpage.animate(canvas, sample, 0);
  return () => {
    cancel();
    container.replaceChildren();
  };
}
function directionOptions(effect, current) {
  const { name, group } = StudioMotion.describe(effect);
  if (group !== "in" && group !== "out") return null;
  let options;
  if (["Fly", "Crawl", "Peek", "Wipe"].includes(name)) {
    options = {
      0: "默认",
      1: "上",
      2: "右",
      3: "下",
      4: "左",
      6: "左上",
      7: "右上",
      8: "右下",
      9: "左下",
    };
  } else if (["Blinds", "Split", "Stretch"].includes(name)) {
    options = { 0: "默认", 16: "水平", 17: "垂直" };
  } else return null;
  if (current && !(current in options))
    options[current] = "原方向（" + current + "）";
  return options;
}

function stepLocation() {
  return { doc: docId, page: pageId, base: S.revision, steps: slide().steps };
}
function here(loc) {
  return loc.doc === docId && loc.page === pageId;
}
// Selecting a timeline entry rebuilds its list. Keep keyboard focus on the new
// button and reveal it without jumping to the top of a long pane.
function focusAnimationControl(control) {
  if (!control) return;
  control.focus({ preventScroll: true });
  control.scrollIntoView({ block: "nearest", inline: "nearest" });
}
// Both panes use display order. Only the layer pane reverses it at the document boundary.
const InspectorRows = (() => {
  function pick(order, current, anchor, item, event) {
    const toggle = event.ctrlKey || event.metaKey;
    if (event.shiftKey && order.includes(anchor)) {
      const first = order.indexOf(anchor), last = order.indexOf(item);
      const range = order.slice(Math.min(first,last), Math.max(first,last)+1);
      return {items: toggle ? [...new Set([...current,...range])] : range, anchor};
    }
    const items = !toggle ? [item] : current.includes(item) ?
      current.filter(x=>x!==item) : [...current,item];
    return {items,anchor:items.includes(item) ? item : items.at(-1)};
  }
  // An insertion point lies between two rows of the original list. Remove all
  // selected rows first, then compensate for the removed rows above the line.
  function insert(order, items, gap) {
    const moving = new Set(items);
    const rest = order.filter(x=>!moving.has(x));
    const at = order.slice(0,gap).filter(x=>!moving.has(x)).length;
    rest.splice(at,0,...order.filter(x=>moving.has(x)));
    return rest;
  }
  function nudge(order, items, delta) {
    const result = [...order], moving = new Set(items);
    for (let i=delta<0 ? 1 : order.length-2; i>=0 && i<order.length; i-=delta) {
      if (moving.has(result[i]) && !moving.has(result[i+delta]))
        [result[i],result[i+delta]] = [result[i+delta],result[i]];
    }
    return result;
  }
  function same(a,b) {
    return a.length===b.length && a.every((x,i)=>x===b[i]);
  }
  function draggable(list, order, items, kind, commit) {
    const type = 'application/x-classpage-'+kind;
    let source,token,block,marker;
    function clearLine() {
      marker?.classList.remove("insert-before","insert-after");
      marker = null;
    }
    function reset() {
      clearLine();
      list.querySelectorAll(".moving-row").forEach(el=>el.classList.remove("moving-row"));
      source = null;
    }
    function rowAt(e) {
      const row = e.target.closest("[data-row]");
      return row?.parentElement===list ? row : null;
    }
    function hit(e) {
      const row = rowAt(e);
      if (!row) {
        for (const el of list.children) {
          if (e.clientY < el.getBoundingClientRect().top) return [el,false];
        }
        return [list.lastElementChild,true];
      }
      const rect = row.getBoundingClientRect(), dy = e.clientY-rect.top-rect.height/2;
      return [row,Math.abs(dy)<2 ? Number(row.dataset.row)>source : dy>0];
    }
    list.ondragstart = e => {
      const row = rowAt(e);
      if (!row || e.target.closest(".step-options") || !e.dataTransfer) return e.preventDefault();
      source = Number(row.dataset.row);
      block = items.includes(order[source]) ? items : [order[source]];
      token = uuid();
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData(type,token);
      for (const el of list.children)
        el.classList.toggle("moving-row",block.includes(order[+el.dataset.row]));
    };
    list.ondragover = e => {
      if (source==null || !e.dataTransfer.types.includes(type)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect="move";
      const r=list.getBoundingClientRect();
      if (e.clientY<r.top+22) list.scrollTop-=14;
      else if (e.clientY>r.bottom-22) list.scrollTop+=14;
      const [row,after]=hit(e);
      clearLine();
      marker=row;
      row.classList.add(after?"insert-after":"insert-before");
    };
    list.ondragleave = e => { if (!list.contains(e.relatedTarget)) clearLine(); };
    list.ondragend = reset;
    list.ondrop = e => {
      if (source==null || !list.isConnected || e.dataTransfer.getData(type)!==token) return;
      e.preventDefault();
      e.stopPropagation();
      const [row,after]=hit(e), gap=Number(row.dataset.row)+Number(after);
      const from=order[source], chosen=block;
      reset();
      if (from===order[+row.dataset.row]) return;
      const next=insert(order,chosen,gap);
      if (!same(order,next)) commit(next,chosen,from);
    };
  }
  return {pick, insert, nudge, same, draggable};
})();

let layerAnchor = null;
let settingsCollapsed = false;
function animationSelection(loc) {
  const a=activeAnimation;
  if (a && here(a) && a.stamp===JSON.stringify(loc.steps) &&
      InspectorRows.same(selected, a.targets)) return a;
  const empty={index:-1,indices:[],anchor:-1};
  if (selected.length!==1) return empty;
  const index=loc.steps.findIndex(s=>s.target===selected[0]);
  if (index<0 || loc.steps.slice(index+1).some(s=>s.target===selected[0])) return empty;
  return {index,indices:[index],anchor:index};
}
function activateAnimation(index, indices=[index], anchor=index) {
  const loc=stepLocation();
  const targets=[...new Set(indices.map(i=>loc.steps[i].target))];
  activeAnimation=indices.length ? {...loc,index,indices,anchor,targets,stamp:JSON.stringify(loc.steps)} : null;
  choose(targets,true);
}
function focusStep() {
  const pane=$("panelbody");
  focusAnimationControl(pane.querySelector(".current .step-pick") ||
    pane.querySelector(".timeline-actions button:not(:disabled)"));
}
function deleteAnimations(loc,indices) {
  const removed = new Set(indices);
  if (removed.size) return commitSteps(loc,loc.steps.filter((_,i)=>!removed.has(i)));
}
async function commitSteps(loc, steps, next = -1, indices, anchor) {
  if (!here(loc)) return false;
  if (loc.base!==S.revision && JSON.stringify(loc.steps)!==JSON.stringify(slide().steps)) {
    renderInspector();
    toast("动画顺序已变化，请重新选择");
    return false;
  }
  const pane = $("panelbody");
  if (pane.inert) return false;
  pane.inert = true;
  pane.setAttribute("aria-busy", "true");
  let ok;
  try {
    ok = await edit([set(["slides", loc.page, "steps"], steps)], loc.base);
  } finally {
    pane.inert = false;
    pane.removeAttribute("aria-busy");
  }
  if (
    ok &&
    here(loc) &&
    JSON.stringify(slide().steps) === JSON.stringify(steps)
  ) {
    if (next >= 0 && steps[next]) activateAnimation(next, indices, anchor);
    else {
      activeAnimation = null;
      panel();
    }
    if (inspector === "time" && document.activeElement === document.body) {
      focusStep();
    }
  }
  return ok;
}
function makeStep(effect, target, trigger) {
  const s = { effect, target, trigger, duration: 0.5, delay: 0 };
  if (effect === "custom-path") s.path = "M 0 0 L 0.25 0";
  if (effect === "component") s.action = obj(target).actions[0];
  return s;
}
async function addStep() {
  if (!selected.length) return toast("先选择需要动画的对象");
  const loc = stepLocation(),
    targets = [...selected];
  const key = await MotionGallery.pick(targets.map(obj));
  if (!key || !here(loc)) return;
  inspector = "time";
  showInspector(true);
  const added = targets.map((id, i) => makeStep(key, id, i ? "with" : "click"));
  if (
    await commitSteps(
      loc,
      [...loc.steps, ...added],
      targets.length === 1 ? loc.steps.length : -1,
    )
  )
    MotionGallery.remember(key);
}
function syncAnimationCues() {
  const canvas = $("canvas");
  canvas.querySelectorAll(".motion-cue").forEach((n) => n.remove());
  if (inspector !== "time") return;
  const perObject = new Map();
  Classpage.timeline(slide()).forEach((items, group) => {
    for (const s of items) {
      if (!perObject.has(s.target)) perObject.set(s.target, new Set());
      perObject.get(s.target).add(group);
    }
  });
  for (const layer of canvas.querySelectorAll("[data-object]")) {
    const nums = perObject.get(layer.dataset.object);
    if (!nums) continue;
    const values = [...nums].map((n) => n || "自动");
    const cue = nodes(
      "span",
      values.slice(0, 3).join("·") + (values.length > 3 ? "…" : ""),
      "motion-cue",
    );
    cue.classList.toggle("inside", obj(layer.dataset.object).x < 24);
    cue.title = "播放步 " + values.join("、");
    layer.append(cue);
  }
}
function renderTimeline(body) {
  const loc = stepLocation(),
    selection = animationSelection(loc),
    {index:idx,indices} = selection,
    order = loc.steps.map((_,i)=>i);
  const title = nodes("div", "", "timeline-head");
  title.append(
    nodes("h3", "动画窗格"),
    nodes("span", (indices.length>1?"已选 "+indices.length+" / ":"")+loc.steps.length+" 项", "timeline-count"),
  );
  body.append(title);
  const actions = nodes("div", "", "timeline-actions");
  const add = button("＋ 添加效果", addStep, "primary");
  add.disabled = !selected.length;
  add.title = selected.length
    ? "为选中对象添加效果"
    : "请先在画布或图层中选择对象";
  const custom = button("AI 自定义", () => {
    setAuthoringScope("scene");
    showComposer(true);
  }, "outline");
  custom.title = "为选中对象、标记范围或当前页设计演示与互动";
  actions.append(add, custom);
  const copy = button("复制动画", () => {
    copiedSteps = structuredClone(
      loc.steps.filter((s) => s.target === selected[0]),
    );
    panel();
    toast("已复制 " + copiedSteps.length + " 个动画效果");
  }, "outline");
  copy.disabled =
    selected.length !== 1 || !loc.steps.some((s) => s.target === selected[0]);
  copy.title = copy.disabled ? "请先选择一个有动画的对象" : "复制所选对象的全部动画效果";
  const paste = button("粘贴动画", () => {
    const added = selected.flatMap((target) =>
      copiedSteps.map((s) => ({ ...s, target })),
    );
    return commitSteps(
      loc,
      [...loc.steps, ...added],
      selected.length === 1 ? loc.steps.length : -1,
    );
  }, "outline");
  paste.disabled =
    !selected.length ||
    !copiedSteps.length ||
    !copiedSteps.every(
      (s) =>
        MotionGallery.allowed(s.effect, selected.map(obj)) &&
        (s.effect !== "component" ||
          selected.every((id) => obj(id).actions.includes(s.action))),
    );
  paste.title = !copiedSteps.length ? "请先复制动画" :
    !selected.length ? "请先选择要应用动画的对象" :
    paste.disabled ? "已复制的效果不适用于所选对象" :
    "为所选对象添加 " + copiedSteps.length + " 个动画效果";
  for(const [control,glyph] of [[copy,"copyMotion"],[paste,"pasteMotion"]]) {
    control.setAttribute("aria-label",control.textContent);
    control.title=control.textContent+" · "+control.title;
    control.classList.add("step-clip");
    control.prepend(insertIcon(glyph));
  }
  actions.append(copy, paste);
  body.append(actions);
  if (!loc.steps.length) {
    body.append(
      nodes(
        "p",
        selected.length
          ? "点击「添加效果」为所选对象安排动画。"
          : "选中画布上的对象，即可添加动画。",
        "motion-empty",
      ),
    );
    return;
  }
  const list = nodes("ol", "", "timeline-list");
  title.title = "Ctrl 点选多项，Shift 选择连续范围。拖动排序，Alt + ↑ / ↓ 微调。";
  list.setAttribute("aria-label", "本页动画顺序");
  const groups = Classpage.timeline(slide()).flatMap((items, n) =>
    items.map(() => n),
  );
  let liveIndex = 0;
  loc.steps.forEach((s, i) => {
    const row = nodes("li", "", "step");
    row.draggable = true;
    row.dataset.index = row.dataset.row = i;
    const target = obj(s.target),
      name = target.name.replace(/\s+/g, " ").trim(),
      label = s.effect === "component" && s.action ? s.action : MotionGallery.label(s.effect);
    const excerpt = (target.text || "").replace(/\s+/g, " ").trim();
    const caption =
      excerpt && !excerpt.startsWith(name)
        ? name + " · " + excerpt
        : excerpt || name;
    function selectStep(event) {
      if (!here(loc) || S.revision!==loc.base) return renderInspector();
      const {items,anchor} = InspectorRows.pick(order,indices,selection.anchor,i,event);
      activateAnimation(items.includes(i)?i:items.at(-1),items,anchor);
      focusStep();
    }
    const pick = button("", null, "step-pick");
    pick.onclick = selectStep;
    const skipped = !Classpage.enabled(slide(), s);
    const marker = skipped ? "跳过" : s.pptTrigger ? "触发" : String(groups[liveIndex++] || "自动");
    const group = nodes("span", marker, "step-number");
    const info = nodes("span", "", "step-caption");
    info.append(
      nodes("strong", caption),
      nodes("small", label + " · " + (skipped ? "当前模式不执行" : triggers[s.trigger])),
    );
    pick.append(group, MotionArt.icon(s.effect, s.direction), info);
    pick.title =
      "播放步 " +
      group.textContent +
      " · " +
      (caption.length > 320 ? caption.slice(0,320) + "…" : caption) +
      " · " +
      label +
      " · " +
      triggers[s.trigger];
    pick.setAttribute("aria-pressed", String(indices.includes(i)));
    row.classList.toggle("selected-step",indices.includes(i));
    const more = button("⋯", () => editStep(i), "step-options");
    more.title = "编辑" + label + "的效果选项";
    more.setAttribute("aria-label", more.title);
    row.classList.toggle("current", i === idx);
    row.append(pick, more);
    pick.onkeydown = e => {
      const all=(e.ctrlKey || e.metaKey) && e.key.toLowerCase()==="a";
      if (!all && !["Delete","ArrowUp","ArrowDown","Home","End"].includes(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      if (all) {
        activateAnimation(i,order,i);
        focusStep();
      } else if (e.key==="Delete") {
        deleteAnimations(loc,indices.includes(i)?indices:[i]);
      } else {
        const delta=e.key==="ArrowUp"?-1:1;
        if (e.altKey && e.key.startsWith("Arrow")) {
          const chosen=indices.includes(i)?indices:[i];
          move(InspectorRows.nudge(order,chosen,delta),chosen,i);
          return;
        }
        const to=e.key==="Home"?0:e.key==="End"?order.length-1:
          Math.min(Math.max(0,i+delta),order.length-1);
        const items=e.shiftKey ? InspectorRows.pick(order,indices,selection.anchor,to,e).items : [to];
        activateAnimation(to,items,e.shiftKey && selection.anchor>=0 ? selection.anchor : to);
        focusStep();
      }
    };
    list.append(row);
  });
  InspectorRows.draggable(list,order,indices,"step",move);
  function move(next,chosen=indices,focus=idx) {
    if (InspectorRows.same(next,order)) return;
    const positions=next.map((old,i)=>chosen.includes(old)?i:-1).filter(i=>i>=0);
    const anchor=chosen.includes(selection.anchor)?selection.anchor:focus;
    return commitSteps(loc,next.map(i=>loc.steps[i]),next.indexOf(focus),positions,next.indexOf(anchor));
  }
  body.append(list);
  if (idx<0) return;
  const s=loc.steps[idx], multiple=indices.length>1;
  const bar=nodes("div","","timeline-order");
  for (const [text,dir] of [["上移",-1],["下移",1]]) {
    const orderAfter=InspectorRows.nudge(order,indices,dir);
    const control=button(text,()=>move(orderAfter));
    control.disabled=InspectorRows.same(order,orderAfter);
    control.title=text+"所选动画 · Alt + "+(dir===-1?"↑":"↓");
    bar.append(control);
  }
  const remove=button("删除效果",()=>deleteAnimations(loc,indices));
  remove.title="删除所选动画，保留对象 · Delete";
  bar.append(remove);
  const details=nodes("section","","step-settings");
  const fields=nodes("div","","step-fields"), tools=nodes("div","","motion-command-strip");
  const sameEffect=indices.every(i=>loc.steps[i].effect===s.effect);
  const name=multiple?"已选 "+indices.length+" 项":MotionGallery.label(s.effect);
  const h=nodes("h3",name);
  if (!multiple) h.prepend(MotionArt.icon(s.effect,s.direction));
  const fold=button("",()=>{
    settingsCollapsed=!settingsCollapsed;
    updateFold();
    list.querySelector(".current")?.scrollIntoView({block:"nearest"});
  },"settings-fold");
  function updateFold() {
    fold.textContent=settingsCollapsed?"展开设置":"收起设置";
    fold.setAttribute("aria-expanded",String(!settingsCollapsed));
    fields.hidden=settingsCollapsed;
    tools.hidden=settingsCollapsed;
    if (settingsCollapsed) { stopInlinePreview?.(); stopInlinePreview=null; }
  }
  h.append(fold);
  details.append(h);
  function change(k,value) {
    const next=loc.steps.map((item,i)=>indices.includes(i)?{...item,[k]:value}:item);
    return commitSteps(loc,next,idx,indices,selection.anchor);
  }
  function common(k,fallback) {
    const value=s[k]??fallback;
    return indices.every(i=>(loc.steps[i][k]??fallback)===value) ? value : null;
  }
  function choice(label,k,options,fallback,cast) {
    const value=common(k,fallback);
    const input=field(fields,label,value,v=>change(k,cast(v)),"",options);
    if (value===null) {
      const mixed=new Option("多种","",true,true);
      mixed.disabled=true;
      input.prepend(mixed);
      input.value="";
    }
  }
  choice("开始方式","trigger",triggers,"click",String);
  const directions=sameEffect && directionOptions(s.effect,s.direction);
  if (directions) choice("方向","direction",directions,0,Number);
  else fields.lastElementChild.classList.add("full-field");
  for (const [k,label,max] of [["duration","持续时间（秒）",20],["delay","延迟（秒）",120]]) {
    const value=common(k,k==="delay"?0:0.5);
    const input=field(fields,label,value,v=>change(k,v),"number");
    input.min=0; input.max=max; input.step=0.1;
    if (value===null) input.placeholder="多种";
    const apply=input.onchange;
    input.onchange=()=>{
      if (input.value==="" || input.valueAsNumber<0 || input.valueAsNumber>max) {
        input.value=value??"";
        return toast(label+"范围为 0 至 "+max);
      }
      return apply();
    };
    input.onkeydown=e=>{
      if(e.isComposing || !["Enter","Escape"].includes(e.key))return;
      e.stopPropagation();e.preventDefault();
      if(e.key==="Escape") input.value=value??"";
      input.blur();
    };
  }
  if (!multiple) emphasisFields(fields,s,v=>change("pptMotion",v));
  const sample=nodes("div","","effect-preview");
  if (!multiple) tools.append(button("预览",()=>{
    stopInlinePreview?.();
    stopInlinePreview=previewStep(sample,s);
  },"outline"));
  tools.append(button("更换效果",async()=>{
    const key=await MotionGallery.pick(selected.map(obj),sameEffect?s.effect:null);
    if (!key || sameEffect && key===s.effect || !here(loc)) return;
    const next=[...loc.steps];
    for (const i of indices) {
      next[i]={...next[i]};
      replaceEffect(next[i],key,obj(next[i].target));
    }
    if(await commitSteps(loc,next,idx,indices,selection.anchor)) MotionGallery.remember(key);
  },"outline"));
  if (!multiple) tools.append(button("更多选项",()=>editStep(idx),"outline"));
  details.append(fields,tools,sample);
  updateFold();
  body.insertBefore(details,list);
  body.insertBefore(bar,list);
}
function renderLayers(body) {
  const order=[...slide().order].reverse(), loc=stepLocation();
  const title=nodes("div","","timeline-head");
  const count=nodes("span","","timeline-count");
  title.title="上方图层显示在前。Ctrl 点选多层，Shift 选择连续范围，拖动调整层级。";
  title.append(nodes("h3","本页图层"),count);
  body.append(title);
  if (!order.length) {
    body.append(nodes("p","本页还没有对象","minor"));
    return;
  }
  const actions=nodes("div","","layer-order");
  const list=nodes("div","","layer-list");
  list.setAttribute("aria-label","图层顺序，顶层在前");
  list.setAttribute("role","group");
  const controls=[];
  for (const [label,fn] of [
    ["置顶",ids=>InspectorRows.insert(order,ids,0)],
    ["上移",ids=>InspectorRows.nudge(order,ids,-1)],
    ["下移",ids=>InspectorRows.nudge(order,ids,1)],
    ["置底",ids=>InspectorRows.insert(order,ids,order.length)]
  ]) {
    const control=button(label,()=>move(fn(selected),selected,selected.at(-1)));
    control.title=label+"所选图层";
    controls.push([control,fn]);
    actions.append(control);
  }
  body.append(actions,list);
  function current() {
    return here(loc) && S.revision===loc.base && list.isConnected;
  }
  async function move(next,chosen,focus) {
    if (!current() || body.inert || InspectorRows.same(next,order)) return;
    const zOrder=[...next].reverse();
    body.inert=true;
    let ok;
    try { ok=await edit([set(["slides",loc.page,"order"],zOrder)],loc.base); }
    finally { body.inert=false; }
    if (!ok || !here(loc) || !InspectorRows.same(slide().order,zOrder) || inspector!=="layers") return;
    layerAnchor=focus;
    choose([...chosen]);
    focusAnimationControl(body.querySelector(".layer-list")?.children[next.indexOf(focus)]);
  }
  function select(id,e) {
    if (!current()) return renderInspector();
    const anchor=order.includes(layerAnchor) && selected.includes(layerAnchor)?layerAnchor:selected.at(-1);
    const result=InspectorRows.pick(order,selected,anchor,id,e);
    layerAnchor=result.anchor;
    choose(result.items);
    focusAnimationControl(list.children[order.indexOf(id)]);
  }
  order.forEach((id,i)=>{
    const layer=obj(id);
    const item=nodes("button","","chip");
    item.onclick=e=>select(id,e);
    item.draggable=true;
    item.dataset.row=i;
    const text=layer.type==="text"?(layer.text||"").trim():"";
    const excerpt=layer.name.length>=12 && text.length>layer.name.length && text.startsWith(layer.name);
    const preview=text.length>320?text.slice(0,320)+"…":text;
    const grip=nodes("span","","row-grip");
    grip.setAttribute("aria-hidden","true");
    item.append(nodes("span",layer.name+(excerpt?"…":""),"layer-label"),grip);
    item.dataset.type=layer.type;
    item.dataset.objectId=id;
    item.setAttribute("aria-label",layer.name);
    item.title=names[layer.type]+" · "+(excerpt?preview:layer.name);
    if (preview && preview!==layer.name) {
      item.setAttribute("aria-description",preview);
      if (!excerpt) item.title+="\n"+preview;
    }
    item.onkeydown=e=>{
      if (!["ArrowUp","ArrowDown","Home","End"].includes(e.key)) return;
      e.preventDefault();e.stopPropagation();
      const delta=e.key==="ArrowUp"?-1:1;
      if (e.altKey && e.key.startsWith("Arrow")) {
        const chosen=selected.includes(id)?selected:[id];
        move(InspectorRows.nudge(order,chosen,delta),chosen,id);
      } else {
        const target=e.key==="Home"?0:e.key==="End"?order.length-1:Math.max(0,Math.min(order.length-1,i+delta));
        select(order[target],e);
      }
    };
    list.append(item);
  });
  // Canvas selection can change while the layer list stays mounted.
  list.syncSelection=()=>{
    count.textContent=selected.length?"已选 "+selected.length+" / "+order.length:order.length+" 层";
    for (const [control,fn] of controls)
      control.disabled=!selected.length || InspectorRows.same(order,fn(selected));
    for (const row of list.children) {
      const on=selected.includes(row.dataset.objectId);
      row.classList.toggle("on",on);
      row.setAttribute("aria-pressed",String(on));
    }
    InspectorRows.draggable(list,order,selected,"layer",move);
  };
  list.syncSelection();
}
function renderObjectList(body) {
  if (inspector==="layers") renderLayers(body);
  else renderTimeline(body);
}
function emphasisFields(root, step, update) {
  const data = StudioMotion.nativeParameters(step) || {effect: step.effect, direction: step.direction || 0};
  if (step.effect === "accent-GrowShrink") {
    const scale = data.scale || [1.15, 1.15];
    for (const [axis, label] of ["目标宽度（%）", "目标高度（%）"].entries()) {
      const input = field(root, label, +(scale[axis] * 100).toFixed(3), (percent) => {
        if (percent < 0 || percent > 10000) throw Error("缩放比例范围为 0–10000%");
        const next = [...(step.pptMotion?.scale || scale)];
        next[axis] = percent / 100;
        return update({...data, scale: next});
      }, "number");
      input.min = 0;
      input.max = 10000;
    }
  } else if (step.effect === "accent-Transparency") {
    const input = field(root, "目标不透明度（%）", +((data.opacity ?? 0.45) * 100).toFixed(3), (percent) => {
      if (percent < 0 || percent > 100) throw Error("不透明度范围为 0–100%");
      return update({...data, opacity: percent / 100});
    }, "number");
    input.min = 0;
    input.max = 100;
  }
}
function editStep(i) {
  const body = openDialog("编辑动画"),
    s = structuredClone(slide().steps[i]);
  const loc = stepLocation();
  const steps = structuredClone(slide().steps);
  const groupOf = MotionGallery.family;
  const groupBox = nodes("div", "", "effect-current"),
    paramBox = nodes("div");
  const selectEffect = (k) => {
    s.effect = k;
    paramBox.replaceChildren();
    emphasisFields(paramBox, s, (value) => { s.pptMotion = value; });
    if (k === "component") {
      const actions = obj(s.target).actions;
      if (!actions.includes(s.action)) s.action = actions[0];
      field(
        paramBox,
        "组件动作",
        s.action,
        (v) => (s.action = v),
        "",
        Object.fromEntries(actions.map((a) => [a, a])),
      );
    } else delete s.action;
    if (obj(s.target).type === "text" && ["in", "out"].includes(groupOf(k)))
      field(
        paramBox,
        "文字播放方式",
        s.unit || "object",
        (v) => (s.unit = v),
        "",
        { object: "整体", paragraph: "逐段", word: "逐词", char: "逐字" },
      );
    if (k === "media-MediaPlayFromBookmark")
      field(
        paramBox,
        "书签位置（秒）",
        s.bookmark || 0,
        (v) => (s.bookmark = v),
        "number",
      );
    if (groupOf(k) === "path") {
      const path = s.path || StudioCatalog.effects[k]?.path || "M 0 0 L 0.25 0";
      if (k === "custom-path") s.path = path;
      const details = nodes("details");
      details.append(nodes("summary", "编辑路径坐标"));
      const input = field(
        details,
        "路径（页面宽高为 1）",
        path,
        (v) => {
          s.path = v;
          drawPath(v);
        },
        "textarea",
      );
      const pad = nodes("canvas", "", "path-pad");
      pad.width = 360;
      pad.height = Math.round((360 * S.deck.height) / S.deck.width);
      pad.title = "从起点拖动绘制路径";
      pad.setAttribute("aria-label", pad.title);
      paramBox.append(nodes("label", "运动轨迹 · 拖动可重画"), pad, details);
      const ctx = pad.getContext("2d");
      let points = [];
      function drawPath(value) {
        ctx.clearRect(0, 0, pad.width, pad.height);
        const curve = document.createElementNS(
          "http://www.w3.org/2000/svg",
          "path",
        );
        curve.setAttribute("d", value.replace(/\s+[Ee]\s*$/, ""));
        const length = curve.getTotalLength();
        if (!length) return;
        const pts = Array.from({ length: 120 }, (_, i) =>
          curve.getPointAtLength((i * length) / 119),
        );
        const xs = pts.map((p) => p.x * pad.width),
          ys = pts.map((p) => p.y * pad.height);
        const left = Math.min(...xs),
          top = Math.min(...ys),
          w = Math.max(...xs) - left,
          h = Math.max(...ys) - top;
        const k = Math.min(
          (pad.width - 30) / Math.max(1, w),
          (pad.height - 22) / Math.max(1, h),
        );
        const ox = (pad.width - w * k) / 2 - left * k,
          oy = (pad.height - h * k) / 2 - top * k;
        ctx.beginPath();
        pts.forEach((p, i) =>
          ctx[i ? "lineTo" : "moveTo"](ox + xs[i] * k, oy + ys[i] * k),
        );
        ctx.strokeStyle = "#2463ce";
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(ox + xs[0] * k, oy + ys[0] * k, 4, 0, 2 * Math.PI);
        ctx.fillStyle = "#c8673e";
        ctx.fill();
      }
      drawPath(path);
      function point(e) {
        const r = pad.getBoundingClientRect();
        return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
      }
      pad.onpointerdown = (e) => {
        pad.setPointerCapture(e.pointerId);
        points = [point(e)];
        ctx.clearRect(0, 0, pad.width, pad.height);
        ctx.beginPath();
        ctx.moveTo(points[0][0] * pad.width, points[0][1] * pad.height);
      };
      pad.onpointermove = (e) => {
        if (!pad.hasPointerCapture(e.pointerId) || points.length >= 900) return;
        const p = point(e);
        points.push(p);
        ctx.lineTo(p[0] * pad.width, p[1] * pad.height);
        ctx.strokeStyle = "#2463ce";
        ctx.stroke();
      };
      pad.onpointerup = () => {
        if (points.length < 2) return;
        s.path =
          "M 0 0 " +
          points
            .slice(1)
            .map(
              (p) =>
                "L " + p.map((v, i) => (v - points[0][i]).toFixed(4)).join(" "),
            )
            .join(" ");
        input.value = s.path;
      };
    }
    const directions = directionOptions(k, s.direction);
    if (directions)
      field(
        paramBox,
        "方向",
        s.direction || 0,
        (v) => (s.direction = Number(v)),
        "",
        directions,
      );
  };
  const changeEffect = button(
    "更换效果",
    async () => {
      const key = await MotionGallery.pick([obj(s.target)], s.effect);
      if (!key || key === s.effect) return;
      replaceEffect(s, key, obj(s.target));
      selectEffect(key);
      drawChoice();
    },
    "outline",
  );
  function drawChoice() {
    groupBox.replaceChildren(
      MotionArt.icon(s.effect, s.direction),
      nodes("strong", MotionGallery.label(s.effect)),
      changeEffect,
    );
  }
  drawChoice();
  body.append(groupBox, paramBox);
  selectEffect(s.effect);
  field(body, "触发", s.trigger, (v) => (s.trigger = v), "", triggers);
  field(body, "持续时间（秒）", s.duration, (v) => (s.duration = v), "number");
  field(body, "延迟（秒）", s.delay, (v) => (s.delay = v), "number");
  const preview = nodes("div", "", "effect-preview");
  let stopPreview;
  body.append(
    button(
      "预览效果",
      () => {
        stopPreview?.();
        stopPreview = previewStep(preview, s);
      },
      "outline",
    ),
    preview,
  );
  $("dialog").addEventListener(
    "close",
    () => {
      stopPreview?.();
      preview.replaceChildren();
    },
    { once: true },
  );
  $("dialogActions").append(
    button(
      "应用",
      async () => {
        steps[i] = s;
        $("dialog").close();
        if (await commitSteps(loc, steps, i)) MotionGallery.remember(s.effect);
      },
      "primary",
    ),
  );
}
const narrow = matchMedia("(max-width: 820px)");
function showInspector(open) {
  if(open) $("workspace").classList.remove("side-closed");
  $("workspace").classList.toggle("inspector-open", open && narrow.matches);
  $("inspectorToggle").setAttribute(
    "aria-expanded",
    String(open && narrow.matches),
  );
}
function selectInspector(view, reveal = false) {
  if (view==="chat") $("workspace").classList.remove("side-closed");
  inspector = view;
  if (reveal) showInspector(true);
  renderInspector();
}
for (const trigger of document.querySelectorAll("[data-inspector]")) {
  trigger.onclick = () => {
    $("workspace").classList.remove("side-closed");
    selectInspector(trigger.dataset.inspector);
  };
  trigger.onkeydown = (e) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    const tabs = [...document.querySelectorAll("[data-inspector]")];
    const index = tabs.indexOf(trigger);
    const next =
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? tabs.length - 1
          : (index + (e.key === "ArrowLeft" ? -1 : 1) + tabs.length) %
            tabs.length;
    tabs[next].click();
    tabs[next].focus();
  };
}
$("inspectorToggle").onclick = () =>
  showInspector(!$("workspace").classList.contains("inspector-open"));
$("inspectorClose").onclick = () => {
  showInspector(false);
  if(narrow.matches)$("inspectorToggle").focus();
  else {
    $("workspace").classList.add("side-closed");
    $("inspector").querySelector(".on")?.focus();
  }
};
narrow.addEventListener("change", () => showInspector(false));
$("undo").onclick = () => StudioTextEditor.active ? StudioTextEditor.undo(false) : command("undo");
$("redo").onclick = () => StudioTextEditor.active ? StudioTextEditor.undo(true) : command("redo");
const historyPanel = $("undoHistory"), historySteps = $("historySteps");
let historyRequest = 0, historyRevision = null;
function positionHistory() {
  const anchor = $("historyToggle").getBoundingClientRect();
  historyPanel.style.left = Math.max(4,Math.min(anchor.left,innerWidth-historyPanel.offsetWidth-4))+"px";
  historyPanel.style.top = Math.max(4,Math.min(anchor.bottom+5,innerHeight-historyPanel.offsetHeight-4))+"px";
}
async function showHistory() {
  const ticket = ++historyRequest, key = docId;
  $("historyCount").textContent = "";
  historySteps.textContent = "正在读取…";
  positionHistory();
  try {
    if (!await finishEdits()) throw Error("请先处理未保存的修改");
    const history = await api("/api/history/"+key+"?since="+openedRevision);
    if (ticket !== historyRequest || !historyPanel.matches(":popover-open") || docId !== key) return;
    const {position,steps,revision} = history;
    historyRevision = revision;
    if (steps.length === 1) {
      historySteps.textContent = "本次打开后暂无编辑操作";
      positionHistory();
      return;
    }
    $("historyCount").textContent = "本次编辑";
    const buttons = steps.map((label,index) => {
      const b = document.createElement("button");
      b.type = "button";
      b.append(nodes("small",String(index)),nodes("span",label));
      if (index === position) {
        b.setAttribute("aria-current","step");
        b.append(nodes("small","当前"));
      } else if (index > position) b.append(nodes("small","可恢复"));
      b.onclick = () => {
        historyPanel.hidePopover();
        if (docId === key && index !== position) command("history",{position:index},revision);
      };
      return b;
    });
    historySteps.replaceChildren(...buttons.reverse());
    positionHistory();
    historySteps.querySelector('[aria-current="step"]').focus({preventScroll:true});
    historySteps.querySelector('[aria-current="step"]').scrollIntoView({block:"nearest"});
  } catch (error) {
    if (ticket === historyRequest) historySteps.textContent = error.message;
  }
}
historyPanel.addEventListener("beforetoggle", event => {
  historyRequest++;
  historyRevision = null;
  $("historyCount").textContent = "";
  historySteps.replaceChildren();
});
historyPanel.addEventListener("toggle", event => {
  if (event.newState === "open") showHistory();
});
historyPanel.onkeydown = event => {
  event.stopPropagation();
  const direction = {ArrowDown:"nextElementSibling",ArrowUp:"previousElementSibling"}[event.key];
  if (direction) {
    event.preventDefault();
    document.activeElement[direction]?.focus();
  }
};
window.addEventListener("resize", () => {
  // These menus are anchored to a pointer location that is no longer valid.
  for (const menu of document.querySelectorAll("#thumbMenu:popover-open, .component-menu:popover-open"))
    menu.hidePopover();
  if (historyPanel.matches(":popover-open")) positionHistory();
});
$("export").onclick = () => {
  const body = openDialog("导出幻灯片");
  const form = $("exportTemplate").content.firstElementChild.cloneNode(true);
  form.querySelector('[type="button"]').onclick = () => $("dialog").close();
  form.onsubmit = event => {
    event.preventDefault();
    const link = document.createElement("a");
    link.href = "/api/export/" + docId + "?format=" + form.elements.format.value;
    link.download = "";
    $("dialog").close();
    link.click();
  };
  body.append(form);
  form.querySelector(":checked").focus({preventScroll:true});
};
function closeShow() {
  if (stopPlay) stopPlay();
  stopPlay = null;
  $("presentation").hidden = true;
  StudioWebStorage.check();
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
}
async function finishEdits() {
  if (StudioTextEditor.active && !await StudioTextEditor.finish(true))return false;
  if (document.activeElement?.matches("input,textarea,select"))
    document.activeElement.blur();
  await Promise.resolve();
  await writes;
  return !failedWrites.has(docId);
}
async function saveCurrent() {
  const ok = await finishEdits();
  if (!ok) { toast("上一次修改未保存，请检查后重试"); return false; }
  const key = docId, revision = S.revision;
  try {
    const browserCopy = !desktop && await browserCopyBinding(key);
    let file;
    if (browserCopy) {
      const current = await browserCopy.handle.getFile();
      if (current.lastModified !== browserCopy.modified || current.size !== browserCopy.size)
        throw Error("副本文件已在外部修改，请另存为新文件");
      const content = await browserCopyContent(current.name, {id:key, revision, working:true});
      await writeBrowserCopy(browserCopy.handle, content);
      const saved = await browserCopy.handle.getFile();
      browserCopy.modified = saved.lastModified;
      browserCopy.size = saved.size;
      await browserCopyBinding(key,browserCopy);
      const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", await saved.arrayBuffer()));
      const digest = [...bytes].map(n=>n.toString(16).padStart(2,"0")).join("");
      await api("/api/browser-saved",{id:key,revision,name:saved.name,digest});
      file = saved.name;
    } else {
      const result = await api("/api/save-working",{id:key,revision});
      file = result.file;
    }
    saveErrors.delete(key);
    if (docId !== key || S?.revision !== revision) {
      updateSaveStatus();
      toast("已保存先前版本，请再保存最新修改");
      return false;
    }
    S.unsaved = false;
    updateSaveStatus();
    toast(file ? "已保存到 " + file : "已保存到幻灯片库");
    return true;
  } catch (e) {
    saveErrors.add(key);
    updateSaveStatus();
    toast(e.message);
    return false;
  }
}
function checkpointRequest(op,extra={}) {
  return api("/api/document-history",{key:docId,op,...extra});
}
const historyDate=new Intl.DateTimeFormat("zh-CN",{year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false});
let reviewing=false, restoring=false;
$("versionHistory").onclick=openVersionHistory;

async function showDocumentHistory() {
  if (!S || reviewing || leaving || restoring) return;
  reviewing=true;
  try {
    const id=docId;
    if (!await finishEdits()) throw Error("请先处理未保存的修改");
    if (docId!==id || leaving || document.querySelector("dialog[open]")) return;
    await reviewVersions(id);
  } catch (e) { toast(e.message); }
  finally { reviewing=false; }
}

async function reviewVersions(id) {
  const panel=nodes("dialog");
  panel.id="fileChanges";
  panel.setAttribute("aria-labelledby","versionHeading");
  panel.innerHTML=`<header><h2 id="versionHeading">历史版本</h2><span class="version-name"></span>
    <button type="button" aria-label="关闭历史版本" data-act="close">×</button></header>
    <div class="version-main">
      <div class="version-preview">
        <div class="version-caption"><strong></strong><span>只读预览</span></div>
        <div class="version-holder" inert></div>
        <div class="version-pages">
          <button data-act="prev" aria-label="上一页">‹</button>
          <input aria-label="预览页码" inputmode="numeric" size="3" maxlength="5" />
          <span></span>
          <button data-act="next" aria-label="下一页">›</button>
          <button data-act="boards" hidden>查看黑板</button>
        </div>
      </div>
      <ol aria-label="已保存的版本"></ol>
    </div>
    <footer><p role="status"></p><button data-act="back" class="outline">回到原版</button>
      <button data-act="save" class="primary" disabled>保存</button></footer>`;
  const find=selector=>panel.querySelector(selector), act=name=>find('[data-act="'+name+'"]');
  const holder=find(".version-holder"),list=find("ol"),message=find("p"),page=find("input");
  const save=act("save"),back=act("back"),close=act("close"),boards=act("boards");
  find(".version-name").textContent=find(".version-name").title=S.deck.title;
  let history,version,snapshot,canvas,size,loading=0;
  let index=0,board=-1;
  const length=()=>board<0?snapshot.order.length:snapshot.boards.length;
  function fit() { if (canvas) Classpage.fit(canvas,holder,size); }
  const observer=new ResizeObserver(fit);
  function draw() {
    if (!snapshot) return;
    const sheet=board<0?null:snapshot.boards[board];
    size=sheet?.width?sheet:snapshot;
    const slide=sheet?boardSheet(sheet):snapshot.slides[snapshot.order[index]];
    canvas=nodes("div");
    Classpage.mount(canvas,size,slide,source);
    holder.replaceChildren(canvas);
    fit();
    const pos=board<0?index:board;
    page.value=pos+1;
    find(".version-pages span").textContent="/ "+length();
    act("prev").disabled=pos===0;
    act("next").disabled=pos===length()-1;
    boards.hidden=!snapshot.boards?.length;
    boards.textContent=sheet?"查看幻灯片":"查看黑板";
    const heading=find(".version-caption strong");
    heading.textContent=heading.title=sheet?"黑板 "+(pos+1):slide.title||"第 "+(pos+1)+" 页";
  }
  function jump(pos) {
    if (!snapshot) return;
    const next=Math.max(0,Math.min(length()-1,pos));
    if(board<0) index=next; else board=next;
    draw();
  }
  page.onchange=()=>jump(/^\d+$/.test(page.value)?Number(page.value)-1:board<0?index:board);
  page.onkeydown=e=>{if(e.key==="Enter"){e.preventDefault();page.blur();}};
  act("prev").onclick=()=>jump((board<0?index:board)-1);
  act("next").onclick=()=>jump((board<0?index:board)+1);
  boards.onclick=()=>{board=board<0?0:-1;draw();};

  function request(v) {
    return {base:history.revision,savedRevision:history.savedRevision,target:v.revision};
  }
  const current=v=>v.revision===history.savedRevision;
  const name=v=>(v.major?"大版本":"小版本")+" "+v.revision;
  async function select(v) {
    const ticket=++loading;
    const previous=snapshot?.order[index]||pageId;
    snapshot=version=canvas=null;
    save.disabled=true;
    panel.classList.add("loading");
    holder.replaceChildren();
    message.textContent="正在读取版本…";
    for (const row of list.querySelectorAll("button")) {
      row.setAttribute("aria-pressed",String(Number(row.dataset.revision)===v.revision));
    }
    try {
      const deck=current(v) && !history.dirty && S.revision===history.revision ?
        S.deck : (await checkpointRequest("preview",request(v))).deck;
      if (!panel.open || ticket!==loading || docId!==id) return;
      snapshot=deck;
      board=-1;
      index=Math.max(0,deck.order.indexOf(previous));
      draw();
      panel.classList.remove("loading");
      version=v;
      save.disabled=history.dirty || current(v);
      message.textContent=history.dirty?"有未保存的修改。请回到原版保存后再回档。":
        current(v)?(history.versions.length>1?"选择其他版本即可预览。":"修改并保存后，可在这里查看旧版本。"):
        "正在预览"+name(v)+"，原版未改变。";
    } catch (e) { if (ticket===loading) message.textContent=e.message; }
  }

  async function apply() {
    if (restoring || !version || save.disabled || docId!==id || document.querySelector(".version-confirm[open]")) return;
    const target=version;
    const confirmBox=nodes("dialog","","version-confirm");
    confirmBox.setAttribute("aria-labelledby","confirmRestore");
    confirmBox.innerHTML=`<h2 id="confirmRestore"></h2><p></p>
      <form method="dialog"><button class="outline" value="cancel" autofocus>取消</button>
      <button class="primary" value="restore">确认回档</button></form>`;
    confirmBox.querySelector("h2").textContent="将"+name(target)+"设为当前版本并保存？";
    const pages=snapshot.order.length,boardCount=snapshot.boards?.length||0;
    confirmBox.querySelector("p").textContent="整份文稿将恢复为 "+pages+" 页幻灯片、"+boardCount+
      " 块黑板。回档前的原版会保留为大版本，可在历史版本中找回。";
    document.body.append(confirmBox);
    confirmBox.onkeydown=e=>{if((e.ctrlKey || e.metaKey) && e.key.toLowerCase()==="s")e.preventDefault();};
    confirmBox.showModal();
    const accepted=await new Promise(resolve=>confirmBox.onclose=()=>resolve(confirmBox.returnValue==="restore"));
    confirmBox.remove();
    if (!accepted || !panel.open || target!==version || docId!==id) return;
    restoring=true;
    save.disabled=back.disabled=close.disabled=true;
    find(".version-main").inert=true;
    message.textContent="正在保存…";
    let committed=false;
    try {
      if (S.revision!==history.revision) throw Error("文稿已变化，请重新打开历史版本");
      const copy=!desktop && await browserCopyBinding(id);
      if (copy) {
        const file=await copy.handle.getFile();
        if (file.lastModified!==copy.modified || file.size!==copy.size) throw Error("副本文件已在外部修改，请先检查原文件");
        if (await copy.handle.requestPermission({mode:"readwrite"})!=="granted") throw Error("未获得文件写入权限");
      }
      const result=await checkpointRequest(copy?"restore":"commit",request(target));
      if (result.unchanged) {panel.close();toast("所选版本与当前内容相同");return;}
      committed=true;
      selected=[];clearMark();step=0;
      switchRail(false);
      recentPages.clear();
      changePageId(snapshot.order[index]);
      await refresh(true);
      if (docId!==id || S.revision!==result.revision) throw Error("回档后有新的协作修改，请检查当前内容");
      startHistory(S);
      globalThis.KeyeDeckFonts?.activate(S.deck,source);
      if (board>=0 && S.deck.boards?.[board]) {boardIndex=board;switchRail(true);}
      if (copy && !await saveCurrent()) throw Error("编辑器已回档，副本未保存。请重试保存或另存为。");
      panel.close();
      toast("已回档并保存，可在历史版本中找回回档前的原版");
    } catch (error) {
      if (committed) { panel.close();toast(error.message); }
      else {
        message.textContent=error.message;
        save.disabled=false;
      }
    } finally {
      restoring=false;
      back.disabled=close.disabled=false;
      find(".version-main").inert=false;
    }
  }

  close.onclick=back.onclick=()=>panel.close();
  panel.oncancel=e=>{if(restoring)e.preventDefault();};
  save.onclick=apply;
  panel.onkeydown=e=>{
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase()==="s") {
      e.preventDefault();
      if(!e.repeat && !e.shiftKey)save.click();
    } else if(e.target!==page && ["ArrowLeft","ArrowRight","PageDown","PageUp"].includes(e.key)){
      e.preventDefault();
      if (snapshot && !restoring) act(["ArrowLeft","PageUp"].includes(e.key)?"prev":"next").click();
    }
  };
  panel.classList.add("loading");
  document.body.append(panel);
  panel.showModal();
  observer.observe(holder);
  panel.onclose=()=>{++loading;observer.disconnect();panel.remove();};
  message.textContent="正在读取历史版本…";
  try {
    history=await checkpointRequest("timeline");
    if (!panel.open || id!==docId) return;
    if (history.revision!==S.revision) throw Error("文稿已变化，请重新打开历史版本");
    for (const v of history.versions) {
      const row=nodes("li"),pick=nodes("button");
      pick.dataset.revision=v.revision;
      pick.append(nodes("strong",name(v)));
      const tag=current(v)?"当前版本":v.beforeRestore?"回档前":v.revision===0?"初始版本":"";
      if (tag) pick.append(nodes("span",tag));
      if (v.saved_ms) pick.append(nodes("time",historyDate.format(v.saved_ms)));
      pick.onclick=()=>select(v);
      row.append(pick);
      list.append(row);
    }
    const saved=history.versions.find(current);
    if (saved) await select(saved);
    else message.textContent="未找到当前存档，请检查原文件。";
  } catch(e) { message.textContent=e.message; }
}

function exitChoice() {
  const dialog=nodes("dialog","","exit-choice");
  dialog.setAttribute("aria-labelledby","exitChoiceTitle");
  const heading=nodes("h2","保存对《"+S.deck.title+"》的修改？");
  heading.id="exitChoiceTitle";
  dialog.append(heading);
  const actions=nodes("div","","buttonline");
  for (const [label,id] of [["保存并退出","save"],["不保存并退出","discard"],["取消","cancel"]])
    actions.append(button(label,()=>dialog.close(id),id==="save"?"primary":"outline"));
  dialog.append(actions);document.body.append(dialog);
  return new Promise(resolve=>{
    dialog.addEventListener("close",()=>{const result=dialog.returnValue;dialog.remove();resolve(result);},{once:true});
    dialog.showModal();
  });
}
let leaving=null;
function requestLeave() {
  if (restoring) return Promise.resolve(false);
  if (!leaving) leaving=leaveDocument().catch(e=>{toast(e.message);return false;}).finally(()=>{leaving=null;});
  return leaving;
}
async function leaveDocument() {
  if (!S || !docId) return true;
  if (!await finishEdits()) {toast("请先处理未保存的修改");return false;}
  const id=docId;
  let h=await checkpointRequest("list"), op="leave";
  if(h.dirty && h.revision!==S.revision) {await refresh(true);throw Error("文稿已同步其他修改，请重新确认");}
  if (h.dirty) {
    const decision=await exitChoice();
    if (decision!=="save" && decision!=="discard") return false;
    if (decision==="save") {
      if (id!==docId || S.revision!==h.revision) throw Error("文稿已变化，请重新确认");
      if (!await saveCurrent()) return false;
      const saved=await checkpointRequest("list");
      if(saved.revision!==h.revision || saved.dirty) throw Error("保存后文稿已变化，请重新确认");
      h=saved;
    } else op="discard";
  }
  await checkpointRequest(op,{base:h.revision,savedRevision:h.savedRevision,opened:openedRevision,actor});
  if(S) S.unsaved=false;
  return true;
}
const browserCopies = new Map();
// Reopening the editor on the same browser origin should retain its granted handle.
async function browserCopyBinding(key, value) {
  if (value) browserCopies.set(key,value);
  else if (browserCopies.has(key)) return browserCopies.get(key);
  if (!window.indexedDB) return browserCopies.get(key);
  let db;
  try {
    db = await new Promise((resolve,reject) => {
      const request = indexedDB.open("keye-working-files",1);
      request.onupgradeneeded = () => request.result.createObjectStore("copies");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return await new Promise((resolve,reject) => {
      const tx = db.transaction("copies",value ? "readwrite" : "readonly");
      const store = tx.objectStore("copies"), op = value ? store.put(value,key) : store.get(key);
      tx.oncomplete = () => resolve(value || op.result);
      tx.onabort = () => reject(tx.error);
    });
  } catch { return browserCopies.get(key); }
  finally { db?.close(); }
}
async function browserCopyContent(name, args) {
  if (/\.htmlppt$/i.test(name))
    return api("/api/browser-copy", {...args, format:"htmlppt"}, {binaryResponse:true});
  return (await api("/api/browser-copy", {...args, format:"html"})).html;
}
async function writeBrowserCopy(handle,blob) {
  const writer = await handle.createWritable();
  try { await writer.write(blob); await writer.close(); }
  catch (error) { await writer.abort().catch(()=>{}); throw error; }
}
async function editSavedCopy(source, key, slideId) {
  if (source !== docId) return;
  const opened = await openDeck(key);
  if (!opened || docId !== key) {
    if (docId === source) toast("副本已保存，当前窗口仍在编辑原稿。");
    return;
  }
  if (S.deck.slides[slideId]) pickPage(slideId);
  toast("已切换到副本：" + S.deck.title);
}
$("saveAs").onclick = async () => {
  if (!S || $("saveAs").disabled) return;
  const source = docId, slideId = pageId;
  $("saveAs").disabled = true;
  try {
    if (!await finishEdits() || docId !== source) throw Error("请先确认当前修改已保存");
    if (desktop) {
      const result = await new Promise((resolve,reject) => {
        const receive = ({data}) => {
          if (data?.type !== "save-as-done" || data.source !== source) return;
          desktop.removeEventListener("message",receive);
          if (data.error) reject(Error(data.error)); else resolve(data.id);
        };
        desktop.addEventListener("message",receive);
        desktop.postMessage("save-as:"+source+":"+S.revision);
      });
      if (result) await editSavedCopy(source,result,slideId);
    } else {
      if (!window.showSaveFilePicker) throw Error("请使用可页桌面版或支持文件选择器的浏览器另存为");
      const stem = S.deck.title.replace(/[<>:"/\\|?*\u0000-\u001f]/g,"_").slice(0,100);
      const handle = await window.showSaveFilePicker({suggestedName:stem+" - 副本.htmlppt",
        types:[{description:"可页幻灯片",accept:{"application/octet-stream":[".htmlppt"]}},
               {description:"离线 HTML",accept:{"text/html":[".html"]}}]});
      if (!/\.(htmlppt|html)$/i.test(handle.name)) throw Error("请选择 HTMLPPT 或 HTML 文件");
      const original = await browserCopyBinding(source);
      if (original && await original.handle.isSameEntry(handle)) throw Error("请选择其他文件名或位置");
      const content = await browserCopyContent(handle.name,
        {id:source, revision:S.revision, title:handle.name.replace(/\.[^.]+$/,"")});
      await writeBrowserCopy(handle, content);
      const file = await handle.getFile();
      const {id} = await importSlideFile(file);
      await browserCopyBinding(id,{handle,modified:file.lastModified,size:file.size});
      await editSavedCopy(source,id,slideId);
    }
  } catch (error) {
    if (error.name !== "AbortError") toast(error.message);
  } finally { $("saveAs").disabled = false; }
};
$("save").onclick = saveCurrent;
$("open").onclick = async () => {
  if (await finishEdits()) library().catch((e) => toast(e.message));
  else toast("请先处理未保存的修改");
};
let workspaceOptions = {};
function applyWorkspaceOptions(options) {
  const changed = options.liveComponents !== workspaceOptions.liveComponents;
  workspaceOptions = options;
  updateSendOptions(options);
  $("workspace").classList.toggle("plain-board", !options.grid);
  EditorLayout.restoreWidths(options);
  if (changed && S) { recentPages.clear(); paint(); }
}
const prefsDialog = $("editorSettings");
let prefsDocument = null, prefsOpening = 0;
const editorRetention = SettingsScreen.retention($("libraryRetention"));
function updateSendOptions(options) {
  workspaceOptions.sendSelection = options.sendSelection;
  workspaceOptions.holdEnterToCancel = options.holdEnterToCancel;
  workspaceOptions.resetScopeOnPageChange = options.resetScopeOnPageChange !== false;
  $("message").title = options.holdEnterToCancel
    ? "短按 Enter 发送，长按 0.7 秒取消发送，Ctrl+Enter 换行"
    : "Enter 发送，Ctrl+Enter 换行";
}
const loadSelectionPreference = SettingsScreen.selectionPreference($("selectionPreference"), options => {
  updateSendOptions(options);
  AgentActivity.preferences(options);
  if (S) renderDock();
});

function prefsCurrent(opening) {
  return prefsDialog.open && prefsDocument === docId && opening === prefsOpening;
}
function updateConnectionSettings() {
  $("prefAgentState").textContent = SessionDock.bound || SessionDock.pending || SessionDock.expired || !SessionDock.ready
    ? SessionDock.describe() : "未连接";
  $("prefModelState").textContent = workerDeck === docId && workerModel ? workerModel : "未连接";
  $("prefConnection").disabled = !SessionDock.ready;
}
async function showEditorCategory(key) {
  const opening = prefsOpening;
  if (key === "canvas") {
    $("prefGrid").checked = !!workspaceOptions.grid;
    $("prefAutoSnap").checked = workspaceOptions.autoSnap !== false;
  }
  if (key === "animation") $("prefLive").value = workspaceOptions.liveComponents ? "live" : "poster";
  if (key === "agent") {
    updateConnectionSettings();
    try {
      const [status] = await Promise.all([api("/api/agent"), SessionDock.refresh(), loadSelectionPreference()]);
      if (!prefsCurrent(opening)) return;
      workerDeck = status.deck; workerModel = status.model;workerEffort=status.effort;
      updateConnectionSettings();
    } catch (error) { if (prefsCurrent(opening)) $("agentPrefStatus").textContent = error.message; }
  }
  if (key === "versions") await editorRetention.load();
}
const editorPreferences = SettingsScreen.create(prefsDialog, "编辑器设置", showEditorCategory);
$("settings").onclick = () => {
  prefsOpening++; prefsDocument = docId; editorRetention.reset();
  $("versionDeck").textContent = $("modelDeck").textContent = S.deck.title;
  prefsDialog.querySelectorAll('[role="status"]').forEach(n => n.textContent = "");
  editorPreferences.open("canvas");
};
for (const [id, name] of [["prefGrid","grid"],["prefAutoSnap","autoSnap"]]) {
  const input = $(id);
  input.onchange = async () => {
    input.disabled = true;
    $("canvasPrefStatus").textContent = "";
    try {
      const saved = await api("/api/workspace-options",{[name]:input.checked});
      workspaceOptions[name] = saved[name];
      if (name === "grid") $("workspace").classList.toggle("plain-board", !saved.grid);
    } catch (error) {
      input.checked = workspaceOptions[name] !== false;
      $("canvasPrefStatus").textContent = error.message;
    } finally { input.disabled = false; }
  };
}
$("prefLive").onchange = async e => {
  const input=e.target; input.disabled=true;
  try { await EditorPreview.setLive(input.value==="live"); }
  catch(error){input.value=workspaceOptions.liveComponents?"live":"poster";$("animationPrefStatus").textContent=error.message;}
  finally{input.disabled=false;}
};
$("resetEditorLayout").onclick = async e => {
  const btn=e.currentTarget; btn.disabled=true;
  try { await EditorLayout.reset(); $("canvasPrefStatus").textContent="已恢复默认布局"; }
  catch(error){$("canvasPrefStatus").textContent=error.message;}
  finally{btn.disabled=false;}
};
$("prefHistory").onclick=()=>{
  if(prefsDocument!==docId)return;
  prefsDialog.close();openVersionHistory();
};
$("prefConnection").onclick=()=>{
  prefsDialog.close();SessionDock.dialog().catch(e=>toast(e.message));
};
for(const [title,items] of [
  ["编辑",[["打开","Ctrl + O"],["保存","Ctrl + S"],["另存为","Ctrl + Shift + S"],["撤销","Ctrl + Z"],["重做","Ctrl + Y"],["查找幻灯片","Ctrl + F"],["发送协作留言","Enter"],["协作对话换行","Ctrl + Enter"]]],
  ["画布",[["矩形标记或重新标记","Alt + 拖动"],["取消当前标记","Ctrl+D"],["缩放画布","Ctrl + 滚轮"],["微移选中对象","方向键"],["大步移动选中对象","Shift + 方向键"]]],
  ["放映",[["从头放映","F5"],["从当前页放映","Shift + F5"],["上一步 / 下一步","←","→"],["上一页 / 下一页","↑","↓"],["退出放映","Esc"]]],
]){
  const card=nodes("div","","prefs-card");
  for(const [label,...keys] of items){
    const row=nodes("div","","prefs-row"),chords=nodes("span","","prefs-keys");
    for(const key of keys)chords.append(nodes("kbd",key));
    row.append(nodes("span",label),chords);card.append(row);
  }
  $("shortcutGroups").append(nodes("h3",title),card);
}
const desktop =
  new URLSearchParams(location.search).has("desktop") && window.chrome?.webview;
if (!desktop) {
  addEventListener("beforeunload",e=>{
    if(restoring || S?.unsaved || sending || failedWrites.has(docId)){e.preventDefault();e.returnValue="";}
  });
  addEventListener("pagehide",()=>{
    if(docId)navigator.sendBeacon("/api/document-history",JSON.stringify({key:docId,op:"archive-saved"}));
  });
}

let pathFlash = null;
function clearPathFlash() {
  pathFlash?.remove();
  pathFlash = null;
}
function revealPaths(field, lines) {
  field.focus({preventScroll:true});
  field.setSelectionRange(field.value.length, field.value.length);
  field.scrollTop = field.scrollHeight;
  clearPathFlash();
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  // A transparent copy of the new lines wraps at the same width. The
  // actual textarea stays editable and retains its selection and focus.
  const flash = nodes("div", lines.join("\n"), "path-flash");
  const style = getComputedStyle(field);
  Object.assign(flash.style, {
    width: field.clientWidth + "px", maxHeight: field.clientHeight + "px",
    font: style.font, lineHeight: style.lineHeight, padding: style.padding,
    letterSpacing: style.letterSpacing,
  });
  flash.setAttribute("aria-hidden", "true");
  field.parentElement.append(flash);
  pathFlash = flash;
  const fade = flash.animate([{opacity:1}, {opacity:0}], {duration:600,easing:"ease-out"});
  fade.onfinish = () => { if (pathFlash === flash) clearPathFlash(); };
}
$("message").addEventListener("scroll", e => {
  const f = e.target;
  if (pathFlash && f.scrollHeight - f.scrollTop - f.clientHeight > 1) clearPathFlash();
});
async function addFeedbackFiles(files) {
  const key = currentDraft;
  if (!files.length || !key || !chatAvailable() || feedbackSending) return;
  if (attachingFiles.has(key)) return toast("上一批文件正在处理，请稍后添加");
  clearPendingEnter();
  const field = $("message"), focus = document.activeElement;
  const initial = field.value, start = field.selectionStart, end = field.selectionEnd;
  const scroll = field.scrollTop;
  const apiMode = apiFileMode();
  attachingFiles.add(key);
  renderDock();
  function append(paths) {
    const visible = key === currentDraft;
    const text = visible ? field.value : restoreDraft(key) || "";
    const lines = new Set(text.split(/\r?\n/));
    const added = [...new Set(paths)].filter(path => !lines.has(path));
    if (!added.length) return;
    const suffix = (text && !text.endsWith("\n") ? "\n" : "") + added.join("\n");
    messageDraft.set(key,text + suffix);
    if (!visible) return;
    const follow = field.clientHeight && !field.disabled && field.value === initial &&
      field.selectionStart === start && field.selectionEnd === end && field.scrollTop === scroll &&
      (document.activeElement === focus || document.activeElement === field ||
       (focus === $("addFeedbackFiles") && document.activeElement === document.body));
    field.setRangeText(suffix, text.length, text.length, follow ? "end" : "preserve");
    sizeMessage();
    if (follow) revealPaths(field, added);
  }
  try {
    function imageMime(file){
      if(["image/png","image/jpeg","image/webp","image/gif"].includes(file.type))return file.type;
      if(file.type && file.type!=="application/octet-stream")return "";
      return ({png:"image/png",jpg:"image/jpeg",jpeg:"image/jpeg",webp:"image/webp",gif:"image/gif"})[file.name.split(".").pop().toLowerCase()]||"";
    }
    if(apiMode){
      if(!desktop && !window.confirm("将附件保存在本机幻灯片库？发送时会把内容交给所选 API。"))return;
      const items=draftImages(key);
      if(items.size+files.length>12)throw Error("每条消息最多添加 12 个附件");
      for(const file of files){
        const ref=await attachmentAsset(file);
        items.set(uuid(),ref);
        if(currentDraft===key)paintFiles();
      }
      return;
    }
    if(!desktop && !window.confirm("在本机幻灯片库保存这些附件，并添加到留言？"))return;
    const paths=desktop ? await originalFilePaths(files) : [];
    let failed=0;
    if(!desktop){
      for(const file of files){
        try{
          const result=await api("/api/feedback-file",file,{headers:{"X-Filename":encodeURIComponent(file.name)}});
          paths.push(result.path);
        }catch{paths.push(null);}
      }
    }
    // Expose the whole batch immediately. Image storage can finish after
    // that without moving the caret or rewriting a newer draft.
    append(paths.filter(Boolean));
    const images=new Map();
    files.forEach((file,i)=>{
      if(!paths[i])failed++;
      else if(imageMime(file))images.set(paths[i],file);
    });
    if(failed && key===currentDraft)toast(failed+" 个文件未能添加，请重新选择。");
    let missing=0;
    for(const [path,file] of images){
      try{
        const result=await api("/api/asset",file,{headers:{"Content-Type":imageMime(file)}});
        draftImages(key).set(path,result.asset);
      }catch{missing++;}
    }
    if(missing && key===currentDraft)toast(missing+" 张图片未能保存到素材库，文件路径已保留。");
  } catch (error) { toast(error.message); }
  finally {
    attachingFiles.delete(key);
    if (S) renderDock();
  }
}
$("message").addEventListener("paste",e=>{
  if(!apiFileMode() && e.clipboardData && !e.clipboardData.files.length){
    const text=e.clipboardData.getData("text/plain").trim();
    const match=SessionDock.controlPrompt(text);
    if(match && match.start===0 && match.end===text.length){
      e.preventDefault();
      toast("已配对，连接提示词不用再粘贴。原内容已保留，请直接输入要求。");
    }
    return;
  }
  if(!apiFileMode() || !e.clipboardData?.files.length)return;
  e.preventDefault();
  addFeedbackFiles(Array.from(e.clipboardData.files));
});
const composer = $("message").closest(".composer");
$("apiFiles").addEventListener("wheel",e=>{
  const list=e.currentTarget;
  if(!e.deltaY || e.ctrlKey || list.scrollWidth<=list.clientWidth)return;
  e.preventDefault();
  list.scrollLeft+=e.deltaY;
},{passive:false});
for(const type of ["dragover","drop"])$("connectAgent").addEventListener(type,e=>{
  if(chatAvailable() || !e.dataTransfer?.types.includes("Files"))return;
  e.preventDefault();
  e.stopPropagation();
  e.dataTransfer.dropEffect="none";
});
$("addFeedbackFiles").onclick = () => {
  if(!chatAvailable())return;
  const picker=$("feedbackFiles");
  picker.dataset.draft=currentDraft;
  picker.click();
};
$("feedbackFiles").onchange = e => {
  const files = Array.from(e.target.files);
  e.target.value = "";
  if(!e.target.dataset.draft || e.target.dataset.draft===currentDraft)addFeedbackFiles(files);
  delete e.target.dataset.draft;
};
composer.addEventListener("dragover", e => {
  if (!e.dataTransfer.types.includes("Files")) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = "copy";
  composer.classList.add("file-hover");
});
composer.addEventListener("dragleave", e => {
  if (!composer.contains(e.relatedTarget)) composer.classList.remove("file-hover");
});
composer.addEventListener("drop", e => {
  composer.classList.remove("file-hover");
  if (!e.dataTransfer.types.includes("Files")) return;
  e.preventDefault();
  e.stopPropagation();
  const items = Array.from(e.dataTransfer.items);
  if (items.some(item => item.webkitGetAsEntry?.()?.isDirectory)) return toast("请拖入文件");
  addFeedbackFiles(Array.from(e.dataTransfer.files));
});
// The feedback composer owns its drops. Elsewhere import documents without
// interfering with step reordering, editing or an active presentation.
function acceptsDocuments(e) {
  return !e.defaultPrevented && e.dataTransfer?.types.includes("Files") &&
    !document.querySelector("dialog[open], #presentation:not([hidden])");
}
document.addEventListener("dragover", e => {
  if (!acceptsDocuments(e)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = "copy";
});
document.addEventListener("drop", e => {
  if (!acceptsDocuments(e)) return;
  e.preventDefault();
  const files = KeyeImports.dropped(e.dataTransfer);
  if (files?.length) KeyeImports.add(files, "open", files.length === 1);
});
if (desktop) {
  desktop.addEventListener("message", async ({ data }) => {
    if (data === "flush") {
      desktop.postMessage("exit-responding");
      desktop.postMessage(await KeyeImports.canExit() && await requestLeave() ? "saved" : "close-cancelled");
    }
  });
}
async function present(fromStart = false) {
  dismissDesign();
  EditorPreview.reset();
  stopInlinePreview?.();
  stopInlinePreview = null;
  if (!(await finishEdits())) return toast("请先解决保存问题，再开始放映");
  const id = fromStart ? S.deck.order[0] : pageId;
  if (desktop) {
    desktop.postMessage("present:" + docId + ":" + id);
    return;
  }
  const darkToolbar = await SettingsScreen.darkToolbar().catch(() => workspaceOptions.darkToolbar);
  const wrap = $("presentation");
  wrap.hidden = false;
  const base = S.revision;
  stopPlay = Classpage.play(S.deck, source, $("stage"), $("controls"), {
    deckId:docId, darkToolbar,
    page: S.deck.order.indexOf(id),
    saveInk: async (edits,request) => {
      await api("/api/presentation-ink/" + docId, {base, edits, request});
      await refresh(true);
    },
    close: closeShow,
  });
}
$("presentFromStart").onclick = () => present(true);
$("present").onclick = () => present();
document.addEventListener("keydown", (e) => {
  if (!S || drag || stopPlay || document.querySelector("dialog[open]") || e.isComposing) return;
  const key = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && key === "s") {
    e.preventDefault();
    $("saveAs").click();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && ["o", "s"].includes(key)) {
    e.preventDefault();
    $(key === "s" ? "save" : "open").click();
    return;
  }
  if (e.key === "F5" && !e.ctrlKey && !e.altKey && !e.metaKey) {
    e.preventDefault();
    present(!e.shiftKey);
    return;
  }
  if(viewingBoards){
    if(boardList?.length && ["ArrowUp","ArrowDown","PageUp","PageDown"].includes(e.key)){
      e.preventDefault();
      boardIndex=Math.max(0,boardIndex+(e.key.endsWith("Up")?-1:1));
      renderBoards();$("boardThumbs").children[boardIndex].focus({preventScroll:true});
    }
    return;
  }
  if (
    !S ||
    stopPlay ||
    $("dialog").open ||
    ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)
  )
    return;
  if (EditorCommands.shortcut(e)) return;
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && key === "a") {
    if (e.defaultPrevented || StudioTextEditor.active || document.activeElement?.isContentEditable ||
        e.target.closest?.("input, textarea, select, [contenteditable=true], [role=textbox]")) return;
    const range = window.getSelection();
    if (!range?.isCollapsed && range?.anchorNode?.parentElement?.closest("#panelbody, #chatPane")) return;
    e.preventDefault();
    if (drag) return;
    range?.removeAllRanges();
    choose([...slide().order]);
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
    e.preventDefault();
    findText();
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
    e.preventDefault();
    const op=e.shiftKey ? "redo" : "undo";
    if(EditorCommands.pending)command(op);
    else $(op).click();
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
    e.preventDefault();
    if(EditorCommands.pending)command("redo");
    else $("redo").click();
  } else if (e.key === "Delete") {
    e.preventDefault();
    if (inspector==="time" && $("panelbody").contains(document.activeElement)) {
      const loc=stepLocation();
      deleteAnimations(loc,animationSelection(loc).indices);
    } else removeObjects();
  } else if (
    selected.length &&
    ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)
  ) {
    e.preventDefault();
    const k = ["ArrowLeft", "ArrowRight"].includes(e.key) ? "x" : "y",
      v = ["ArrowLeft", "ArrowUp"].includes(e.key) ? -1 : 1;
    EditorCommands.nudge(k,v * (e.shiftKey ? 10 : 1));
  }
});
async function start() {
  EditorCommands.bind();
  $("connectAgent").disabled = true;
  await workspaceLogin();
  const [agentStatus, options] = await Promise.all([api("/api/agent"), api("/api/workspace-options")]);
  applyWorkspaceOptions(options);
  workerModel = agentStatus.model;
  workerDeck = agentStatus.deck;
  workerEffort=agentStatus.effort;
  const query = new URLSearchParams(location.search);
  const requested = query.get("deck");
  try {
    await openDeck(requested);
    if (query.get("history")==="1") openVersionHistory();
  } catch (error) {
    const body = openDialog("无法打开幻灯片");
    body.append(nodes("p",error.message), button("返回主页", () => location.replace(workspaceURL()), "primary"));
    return;
  }
  KeyeImports.start({open: id => openDeck(id), notice: toast});
  if(query.has("connect"))await creationMode({mode:query.get("connect"),profile:{id:query.get("profile"),revision:query.get("profileRev")}});
  let polling = false;
  setInterval(async () => {
    if (!S || sending || drag || polling || StudioTextEditor.active ||
        (document.querySelector("dialog[open]") && !$("sessionSheet"))) return;
    polling = true;
    try {
      const id=docId, marker=SessionDock.marker;
      const r = await api("/api/revision/" + id + SessionDock.pollQuery());
      if(id!==docId)return;
      if (!prefsDialog.open && !$("prefAutoSnap").disabled && typeof r.autoSnap === "boolean")
        workspaceOptions.autoSnap = r.autoSnap;
      if (!prefsDialog.open && typeof r.sendSelection === "boolean" &&
          (workspaceOptions.sendSelection !== r.sendSelection ||
           workspaceOptions.resetScopeOnPageChange !== (r.resetScopeOnPageChange !== false) ||
           workspaceOptions.holdEnterToCancel !== r.holdEnterToCancel)) {
        updateSendOptions(r);
        renderDock();
      }
      if(r.apiModel!==undefined && ((workerDeck===id?workerModel:"")!==r.apiModel ||
          (r.apiModel && r.effort?.revision!==workerEffort?.revision))){
        workerEffort=r.effort;
        workerModel=r.apiModel;workerDeck=r.apiModel?id:"";renderDock();
      }
      if(r.apiModel && workerDeck===id && workerEffort){
        workerEffort=r.effort;
        renderNativeLoop(workerEffort);
        contextMeter(r.apiModel,workerEffort);
      }
      if(r.session && marker===SessionDock.marker)SessionDock.update(r.session,id);
      if (r.revision > S.revision && !StudioTextEditor.active) {
        await refresh();
      }
      if (syncInterrupted) { syncInterrupted = false; updateSaveStatus(); }
    } catch (e) {
      syncInterrupted = true;
      updateSaveStatus();
    } finally {
      polling = false;
    }
  }, 800);
}
addEventListener("pageshow", e => {
  if (e.persisted && S) refresh(false, true).catch(error => toast(error.message));
});
start().catch((e) => toast(e.message));
