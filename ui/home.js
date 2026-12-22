"use strict";
const get = (id) => document.getElementById(id);
const node = (tag, text = "", className = "") =>
  Object.assign(document.createElement(tag), { textContent: text, className });
let items = [],
  section = "recent",
  busy = false;
let sort = "opened", batch = false, visible = [];
const selected = new Set();
const nameOrder = new Intl.Collator("zh-CN", {numeric:true, sensitivity:"base"});
const dateFormat = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "short",
  day: "numeric",
});
const timeFormat = new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

function openedLabel(ms) {
  if (ms == null) return "尚无打开记录";
  const date = new Date(ms);
  return (
    (date.toDateString() === new Date().toDateString()
      ? "今天"
      : dateFormat.format(date)) +
    " " +
    timeFormat.format(date)
  );
}

let renderer;
function loadRenderer() {
  if (!renderer) {
    renderer = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "/player.js";
      script.onload = resolve;
      script.onerror = () => {
        renderer = null;
        script.remove();
        reject(Error("无法加载封面"));
      };
      document.head.append(script);
    });
  }
  return renderer;
}
const covers = new Map();
function loadCover(target) {
  const key = target.dataset.deck + "/" + target.dataset.revision;
  if (!covers.has(key)) {
    if (covers.size >= 48) covers.delete(covers.keys().next().value);
    const request = api("/api/cover/" + target.dataset.deck).catch((error) => {
      if (covers.get(key) === request) covers.delete(key);
      throw error;
    });
    covers.set(key, request);
  }
  return covers.get(key);
}
const fitCovers = new ResizeObserver((entries) => {
  for (const { target } of entries) {
    if (target.firstChild)
      Classpage.fit(target.firstChild, target, target.coverSize);
  }
});
const loadCovers = new IntersectionObserver(
  (entries) => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      loadCovers.unobserve(target);
      Promise.all([loadCover(target), loadRenderer()])
        .then(([cover]) => {
          if (!target.isConnected) return;
          target.coverSize = { width: cover.width, height: cover.height };
          const canvas = node("div");
          target.replaceChildren(canvas);
          Classpage.mount(
            canvas,
            target.coverSize,
            cover.page,
            (id) => "/asset/" + id,
          );
          Classpage.fit(canvas, target, target.coverSize);
          fitCovers.observe(target);
        })
        .catch(() => {
          if (target.isConnected) target.textContent = "封面暂不可用";
        });
    }
  },
  { rootMargin: "80px" },
);

function card(item) {
  const a = node("a", "", "card");
  a.href = workspaceURL(item.id);
  a.setAttribute("aria-label", "打开幻灯片：" + item.title);
  const preview = node("div", "", "preview");
  preview.setAttribute("aria-hidden", "true");
  const paper = node("div", "", "paper");
  paper.dataset.deck = item.id;
  paper.dataset.revision = item.revision;
  preview.append(paper);
  const title = node("strong", item.title, "card-title");
  title.title = item.title;
  if (item.pin_order) {
    const pin = node("span", "", "pinned-mark");
    pin.setAttribute("aria-hidden", "true");
    pin.title = "已置顶";
    pin.innerHTML = '<svg viewBox="0 0 24 24"><path d="M7 3h10v2l-1.5 1.5v5L19 15v1H5v-1l3.5-3.5v-5L7 5Z"/><path d="M12 16v6"/></svg>';
    title.prepend(pin);
    a.setAttribute("aria-label", "打开幻灯片：" + item.title + "，已置顶");
  }
  const meta = node("div", "", "metadata");
  const timeKind = sort === "created" ? "创建" : sort === "modified" ? "修改" : "打开";
  const time = item[{创建:"created_ms", 修改:"modified_ms", 打开:"opened_ms"}[timeKind]];
  meta.append(
    node("span", item.pages + " 页"),
    node("span", "·"),
    node("span", item.updated_guide ? "新版指南 · 点击开始学习" : item.unread_guide ? "点击开始学习" :
      time == null ? "暂无" + timeKind + "时间" : timeKind + "于 " + openedLabel(time)),
  );
  a.append(preview, title, meta);
  if (batch) {
    a.removeAttribute("href");
    a.tabIndex = 0;
    a.setAttribute("role", "checkbox");
    a.setAttribute("aria-label", item.title);
    a.setAttribute("aria-checked", String(selected.has(item.id)));
    a.onclick = () => {
      if (busy) return;
      if (!selected.delete(item.id)) selected.add(item.id);
      a.setAttribute("aria-checked", String(selected.has(item.id)));
      updateBatchBar();
    };
  }
  a.oncontextmenu = (event) => {
    event.preventDefault();
    showMenu(item, a, event.clientX, event.clientY);
  };
  a.onkeydown = (event) => {
    if (batch && ["Enter", " "].includes(event.key)) {
      event.preventDefault();
      a.click();
      return;
    }
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      event.preventDefault();
      const box = a.getBoundingClientRect();
      showMenu(item, a, box.left + 12, box.top + 12);
    }
  };
  loadCovers.observe(paper);
  return a;
}
function render() {
  closeMenu();
  const recent = section === "recent";
  get("heading").textContent = recent ? "最近打开" : section === "concealed" ? "已隐藏" : "全部幻灯片";
  for (const id of ["recent", "all", "concealed"]) {
    if (id === section) get(id).setAttribute("aria-current", "page");
    else get(id).removeAttribute("aria-current");
  }
  const query = get("query").value.trim().toLocaleLowerCase();
  visible = items.filter(
    (item) =>
      Boolean(item.hidden) === (section === "concealed") &&
      (!recent || item.opened_ms != null || item.unread_guide || item.pin_order) &&
      item.title.toLocaleLowerCase().includes(query),
  );
  if (sort === "name") visible.sort((a,b) => nameOrder.compare(a.title,b.title) || b.created_order-a.created_order);
  if (sort === "created" || sort === "modified") {
    const time = sort+"_ms", order = sort+"_order";
    visible.sort((a,b) => (b[time]||0)-(a[time]||0) || b[order]-a[order]);
  }
  // Stable sort leaves the user's selected ordering intact below the pins.
  visible.sort((a, b) => (b.pin_order || 0) - (a.pin_order || 0) ||
    (b.updated_guide || 0) - (a.updated_guide || 0));
  const visibleIds = new Set(visible.map(item => item.id));
  for (const id of selected) if (!visibleIds.has(id)) selected.delete(id);
  updateBatchBar();
  get("count").textContent = visible.length + " 份";
  loadCovers.disconnect();
  fitCovers.disconnect();
  get("items").replaceChildren(...visible.map(card));
  get("empty").hidden = visible.length > 0;
  if (!visible.length) {
    get("empty").querySelector("h2").textContent = query
      ? "没有匹配的幻灯片"
      : recent
        ? "还没有最近打开的幻灯片"
        : section === "concealed" ? "没有已隐藏的幻灯片" : "幻灯片库是空的";
    get("empty").querySelector("p").textContent = query
      ? "试试其他幻灯片名称。"
      : recent
        ? "新建或打开一份幻灯片，下次可以从这里继续。"
        : section === "concealed" ? "" : "点击「新建幻灯片」或「打开文件」开始。";
    get("browseAll").hidden = !!query || !recent || !items.length;
  }
}
function changeSection(next) {
  section = next;
  scheduleLibraryRefresh();
  batch = false;
  selected.clear();
  get("query").value = "";
  render();
}
function changeView(list) {
  get("items").classList.toggle("rows", list);
  get("gridView").setAttribute("aria-pressed", String(!list));
  get("listView").setAttribute("aria-pressed", String(list));
  get("gridView").parentElement.style.setProperty("--segment", list ? 1 : 0);
}
function updateBatchBar() {
  get("batchBar").hidden = !batch;
  get("batch").setAttribute("aria-pressed", String(batch));
  get("batch").querySelector("span").textContent = batch ? "完成批处理" : "批处理";
  get("selectedCount").textContent = "已选 " + selected.size + " 份";
  get("selectAll").checked = visible.length > 0 && selected.size === visible.length;
  get("selectAll").indeterminate = selected.size > 0 && selected.size < visible.length;
  get("batchHide").disabled = get("batchDelete").disabled = !selected.size || busy;
  get("batchDelete").textContent = selected.size ? deletionLabel(selection()) : "删除";
  get("batchHide").textContent = section === "concealed" ? "恢复显示" : "隐藏显示";
}
get("batch").onclick = () => { batch = !batch; selected.clear(); render(); };
get("selectAll").onchange = () => {
  selected.clear();
  if (get("selectAll").checked) visible.forEach(item => selected.add(item.id));
  render();
};
function changeSort(mode) {
  const choice = get("sort").querySelector('[data-sort="' + mode + '"]');
  sort = mode;
  for (const b of get("sort").children) b.setAttribute("aria-pressed", String(b === choice));
  get("sort").style.setProperty("--segment", [...get("sort").children].indexOf(choice));
  render();
}
let sortWrite = Promise.resolve(), sortChosen = false;
get("sort").onclick = event => {
  const choice = event.target.closest("button");
  if (!choice) return;
  const mode = choice.dataset.sort;
  sortChosen = true;
  changeSort(mode);
  sortWrite = sortWrite.then(() => api("/api/home/sort", {sort:mode})).catch(report);
};
let libraryTicket = 0, homeReady = false, refreshTimer, pendingList = false;
function scheduleLibraryRefresh() {
  if (!homeReady) return;
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => loadHome(true).catch(() => { pendingList = true; }), 150);
}
function canRefreshLibrary() {
  return !document.hidden && !busy && menu.hidden &&
    !document.querySelector("dialog[open], #items .card:active");
}
async function loadHome(background = false) {
  if (background && !canRefreshLibrary()) { pendingList = true; return; }
  const ticket = ++libraryTicket;
  const next = await api("/api/home");
  if (ticket !== libraryTicket) return;
  if (background && !canRefreshLibrary()) { pendingList = true; return; }
  pendingList = false;
  if (background && JSON.stringify(next) === JSON.stringify(items)) return;
  const focused = document.activeElement?.closest("#items .card")?.querySelector("[data-deck]")?.dataset.deck;
  items = next;
  render();
  if (focused) {
    const card = [...get("items").querySelectorAll("[data-deck]")].find(el => el.dataset.deck === focused);
    card?.closest(".card")?.focus({preventScroll:true});
  }
}
window.addEventListener("focus", scheduleLibraryRefresh);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) scheduleLibraryRefresh();
});
function resumeLibraryRefresh() {
  if (pendingList && canRefreshLibrary()) scheduleLibraryRefresh();
}
document.addEventListener("close", resumeLibraryRefresh, true);
document.addEventListener("pointerup", resumeLibraryRefresh, true);
let noticeTimer;
function showNotice(message) {
  clearTimeout(noticeTimer);
  const notice = get("notice");
  notice.textContent = message;
  if (message) noticeTimer = setTimeout(() => { notice.textContent = ""; }, 2000);
}
function report(error) {
  showNotice(error.message || String(error));
}
const menu = get("deckMenu"), manage = get("manage");
let menuTarget, dialogTarget;
function closeMenu(restore = false) {
  menu.hidden = true;
  if (restore) menuTarget?.anchor.focus();
  menuTarget = null;
  resumeLibraryRefresh();
}
function showMenu(item, anchor, x, y) {
  if (busy || batch) return;
  menu.querySelector('[data-action="pin"]').textContent = item.pin_order ? "取消置顶" : "置顶";
  menu.querySelector('[data-action="visibility"]').textContent = item.hidden ? "恢复显示" : "隐藏显示";
  menu.querySelector('[data-action="delete"]').textContent = deletionLabel([item]);
  menuTarget = {item, anchor};
  menu.hidden = false;
  menu.style.left = Math.max(0, Math.min(x, innerWidth - menu.offsetWidth)) + "px";
  menu.style.top = Math.max(0, Math.min(y, innerHeight - menu.offsetHeight)) + "px";
  menu.querySelector("button").focus({preventScroll: true});
}
document.addEventListener("pointerdown", (event) => {
  if (!menu.hidden && !menu.contains(event.target)) closeMenu();
});
menu.onfocusout = (event) => {
  if (event.relatedTarget && !menu.contains(event.relatedTarget)) closeMenu();
};
window.addEventListener("resize", () => closeMenu());
menu.onkeydown = (event) => {
  if (event.key === "Escape") { event.preventDefault(); closeMenu(true); return; }
  const buttons = [...menu.querySelectorAll("button")];
  const step = {ArrowDown: 1, ArrowUp: -1}[event.key];
  if (!step) return;
  event.preventDefault();
  buttons[(buttons.indexOf(document.activeElement) + step + buttons.length) % buttons.length].focus();
};
async function runHomeAction(action) {
  if (busy) return;
  setBusy(true);
  try {
    await action();
  } catch (error) {
    report(error);
    await loadHome().catch(report);
  } finally {
    setBusy(false);
  }
}
async function playFromHome(item) {
  // Open through the normal file refresh path. A library card may be stale.
  const id = item.id;
  if (await focusExistingDeck(id)) return;
  const {deck, revision, fileWarning, desktopPath} = await api("/api/open/" + id, {});
  const first = deck.order[0];
  if (!first) throw Error("这份文稿还没有可播放的幻灯片");
  if (fileWarning && !confirm(fileWarning + "。要播放库中的版本吗？")) return;

  async function resume() {
    const focused = document.activeElement?.closest("a.card")?.querySelector("[data-deck]")?.dataset.deck;
    await loadHome().catch(report);
    if (focused === id && document.activeElement === document.body)
      get("items").querySelector('[data-deck="' + id + '"]')?.closest("a")?.focus({preventScroll:true});
  }

  const desktop = new URLSearchParams(location.search).has("desktop") && window.chrome?.webview;
  if (desktop) {
    const onClose = ({data}) => {
      if (data !== "presentation-ended") return;
      desktop.removeEventListener("message", onClose);
      resume();
    };
    desktop.addEventListener("message", onClose);
    reportDeckWindow("play", id, desktopPath);
    desktop.postMessage("present:" + id + ":" + first);
    return;
  }

  const [,darkToolbar] = await Promise.all([loadRenderer(), SettingsScreen.darkToolbar().catch(() => false)]);
  const wrap = get("homePlayer");
  // Escape belongs to the presenter, including its save/discard prompt.
  wrap.oncancel = event => event.preventDefault();
  wrap.showModal();
  try {
    const stop = Classpage.play(deck, key => "/asset/" + key, get("homeStage"), get("homeControls"), {
      deckId: id, page: 0, darkToolbar,
      inkQuestion: "将笔迹更改保存到幻灯片库吗？",
      saveInk: (edits, request) => api("/api/presentation-ink/" + id, {base:revision, edits, request}),
      close() {
        stop();
        wrap.close();
        resume();
      },
    });
  } catch (error) {
    wrap.close();
    throw error;
  }
}
menu.onclick = (event) => {
  const action = event.target.closest("button")?.dataset.action;
  if (!action || !menuTarget) return;
  const {item, anchor} = menuTarget;
  closeMenu(true);
  if (action === "open") return location.assign(anchor.href);
  if (action === "play") return runHomeAction(() => playFromHome(item));
  if (action === "pin") return runHomeAction(async () => {
    const op = item.pin_order ? "unpin" : "pin";
    await api("/api/home/manage", {action: op, items: [{id: item.id}]});
    await loadHome();
    const card = get("items").querySelector('[data-deck="' + item.id + '"]')?.closest("a");
    (card || get("query")).focus({preventScroll: true});
    if (op === "pin") card?.scrollIntoView({block: "nearest"});
    showNotice(op === "pin" ? "已置顶" : "已取消置顶");
  });
  if (action === "folder") return runHomeAction(async () => {
    const result = await api("/api/home/location", {id: item.id});
    if (result.path) {
      showNotice((result.opened ? "已定位" : "") + result.label + "：" + result.path);
      return;
    }
    get("locate").dataset.deck = item.id;
    get("locationReason").textContent = result.missing ? "文件已移动或删除。上次的位置：" + result.missing
      : result.imported ? "旧版只记录了导入指纹。请选择原文件以重新关联，或另存当前版本。"
      : "「" + item.title + "」仅保存在幻灯片库中。另存为独立文件后，就能定位到保存位置。";
    get("linkOriginal").hidden = !result.imported || !window.chrome?.webview?.postMessageWithAdditionalObjects;
    get("locate").showModal();
  });
  if (action === "copy") return runHomeAction(async () => {
    const copy = await api("/api/home/duplicate", {id: item.id, request: crypto.randomUUID()});
    section = "all";
    get("query").value = "";
    await loadHome();
    get("items").querySelector('[data-deck="' + copy.id + '"]')?.closest("a").focus();
    showNotice("已创建「" + copy.title + "」");
  });
  if (action === "visibility") return applySelection(item.hidden ? "show" : "hide", [item]);
  showManage(action, [item]);
};
get("cancelLocate").onclick = () => get("locate").close();
get("linkOriginal").onclick = () => get("locateFile").click();
get("locateFile").onchange = async event => {
  const [file] = event.target.files;
  event.target.value = "";
  if (!file) return;
  try {
    const [path] = await originalFilePaths([file]);
    const result = await api("/api/home/relink",{id:get("locate").dataset.deck,path,reveal:true});
    get("locate").close();
    showNotice("已定位文件：" + result.path);
  } catch (error) { get("locationReason").textContent = error.message; }
};
get("saveForLocation").onclick = () => {
  const a = node("a");
  a.href = "/api/export/" + get("locate").dataset.deck + "?format=htmlppt&reveal=1";
  a.download = "";
  get("locate").close();
  a.click();
  if (!window.chrome?.webview) showNotice("请从浏览器下载列表打开文件所在位置。");
};
function deletionLabel(entries) {
  return entries.some(item => item.recycle_digest) ? "删除生成文件" : "从库中移除";
}
function describeDeletion(entries) {
  const count = entries.filter(item => item.recycle_digest).length;
  get("deleteSummary").textContent = "将从库中移除 " + entries.length + " 份幻灯片及其编辑记录。" +
    (count ? "其中 " + count + " 份由可页生成的文件将移入系统回收站。PPT 和 PPTX 原件会保留。"
           : "不会删除磁盘上的文件。");
  // Put the files at risk above preserved originals, even in a short window.
  const ordered = entries.slice().sort((a,b) => Number(!!b.recycle_digest) - Number(!!a.recycle_digest));
  get("deleteFiles").replaceChildren(...ordered.map(item => {
    const row = node("li");
    const label = item.recycle_digest ? "移入回收站" : item.source_path ? "保留原文件" : "仅移除记录";
    row.append(node("span", label, item.recycle_digest ? "recycle" : "keep"), node("strong", item.title));
    if (item.source_path) row.append(node("small", item.source_path));
    return row;
  }));
}
function showManage(action, entries) {
  if (!entries.length) return;
  const item = entries[0];
  dialogTarget = {entries, action};
  const rename = action === "rename";
  get("manageTitle").textContent = rename ? "重命名幻灯片" : deletionLabel(entries);
  get("renameField").hidden = !rename;
  get("renameText").value = item.title;
  get("deleteInfo").hidden = rename;
  if (!rename) describeDeletion(entries);
  get("confirmManage").textContent = rename ? "保存" : deletionLabel(entries);
  get("confirmManage").classList.toggle("danger", !rename);
  manage.showModal();
  if (rename) { get("renameText").focus(); get("renameText").select(); }
  else {
    get("deleteFiles").scrollTop = 0;
    get("cancelManage").focus();
  }
}
const selection = () => visible.filter(item => selected.has(item.id));
get("batchDelete").onclick = () => showManage("delete", selection());
get("batchHide").onclick = () => applySelection(section === "concealed" ? "show" : "hide", selection());
function applySelection(action, entries) {
  return runHomeAction(async () => {
    const result = await api("/api/home/manage", {action, items:entries.map(item=>({
      id:item.id, base:item.revision, source_path:item.source_path, recycle_digest:item.recycle_digest
    }))});
    selected.clear();
    await loadHome();
    showNotice(action === "delete"
      ? "已从库中移除 " + result.removed + " 份幻灯片。" + (result.recycled
        ? result.recycled + " 份生成文件已移入回收站。" : "未删除磁盘文件。")
      : (action === "hide" ? "已隐藏" : "已恢复显示") + " " + entries.length + " 份幻灯片");
  });
}
get("cancelManage").onclick = () => manage.close();
get("manageForm").onsubmit = (event) => {
  event.preventDefault();
  const {entries, action} = dialogTarget, item = entries[0];
  const title = get("renameText").value.trim();
  if (action === "rename" && !title) { get("renameText").focus(); return; }
  manage.close();
  if (action === "delete") return applySelection("delete", entries);
  runHomeAction(async () => {
      await api("/api/edit/" + item.id, {op: "edit", request: crypto.randomUUID(), base: item.revision,
        actor: "主页", edits: [{path: ["title"], value: title}]});
    await loadHome();
    showNotice("已重命名为「" + title + "」");
  });
};
function setBusy(value) {
  busy = value;
  if (!value) resumeLibraryRefresh();
  updateBatchBar();
  get("newDeck").disabled = get("openFile").disabled = value;
  get("convertPpt").disabled = value;
  get("createForm").querySelector("[type=submit]").disabled = value;
}
async function openDocument(action, connection) {
  if (busy) return;
  setBusy(true);
  showNotice("正在打开幻灯片…");
  try {
    const { id, focused } = await action();
    if (focused) {
      setBusy(false);
      showNotice("");
      return;
    }
    const url=workspaceURL(id);
    if(connection && connection.mode!=="direct"){
      url.searchParams.set("connect",connection.mode);
      if(connection.profile){
        url.searchParams.set("profile",connection.profile.id);
        url.searchParams.set("profileRev",connection.profile.revision);
      }
    }
    location.assign(url);
  } catch (error) {
    setBusy(false);
    if (get("create").open) get("create").close();
    report(error);
  }
}
const creationConnection=ModelProfiles.creation(get("creationConnection"));
get("configureProfiles").onclick=()=>ModelProfiles.manage().catch(report);
get("newDeck").onclick = () => {
  creationConnection.reset();
  get("newName").value = "";
  get("create").showModal();
  get("newName").focus();
};
get("cancelNew").onclick = () => get("create").close();
get("openStatement").onclick = () => homePreferences.open("about");
get("openFormat").onclick = () => homePreferences.open("format");
for (const details of document.querySelectorAll(".format-details, .about-license")) {
  details.ontoggle = () => {
    if (details.open) details.scrollIntoView({block:"nearest"});
  };
}
get("githubProject").onclick = async e => {
  if (!window.chrome?.webview || !new URLSearchParams(location.search).has("desktop")) return;
  e.preventDefault();
  try {await api("/api/open-project-site",{});}
  catch(error){get("copyStatus").textContent=error.message;}
};
get("copySource").onclick = async () => {
  const address = get("sourceAddress");
  try {
    await navigator.clipboard.writeText(address.value);
    get("copyStatus").textContent = "已复制源码仓库地址";
  } catch {
    address.focus();
    address.select();
    get("copyStatus").textContent = "地址已选中，可用系统复制命令复制";
  }
  get("copyStatus").scrollIntoView({block:"nearest"});
};
get("createForm").onsubmit = (e) => {
  e.preventDefault();
  const title = get("newName").value.trim();
  if (!title) {
    get("newName").focus();
    return;
  }
  const connection=creationConnection.choice();
  if(connection)openDocument(() => api("/api/create", { title }),connection);
};
get("openFile").onclick = () => get("file").click();
const nativeConversion = !!window.chrome?.webview && new URLSearchParams(location.search).has("desktop");
function openHomeFiles(files) {
  if (!files.length || busy) return;
  if (files.length === 1 && /\.html(ppt)?$/i.test(files[0].name))
    return openDocument(() => openHtmlFile(files[0]));
  KeyeImports.add(files, "open", files.length === 1);
}
get("file").onchange = e => {
  const files = Array.from(e.target.files);
  e.target.value = "";
  openHomeFiles(files);
};
const isFileDrag = event => event.dataTransfer?.types.includes("Files");
const dropAvailable = () => !busy && !document.querySelector("dialog[open]");
let dragDepth = 0, dropTimeout;
function clearDropHint() {
  clearTimeout(dropTimeout);
  dragDepth = 0;
  get("dropHint").hidden = true;
}
function showDropHint() {
  if (!dropAvailable()) return clearDropHint();
  get("dropHint").hidden = false;
  // WebView2 can stop delivering events when an external Windows drag is cancelled.
  clearTimeout(dropTimeout);
  dropTimeout = setTimeout(clearDropHint, 1500);
}
document.addEventListener("dragenter", event => {
  if (!isFileDrag(event)) return;
  event.preventDefault();
  dragDepth++;
  showDropHint();
});
document.addEventListener("dragover", event => {
  if (!isFileDrag(event)) return;
  event.preventDefault();
  showDropHint();
  event.dataTransfer.dropEffect = dropAvailable() ? "copy" : "none";
});
document.addEventListener("dragleave", () => {
  if (dragDepth && --dragDepth === 0) clearDropHint();
});
document.addEventListener("drop", event => {
  clearDropHint();
  if (!isFileDrag(event)) return;
  event.preventDefault();
  if (!dropAvailable()) return;
  const files = KeyeImports.dropped(event.dataTransfer);
  if (files) openHomeFiles(files);
});
window.addEventListener("dragend", clearDropHint);
window.addEventListener("blur", clearDropHint);
window.addEventListener("pointerdown", clearDropHint);
window.addEventListener("keydown", event => { if (event.key === "Escape") clearDropHint(); });
window.addEventListener("pagehide", clearDropHint);
get("all").onclick = get("browseAll").onclick = () => changeSection("all");
get("concealed").onclick = () => changeSection("concealed");
get("recent").onclick = () => changeSection("recent");
get("query").oninput = () => { render(); scheduleLibraryRefresh(); };
get("gridView").onclick = () => changeView(false);
get("listView").onclick = () => changeView(true);
document.addEventListener("keydown", (e) => {
  if (busy || e.isComposing || document.querySelector("dialog[open]") || !(e.ctrlKey || e.metaKey))
    return;
  if (e.key.toLowerCase() === "o") {
    e.preventDefault();
    get("file").click();
  }
});
if (
  new URLSearchParams(location.search).has("desktop") &&
  window.chrome?.webview
) {
  window.chrome.webview.addEventListener("message", async ({ data }) => {
    if (data?.type === "htmlppt-default") {
      const status = {
        current: "已默认用此版本的可页打开 .htmlppt",
        other: "当前由其他应用或其他版本打开 .htmlppt",
        failed: "请手动打开 Windows 设置中的「应用 → 默认应用」",
      };
      get("htmlpptDefaultStatus").textContent = status[data.state] || "未能确认 .htmlppt 的默认应用";
      return;
    }
    if (data === "deck-redirected") {
      setBusy(false);
      showNotice("");
    }
    if (data?.type === "file-located") showNotice(data.error || "已定位导出文件：" + data.path);
    if (data === "flush") {
      window.chrome.webview.postMessage("exit-responding");
      const mayClose = !busy && await KeyeImports.canExit();
      window.chrome.webview.postMessage(mayClose ? "saved" : "close-cancelled");
    }
  });
}
addEventListener("pageshow", (e) => {
  if (e.persisted) {
    setBusy(false);
    showNotice("");
    loadHome().catch(report);
  }
});
function cacheSize(bytes){
  if(bytes<1024)return bytes+" B";
  if(bytes<1024*1024)return (bytes/1024).toFixed(1)+" KB";
  return (bytes/(1024*1024)).toFixed(1)+" MB";
}
function renderCacheFiles(files){
  get("cacheTotal").textContent=cacheSize(files.reduce((sum,f)=>sum+f.bytes,0));
  const rows=files.map(file=>{
    const line=node("li"),label=node("div"),clear=node("button","清除","prefs-action");
    label.append(node("strong",file.title));
    if(file.path)label.append(node("small",file.path));
    label.append(node("small",file.pages+" 个缓存页面 · "+cacheSize(file.bytes)));
    clear.disabled=!file.bytes;
    clear.onclick=async()=>{
      if(!confirm("清除《"+file.title+"》的网页缓存？内嵌网页在本机保存的交互状态、输入内容和草稿将被清除。幻灯片文件与回滚版本会保留。"))return;
      for(const btn of get("cacheFiles").querySelectorAll("button"))btn.disabled=true;
      try{renderCacheFiles(await api("/api/cache-files",{clear:file.id}));get("cacheStatus").textContent="已清除《"+file.title+"》的网页缓存";}
      catch(e){renderCacheFiles(files);get("cacheStatus").textContent=e.message;}
    };
    line.append(label,clear);return line;
  });
  get("cacheFiles").replaceChildren(...(rows.length?rows:[node("li","暂无幻灯片文件")]));
}
let settingsRead=0;
const homeRetention=SettingsScreen.retention(get("libraryRetention"));
let connectionsTimer=0, connectionsRequest=0, lastConnections=null;
function connectionsVisible(){
  return get("librarySettings").open && !get("librarySettings-page-agent").hidden && !document.hidden;
}
function renderConnections(files){
  const list=get("connectionFiles");
  const rows=files.map(file=>{
    const card=node("li","","prefs-card connection-file"),head=node("div","","connection-heading");
    const open=node("a","打开","prefs-action");open.href=workspaceURL(file.id);
    open.setAttribute("aria-label","打开《"+file.title+"》");
    head.append(node("strong",file.title),open);card.append(head,node("small",file.path||"仅在幻灯片库中","connection-path"));
    for(const link of file.connections){
      const row=node("div","","connection-line");
      const kind=link.kind==="api"?"API 模型":link.host || "Agent 会话";
      const label=link.label && link.label!==kind ? kind+" · "+link.label : kind;
      const status=link.kind==="private"?"仅在可页":{enabled:"已启用",bound:"已绑定",pairing:"等待配对"}[link.state];
      row.append(node("span",label),node("span",status,"prefs-scope"));
      if(link.link){
        const disconnect=node("button","断开会话","prefs-action");
        disconnect.onclick=async()=>{
          if(!confirm("断开《"+file.title+"》与 "+label+" 的会话并取消待处理留言？保留 MCP 服务。"))return;
          try{
            await api("/api/session/disconnect-saved",{deck:file.id,link:link.link});
            await refreshConnections();
          }catch(e){get("connectionStatus").textContent=e.message;}
        };
        row.append(disconnect);
      }
      card.append(row);
    }
    return card;
  });
  list.replaceChildren(...rows);
}
async function refreshConnections(){
  clearTimeout(connectionsTimer);
  if(!connectionsVisible())return;
  const request=++connectionsRequest;
  get("refreshConnections").disabled=true;
  try{
    const files=await api("/api/library-connections");
    if(request!==connectionsRequest||!connectionsVisible())return;
    const signature=JSON.stringify(files);
    if(signature!==lastConnections){
      renderConnections(files);lastConnections=signature;
    }
    get("connectionStatus").textContent=files.length ? "共 "+files.length+" 份幻灯片文件" : "当前没有已连接或正在配对的幻灯片。";
  }catch(error){if(request===connectionsRequest)get("connectionStatus").textContent="无法更新连接信息："+error.message;}
  finally{
    if(request===connectionsRequest){
      get("refreshConnections").disabled=false;
      if(connectionsVisible())connectionsTimer=setTimeout(refreshConnections,5000);
    }
  }
}
function stopConnectionRefresh(){clearTimeout(connectionsTimer);connectionsRequest++;}
get("advancedMcp").ontoggle=async()=>{
  const section=get("advancedMcp"),box=get("hostConfig");
  if(!section.open){box.replaceChildren();return;}
  try{
    const config=await api("/api/session/config",{});
    if(!section.open)return;
    const {command,args}=config.mcpServers.classpage;
    box.replaceChildren();
    for(const [name,value] of [["JSON",JSON.stringify(config,null,2)],["Codex TOML",
      "[mcp_servers.classpage]\ncommand = "+JSON.stringify(command)+"\nargs = "+JSON.stringify(args)]]){
      const text=node("textarea");text.value=value;text.readOnly=true;text.rows=4;
      text.style.width="100%";text.setAttribute("aria-label",name+" 配置");
      const copy=node("button","复制 "+name,"prefs-action");
      copy.onclick=async()=>{
        try{await navigator.clipboard.writeText(value);copy.textContent="已复制 "+name;}
        catch{text.focus();text.select();copy.textContent="按 Ctrl+C 复制";}
      };
      box.append(text,copy);
    }
  }catch(error){box.textContent=error.message;}
};
const hostNote=get("hostResult").textContent;
let hostRead=0;
async function loadHosts(message=hostNote){
  const request=++hostRead;
  if(!window.chrome?.webview || !(await api("/api/session/config",{details:true})).canConfigure)return;
  if(request!==hostRead || !connectionsVisible())return;
  get("hostResult").textContent=message;
  get("hostServices").hidden=false;
  const list=get("hostList");list.replaceChildren();
  for(const [host,name] of Object.entries(KeyeHosts.names)){
    const line=node("div","","prefs-row"),label=node("span",name+" · 检查中");
    line.append(label);list.append(line);
    KeyeHosts.inspect(host,label,()=>{
      const remove=node("button","断开 MCP","prefs-action");
      remove.onclick=async()=>{
        remove.disabled=true;
        try{
          const result=await KeyeHosts.disconnect(host);
          await Promise.all([loadHosts(result),refreshConnections()]);
        }catch(e){get("hostResult").textContent=e.message;}
        finally{remove.disabled=false;}
      };
      line.append(remove);
    });
  }
}
get("refreshConnections").onclick=()=>Promise.all([loadHosts(),refreshConnections()]);
window.addEventListener("focus",()=>{if(connectionsVisible())loadHosts();});
get("librarySettings").addEventListener("close",()=>{if(!get("librarySettings").open)stopConnectionRefresh();});
document.addEventListener("visibilitychange",()=>{if(connectionsVisible())refreshConnections();else stopConnectionRefresh();});
const loadSelectionPreference = SettingsScreen.selectionPreference(get("selectionPreference"));
const conversionRoute = "/api/home/conversion-folder";
let folderRequest = "", folderRead = 0, folderIsDefault = true;
function lockFolderControls(locked) {
  get("chooseConversionFolder").disabled = locked;
  get("openConversionFolder").disabled = locked;
  get("resetConversionFolder").disabled = locked || folderIsDefault;
}
async function updateFolder(action, message = "") {
  const ticket = ++folderRead;
  lockFolderControls(true);
  get("conversionStatus").textContent = "";
  try {
    const info = await api(conversionRoute, action ? {action} : undefined);
    if (ticket !== folderRead) return;
    folderIsDefault = info.isDefault;
    get("conversionPath").textContent = info.path;
    get("conversionStatus").textContent = message;
  } catch(error) {
    if (ticket === folderRead) get("conversionStatus").textContent = error.message;
  } finally {
    if (ticket === folderRead && !folderRequest) lockFolderControls(false);
  }
}
if (nativeConversion) {
  get("conversionSettings").hidden = false;
  get("chooseConversionFolder").onclick = () => {
    if (folderRequest) return;
    lockFolderControls(true);
    get("conversionStatus").textContent = "";
    folderRequest = crypto.randomUUID().replaceAll("-", "");
    try {
      window.chrome.webview.postMessage("choose-conversion-folder:"+folderRequest);
    } catch(error) {
      folderRequest = "";
      lockFolderControls(false);
      get("conversionStatus").textContent = error.message;
    }
  };
  window.chrome.webview.addEventListener("message", ({data}) => {
    if (!folderRequest || data?.type !== "conversion-folder-picked" || data.request !== folderRequest) return;
    folderRequest = "";
    updateFolder(null, data.error || (data.changed ? "保存位置已更改" : ""));
  });
  get("openConversionFolder").onclick = () => updateFolder("show");
  get("resetConversionFolder").onclick = () => updateFolder("reset", "已恢复默认保存位置");
}
const pptModes = get("pptModes");
const pptEngine = get("pptEngine");
let engineWrite = null, savedEngine = "native", savedLocalVideo=false;
const pptLocalVideo=get("pptLocalVideo");
function showPptEngine(value) {
  const wps=value === "wps";
  savedEngine=pptEngine.value=wps?"wps":"native";
  get("pptLocalVideoRow").hidden=wps || !nativeConversion;
  get("pptEngineNote").textContent=wps
    ?"使用本机 WPS 演示还原外观，需要安装并启用演示组件。"
    :"直接读取 PPT 和 PPTX，无需安装办公软件。";
  get("pptAutoNote").textContent=wps
    ?"使用 WPS 时按串行处理，每次只转换一份文稿。"
    :"根据电脑负载调整同时转换的文件数。每份文稿逐页处理。";
  get("pptSerialNote").textContent=wps?"逐层处理，更省内存。":"一次一份，逐页转换，适合内存较小的电脑。";
  get("pptParallelNote").textContent=wps?"导出下一层时处理上一层，需要更多内存。":"一次一份，同时转换相邻两页，需要更多内存。";
}
pptLocalVideo.onchange=pptEngine.onchange=async event=>{
  if(engineWrite)return;
  const ticket=settingsRead;
  get("pptModeStatus").textContent="";
  pptLocalVideo.disabled=pptEngine.disabled=true;
  try{
    const changes=event.target===pptEngine?{pptEngine:pptEngine.value}:{pptLocalVideo:pptLocalVideo.checked};
    engineWrite=api("/api/home/preferences",changes);
    const prefs=await engineWrite;
    if(ticket===settingsRead){
      savedLocalVideo=pptLocalVideo.checked=prefs.pptLocalVideo===true;
      showPptEngine(prefs.pptEngine);
    }
  }catch(error){
    if(ticket===settingsRead){
      showPptEngine(savedEngine);
      pptLocalVideo.checked=savedLocalVideo;
      get("pptModeStatus").textContent="未能保存转换设置。"+error.message;
    }
  }finally{
    engineWrite=null;
    if(ticket===settingsRead)pptLocalVideo.disabled=pptEngine.disabled=false;
  }
};
let pptModeWrite = null, savedPptMode = "auto";
function showPptMode(value) {
  savedPptMode = ["auto", "serial", "parallel"].includes(value) ? value : "serial";
  for (const input of pptModes.elements) input.checked = input.value === savedPptMode;
}
pptModes.onchange = async event => {
  const input = event.target;
  if (!input.checked || pptModeWrite) return;
  const hadFocus = document.activeElement === input;
  const ticket = settingsRead;
  get("pptModeStatus").textContent = "";
  pptModes.disabled = true;
  try {
    pptModeWrite = api("/api/home/preferences", {pptMode:input.value});
    showPptMode((await pptModeWrite).pptMode);
  } catch (error) {
    showPptMode(savedPptMode);
    get("pptModeStatus").textContent = "未能保存转换方式。" + error.message;
  } finally {
    pptModeWrite = null;
    if (ticket === settingsRead) {
      pptModes.disabled = false;
      if (hadFocus && get("librarySettings").open && document.activeElement === document.body)
        pptModes.querySelector(":checked").focus({preventScroll:true});
    }
  }
};
function checkHtmlpptDefault() {
  window.chrome.webview.postMessage("htmlppt-default-status");
}
if (nativeConversion) {
  get("htmlpptAssociation").hidden = false;
  get("htmlpptDefaultSettings").onclick = () => window.chrome.webview.postMessage("htmlppt-default-settings");
  window.addEventListener("focus", () => {
    if (get("librarySettings").open && !get("librarySettings-page-library").hidden) checkHtmlpptDefault();
  });
}
const homePreferences=SettingsScreen.create(get("librarySettings"),"主页设置",async key=>{
  const ticket=++settingsRead;
  stopConnectionRefresh();
  if(key==="about")get("copyStatus").textContent="";
  if(key==="versions"){await homeRetention.load();return;}
  if(key==="agent"){
    if(lastConnections===null)get("connectionStatus").textContent="正在读取连接…";
    await Promise.all([loadSelectionPreference(), refreshConnections(),loadHosts()]);return;
  }
  if(key==="library"){
    if (nativeConversion) {
      checkHtmlpptDefault();
      updateFolder();
    }
    get("sortSummary").textContent=get("sort").querySelector("[aria-pressed=true]")?.textContent || "";
    get("layoutStatus").textContent="";get("homeLayout").disabled=true;
    get("pptModeStatus").textContent = "";
    pptModes.disabled = true;
    pptLocalVideo.disabled = pptEngine.disabled = true;
    try{
      if (engineWrite) await engineWrite.catch(() => {});
      if (pptModeWrite) await pptModeWrite.catch(() => {});
      const prefs=await api("/api/home/preferences",{});
      if(ticket!==settingsRead)return;
      get("homeLayout").value=prefs.list?"list":"grid";get("homeLayout").disabled=false;
      savedLocalVideo=pptLocalVideo.checked=prefs.pptLocalVideo===true;
      showPptEngine(prefs.pptEngine);
      pptLocalVideo.disabled=pptEngine.disabled=false;
      showPptMode(prefs.pptMode);
      pptModes.disabled = false;
    }catch(e){if(ticket===settingsRead)get("layoutStatus").textContent=e.message;}
  }else if(key==="cache"){
    get("cacheStatus").textContent="正在读取…";get("cacheFiles").replaceChildren();get("cacheTotal").textContent="—";
    try{
      const files=await api("/api/cache-files",{});if(ticket!==settingsRead)return;
      renderCacheFiles(files);get("cacheStatus").textContent="";
    }catch(e){if(ticket===settingsRead)get("cacheStatus").textContent=e.message;}
  }
});
get("librarySettings").addEventListener("close",()=>{if(!get("librarySettings").open)homeRetention.reset();});
get("homeSettings").onclick=()=>homePreferences.open("library");
get("homeLayout").onchange=async e=>{
  const select=e.target;select.disabled=true;
  try{const pref=await api("/api/home/preferences",{list:select.value==="list"});changeView(pref.list);}
  catch(err){select.value=select.value==="list"?"grid":"list";get("layoutStatus").textContent=err.message;}
  finally{select.disabled=false;}
};
get("libraryFileChanges").onclick=()=>{get("librarySettings").close();openVersionHistory();};
workspaceLogin().then(async () => {
  const [preference, home,layout] = await Promise.all([api("/api/home/sort"),api("/api/home"),api("/api/home/preferences",{})]);
  changeView(layout.list);
  items = home;
  homeReady = true;
  changeSort(sortChosen ? sort : preference.sort);
  KeyeImports.start({
    open: id => openDocument(() => ({id})),
    refresh: loadHome,
    notice: showNotice,
  });
}).catch(report);
