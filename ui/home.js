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
  const meta = node("div", "", "metadata");
  const timeKind = sort === "created" ? "创建" : sort === "modified" ? "修改" : "打开";
  const time = item[{创建:"created_ms", 修改:"modified_ms", 打开:"opened_ms"}[timeKind]];
  meta.append(
    node("span", item.pages + " 页"),
    node("span", "·"),
    node("span", time == null ? "暂无" + timeKind + "时间" : timeKind + "于 " + openedLabel(time)),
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
      (!recent || item.opened_ms != null) &&
      item.title.toLocaleLowerCase().includes(query),
  );
  if (sort === "name") visible.sort((a,b) => nameOrder.compare(a.title,b.title) || b.created_order-a.created_order);
  if (sort === "created" || sort === "modified") {
    const time = sort+"_ms", order = sort+"_order";
    visible.sort((a,b) => (b[time]||0)-(a[time]||0) || b[order]-a[order]);
  }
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
async function loadHome() {
  items = await api("/api/home");
  render();
}
function report(error) {
  get("notice").textContent = error.message || String(error);
}
const menu = get("deckMenu"), manage = get("manage");
let menuTarget, dialogTarget;
function closeMenu(restore = false) {
  menu.hidden = true;
  if (restore) menuTarget?.anchor.focus();
  menuTarget = null;
}
function showMenu(item, anchor, x, y) {
  if (busy || batch) return;
  menu.querySelector('[data-action="visibility"]').textContent = item.hidden ? "恢复显示" : "隐藏显示";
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
menu.onclick = (event) => {
  const action = event.target.closest("button")?.dataset.action;
  if (!action || !menuTarget) return;
  const {item, anchor} = menuTarget;
  closeMenu(true);
  if (action === "open") return location.assign(anchor.href);
  if (action === "folder") return runHomeAction(async () => {
    const result = await api("/api/home/location", {id: item.id});
    if (result.path) {
      get("notice").textContent = (result.opened ? "已定位" : "") + result.label + "：" + result.path;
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
    get("notice").textContent = "已创建「" + copy.title + "」";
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
    get("notice").textContent = "已定位文件：" + result.path;
  } catch (error) { get("locationReason").textContent = error.message; }
};
get("saveForLocation").onclick = () => {
  const a = node("a");
  a.href = "/api/export/" + get("locate").dataset.deck + "?format=htmlppt&reveal=1";
  a.download = "";
  get("locate").close();
  a.click();
  if (!window.chrome?.webview) get("notice").textContent = "请从浏览器下载列表打开文件所在位置。";
};
function showManage(action, entries) {
  if (!entries.length) return;
  const item = entries[0];
  dialogTarget = {entries, action};
  const rename = action === "rename";
  get("manageTitle").textContent = rename ? "重命名幻灯片" : "删除文件";
  get("renameField").hidden = !rename;
  get("renameText").value = item.title;
  get("deleteInfo").hidden = rename;
  get("deleteInfo").textContent = "删除所选 " + entries.length + " 份幻灯片及其库内编辑记录？"
    + (entries.some(i => i.source_path) ? "以下关联原文件将移入系统回收站。" : "")
    + "\n" + entries.map(i => "「" + i.title + "」 " + (i.source_path || "仅库内副本")).join("\n");
  get("confirmManage").textContent = rename ? "保存" : "删除文件";
  get("confirmManage").classList.toggle("danger", !rename);
  manage.showModal();
  if (rename) { get("renameText").focus(); get("renameText").select(); }
  else get("cancelManage").focus();
}
const selection = () => visible.filter(item => selected.has(item.id));
get("batchDelete").onclick = () => showManage("delete", selection());
get("batchHide").onclick = () => applySelection(section === "concealed" ? "show" : "hide", selection());
function applySelection(action, entries) {
  return runHomeAction(async () => {
    await api("/api/home/manage", {action, items:entries.map(item=>({id:item.id, base:item.revision, source_path:item.source_path}))});
    selected.clear();
    await loadHome();
    get("notice").textContent = ({hide:"已隐藏",show:"已恢复显示",delete:"已删除"})[action] + " " + entries.length + " 份幻灯片";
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
    get("notice").textContent = "已重命名为「" + title + "」";
  });
};
function setBusy(value) {
  busy = value;
  updateBatchBar();
  get("newDeck").disabled = get("openFile").disabled = value;
  get("createForm").querySelector("[type=submit]").disabled = value;
}
async function openDocument(action) {
  if (busy) return;
  setBusy(true);
  get("notice").textContent = "正在打开幻灯片…";
  try {
    const { id } = await action();
    location.assign(workspaceURL(id));
  } catch (error) {
    setBusy(false);
    if (get("create").open) get("create").close();
    report(error);
  }
}
get("newDeck").onclick = () => {
  get("newName").value = "";
  get("create").showModal();
  get("newName").focus();
};
get("cancelNew").onclick = () => get("create").close();
get("openStatement").onclick = () => {
  get("copyStatus").textContent = "";
  get("statement").showModal();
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
};
get("createForm").onsubmit = (e) => {
  e.preventDefault();
  const title = get("newName").value.trim();
  if (!title) {
    get("newName").focus();
    return;
  }
  openDocument(() => api("/api/create", { title }));
};
get("openFile").onclick = () => get("file").click();
get("file").onchange = () => {
  const file = get("file").files[0];
  get("file").value = "";
  if (file) openDocument(() => openWorkspaceFile(file));
};
const isFileDrag = event => event.dataTransfer?.types.includes("Files");
const dropAvailable = () => !busy && !document.querySelector("dialog[open]");
let dragDepth = 0;
function clearDropHint() {
  dragDepth = 0;
  get("dropHint").hidden = true;
}
document.addEventListener("dragenter", event => {
  if (!isFileDrag(event)) return;
  event.preventDefault();
  dragDepth++;
  get("dropHint").hidden = !dropAvailable();
});
document.addEventListener("dragover", event => {
  if (!isFileDrag(event)) return;
  event.preventDefault();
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
  const {files, items} = event.dataTransfer;
  if (files.length !== 1 || [...items].some(item => item.webkitGetAsEntry?.()?.isDirectory))
    return report(Error("请一次拖入一份 HTML 或 HTMLPPT 文件。"));
  const file = files[0];
  if (!/\.(html|htmlppt)$/i.test(file.name))
    return report(Error("拖入打开支持 .html 和 .htmlppt 文件。"));
  openDocument(() => openWorkspaceFile(file));
});
window.addEventListener("dragend", clearDropHint);
window.addEventListener("pagehide", clearDropHint);
get("all").onclick = get("browseAll").onclick = () => changeSection("all");
get("concealed").onclick = () => changeSection("concealed");
get("recent").onclick = () => changeSection("recent");
get("query").oninput = render;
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
  window.chrome.webview.addEventListener("message", ({ data }) => {
    if (data?.type === "file-located") get("notice").textContent = data.error || "已定位导出文件：" + data.path;
    if (data === "flush")
      window.chrome.webview.postMessage(busy ? "save-failed" : "saved");
  });
}
addEventListener("pageshow", (e) => {
  if (e.persisted) {
    setBusy(false);
    get("notice").textContent = "";
    loadHome().catch(report);
  }
});
function renderCacheFiles(files){
  const rows=files.map(file=>{
    const line=node("li"),label=node("div"),clear=node("button","清除");
    label.append(node("strong",file.title));
    if(file.path)label.append(node("small",file.path));
    label.append(node("small",file.pages+" 个页面 · "+(file.bytes<1024?file.bytes+" B":(file.bytes/1024).toFixed(1)+" KB")));
    clear.disabled=!file.bytes;
    clear.onclick=async()=>{
      if(!confirm("清除《"+file.title+"》的网页缓存？其中的实验记录和网页草稿将被清除。课件文件与回滚版本会保留。"))return;
      clear.disabled=true;
      try{renderCacheFiles(await api("/api/cache-files",{clear:file.id}));get("cacheStatus").textContent="已清除《"+file.title+"》的网页缓存";}
      catch(e){clear.disabled=false;get("cacheStatus").textContent=e.message;}
    };
    line.append(label,clear);return line;
  });
  get("cacheFiles").replaceChildren(...rows);
}
get("homeSettings").onclick=async()=>{
  const dialog=get("librarySettings");
  get("homeLayout").disabled=true;
  get("cacheStatus").textContent="正在读取…";get("cacheFiles").replaceChildren();dialog.showModal();
  try{
    const [prefs,files]=await Promise.all([api("/api/home/preferences",{}),api("/api/cache-files",{})]);
    get("homeLayout").value=prefs.list?"list":"grid";get("homeLayout").disabled=false;
    renderCacheFiles(files);get("cacheStatus").textContent="";
  }catch(e){get("cacheStatus").textContent=e.message;}
};
get("homeLayout").onchange=async e=>{
  const select=e.target;select.disabled=true;
  try{const pref=await api("/api/home/preferences",{list:select.value==="list"});changeView(pref.list);}
  catch(err){get("cacheStatus").textContent=err.message;}
  finally{select.disabled=false;}
};
get("closeLibrarySettings").onclick=()=>get("librarySettings").close();
get("libraryFileChanges").onclick=()=>{get("librarySettings").close();get("fileChanges").showPopover();};
workspaceLogin().then(async () => {
  const [preference, home,layout] = await Promise.all([api("/api/home/sort"),api("/api/home"),api("/api/home/preferences",{})]);
  changeView(layout.list);
  items = home;
  changeSort(sortChosen ? sort : preference.sort);
}).catch(report);
