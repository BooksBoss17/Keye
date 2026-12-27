"use strict";

// Ctrl+J, the toolbar and the desktop host share one history entry point.
async function openVersionHistory() {
  if (document.querySelector("dialog[open], #presentation:not([hidden])")) return;
  if (typeof showDocumentHistory === "function") return showDocumentHistory();
  const picker=document.createElement("dialog");
  picker.id="historyPicker";
  picker.setAttribute("aria-labelledby","pickerHeading");
  picker.innerHTML='<header><h2 id="pickerHeading">历史版本</h2><button type="button" aria-label="关闭">×</button></header><p role="status">正在读取幻灯片…</p><nav></nav>';
  picker.querySelector("button").onclick=()=>picker.close();
  picker.onclose=()=>picker.remove();
  document.body.append(picker);
  picker.showModal();
  const message=picker.querySelector("p");
  try {
    const list=await api("/api/home");
    message.textContent=list.length?"选择要查看的幻灯片":"还没有幻灯片";
    for (const item of list) {
      const link=document.createElement("a"),url=workspaceURL(item.id);
      url.searchParams.set("history","1");
      link.href=url;
      link.textContent=item.title;
      picker.querySelector("nav").append(link);
    }
  } catch (error) { message.textContent=error.message; }
}
window.chrome?.webview?.addEventListener("message", e => { if (e.data === "open-file-changes") openVersionHistory(); });
window.addEventListener("keydown", e => {
  if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "j") {
    e.preventDefault();
    e.stopPropagation();
    openVersionHistory();
  }
},true);

async function api(url, body, extra = {}) {
  const { binaryResponse, ...opt } = extra;
  if (body !== undefined) {
    opt.method = "POST";
    opt.body =
      typeof body === "string" || body instanceof Blob
        ? body
        : JSON.stringify(body);
    opt.headers = {
      ...(body instanceof Blob ? {} : { "Content-Type": "application/json" }),
      ...opt.headers,
    };
  }
  const res = await fetch(url, opt);
  if (res.ok && binaryResponse) {
    if (res.headers.get("Content-Type") !== "application/octet-stream")
      throw Error("当前服务不支持新版 HTMLPPT，请更新可页后重试");
    return res.blob();
  }
  const data = await res.json();
  if (!res.ok) {
    const err = Error(data.error || res.statusText);
    err.status = res.status;
    throw err;
  }
  return data;
}
async function workspaceLogin() {
  const params = new URLSearchParams(location.hash.slice(1)),
    token = params.get("access");
  if (token) {
    await api(
      "/api/login",
      {},
      { headers: { Authorization: "Bearer " + token } },
    );
    history.replaceState(null, "", location.pathname + location.search);
  }
}

function workspaceURL(id) {
  const url = new URL("/", location.origin);
  if (new URLSearchParams(location.search).has("desktop"))
    url.searchParams.set("desktop", "1");
  if (id) url.searchParams.set("deck", id);
  return url;
}

// Ask the owner process before refreshing a file or prompting to leave a draft.
async function focusExistingDeck(key, reserve = false) {
  if (!window.keyeWindowRouting) return false;
  const host = window.chrome.webview;
  const id = crypto.randomUUID().replaceAll("-", "");
  return new Promise((resolve, reject) => {
    const finish = (error, focused) => {
      clearTimeout(timer);
      host.removeEventListener("message", receive);
      if (error) reject(error); else resolve(focused);
    };
    const receive = ({data}) => {
      if (data?.type === "deck-focus" && data.id === id) finish(null, data.focused);
    };
    const timer = setTimeout(() => finish(Error("窗口暂时没有响应，请稍后重新打开")), 5000);
    host.addEventListener("message", receive);
    try { host.postMessage("focus-deck:" + id + ":" + key + (reserve ? ":reserve" : ":check")); }
    catch (error) { finish(error); }
  });
}
function reportDeckWindow(event, id, path = "") {
  if (window.keyeWindowRouting) window.chrome.webview.postMessage("deck-" + event + ":" + id + ":" + path);
}

function originalFilePaths(files, withGrant = false, opening = false) {
  return new Promise((resolve,reject) => {
    const desktop = window.chrome.webview;
    const id = crypto.randomUUID().replaceAll("-", "");
    function finish(error, paths) {
      clearTimeout(timer);
      desktop.removeEventListener("message", receive);
      if (error) reject(Error(error)); else resolve(paths);
    }
    function receive({data}) {
      if (data?.type === "file-paths" && data.id === id) finish(data.error, withGrant ? data : data.paths);
    }
    const timer = setTimeout(() => finish("无法获取原文件路径，可粘贴文件的完整路径"), 10000);
    desktop.addEventListener("message", receive);
    try { desktop.postMessageWithAdditionalObjects("file-paths:"+id+(opening && window.keyeWindowRouting ? ":open" : ""), files); }
    catch { finish("请更新 WebView2 Runtime，或粘贴文件的完整路径"); }
  });
}

// UI open reuses a working copy. Explicit programmatic imports can still create a new deck.
async function openHtmlFile(file) {
  const headers = { "X-Studio-Open": "1" };
  if (window.chrome?.webview?.postMessageWithAdditionalObjects && new URLSearchParams(location.search).has("desktop")) {
    // Older desktop hosts can still import when the path bridge is unavailable.
    const selected = originalFilePaths([file], true, true);
    const result = await (window.keyeWindowRouting ? selected : selected.catch(() => null));
    if (result?.focused) return {focused:true};
    if (result?.paths?.[0]) headers["X-Studio-Source"] = encodeURIComponent(result.paths[0]);
    if (result?.grant) headers["X-Keye-Open"] = result.grant;
  }
  if (/\.(html|htmlppt)$/i.test(file.name)) {
    if (headers["X-Keye-Open"]) return api("/api/import-html", {name:file.name}, {headers});
    return importSlideFile(file, headers);
  }
  throw Error("请选择 HTML 或 HTMLPPT 文件。");
}

async function importSlideFile(file, headers = {"X-Studio-Open":"1"}, images) {
  // Never decode ZIP bytes with File.text(). Legacy HTMLPPT remains readable.
  if (/\.htmlppt$/i.test(file.name) && (!images || await file.slice(0, 4).text() === "PK\x03\x04")) {
    return api("/api/import-html", file, {headers: {
      ...headers, "Content-Type":"application/octet-stream", "X-Filename":encodeURIComponent(file.name),
    }});
  }
  return api("/api/import-html", {name:file.name, html:await file.text(), images}, {headers});
}

// Only the trusted desktop bridge may update a local Agent profile.
const KeyeHosts=(()=>{
  const names={codex:"Codex",workbuddy:"WorkBuddy",dsh:"DeepSeek Harness",claude:"Claude Code"};
  function request(host,operation="configure",prompt=""){
    const native=window.chrome?.webview;
    if(!native)throw Error("请在可页桌面版中配置");
    const id=crypto.randomUUID().replaceAll("-","");
    return new Promise((resolve,reject)=>{
      const finish=(error,result)=>{
        clearTimeout(timer);native.removeEventListener("message",receive);
        if(error)reject(Error(error));else resolve(result);
      };
      const receive=({data})=>{
        if(data?.type==="host-configured" && data.request===id)finish(data.error,data.result);
      };
      const timer=setTimeout(()=>finish("尚未收到结果，请刷新核对登记状态"),operation==="prepare"?9*60*1000:operation==="copy-pairing"?3000:60000);
      native.addEventListener("message",receive);native.postMessage(operation+"-host:"+host+":"+id+(operation==="copy-pairing"?":"+prompt:""));
    });
  }
  async function inspect(host,label,removable){
    try{
      const data=JSON.parse(await request(host,"inspect"));
      if(!label.isConnected)return;
      const states={managed:"已登记",stale:"旧版路径，重新登记可更新",absent:"未登记",
        external:"由外部管理",conflict:"同名配置，请在客户端核对"};
      label.textContent=names[host]+" · "+states[data.state]+(data.delivery?" · 含通知插件":"");
      if(data.managed)removable();
      return data;
    }catch(e){label.textContent=names[host]+" · 无法读取登记状态";}
  }
  async function disconnect(host){
    const count=await request(host,"disconnect");
    return names[host]+" 已移除可页登记，断开 "+count+" 条会话或配对。"+
      (host==="workbuddy"?"列表若还显示旧服务，请退出并重开 WorkBuddy，无需再点信任。":"若工具列表仍有缓存，请在该软件中重载 MCP 或重启。");
  }
  return {names,request,inspect,disconnect};
})();
