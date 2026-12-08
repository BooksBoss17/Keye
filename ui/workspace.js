"use strict";

// The desktop host forwards its download-history entry point to this same panel.
(() => {
  const panel = document.createElement("section");
  panel.id = "fileChanges";
  panel.popover = "auto";
  panel.setAttribute("aria-labelledby","fileChangesTitle");
  panel.innerHTML = '<header><h2 id="fileChangesTitle">文件变动</h2><button aria-label="关闭文件变动" popovertarget="fileChanges" popovertargetaction="hide">×</button></header><ol></ol><p role="status"></p>';
  document.body.append(panel);
  const list = panel.querySelector("ol"), message = panel.querySelector("p");
  let timer, generation = 0, latest = -1;
  const date = new Intl.DateTimeFormat("zh-CN",{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"});
  function label(tag,text) {
    const node = document.createElement(tag);
    node.textContent = text;
    return node;
  }
  async function refresh(id) {
    try {
      if (panel.documentHistory) {
        await panel.documentHistory(list,message,()=>id===generation);
        return;
      }
      const entries = await api("/api/file-changes");
      if (id !== generation) return;
      message.textContent = entries.length ? "" : "暂无文件变动";
      if ((entries[0]?.seq ?? 0) !== latest) {
        latest = entries[0]?.seq ?? 0;
        list.replaceChildren(...entries.map(entry => {
          const row = document.createElement("li");
          row.append(label("span",entry.action),label("time",date.format(entry.stamp)),label("strong",entry.title));
          if (entry.detail) row.append(label("small",(entry.action === "重命名" ? "原名：" : "") + entry.detail));
          return row;
        }));
      }
    } catch (error) {
      if (id === generation) message.textContent = "暂时无法读取文件变动：" + error.message;
    } finally {
      if (id === generation && panel.matches(":popover-open")) timer=setTimeout(()=>refresh(id),2000);
    }
  }
  panel.addEventListener("toggle", event => {
    clearTimeout(timer);
    generation++;
    if (event.newState === "open") refresh(generation);
  });
  function show() {
    if (!document.querySelector("dialog[open]") && !document.querySelector("#presentation:not([hidden])")) panel.showPopover();
  }
  window.chrome?.webview?.addEventListener("message", e => { if (e.data === "open-file-changes") show(); });
  window.addEventListener("keydown", e => {
    if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "j") {
      e.preventDefault();
      e.stopPropagation();
      show();
    }
  },true);
})();

async function api(url, body, extra = {}) {
  const opt = { ...extra };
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

function originalFilePaths(files, withGrant = false) {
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
    try { desktop.postMessageWithAdditionalObjects("file-paths:"+id, files); }
    catch { finish("请更新 WebView2 Runtime，或粘贴文件的完整路径"); }
  });
}

// UI open reuses a working copy. Explicit programmatic imports can still create a new deck.
async function openWorkspaceFile(file) {
  const headers = { "X-Studio-Open": "1" };
  if (window.chrome?.webview?.postMessageWithAdditionalObjects && new URLSearchParams(location.search).has("desktop")) {
    // Older desktop hosts can still import when the path bridge is unavailable.
    const result = await originalFilePaths([file], true).catch(() => null);
    if (result?.paths?.[0]) headers["X-Studio-Source"] = encodeURIComponent(result.paths[0]);
    if (result?.grant) headers["X-Keye-Open"] = result.grant;
  }
  if (/\.(html|htmlppt)$/i.test(file.name))
    return api(
      "/api/import-html",
      { name: file.name, html: await file.text() },
      { headers },
    );
  return api("/api/import-ppt", file, {
    headers: { ...headers, "X-Filename": encodeURIComponent(file.name) },
  });
}
