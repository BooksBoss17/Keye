"use strict";
(() => {
  const bridge = window.chrome?.webview;
  if (!bridge || !new URLSearchParams(location.search).has("desktop")) return;
  const byId = name => document.getElementById(name);
  const panel = byId("updatePanel"), check = byId("checkUpdate"), summary = byId("updateSummary");
  const automatic = byId("automaticUpdate"), accelerate = byId("accelerateUpdate");
  const dialog = byId("updateDialog"), start = byId("startUpdate"), skip = byId("skipUpdate");
  const later = byId("laterUpdate"), progress = byId("updateProgress");
  const send = name => bridge.postMessage("keye-update:" + name);
  let stage = "", deferred = false;
  function showWhenFree() {
    if (!deferred || dialog.open || !["available","ready","failed","downloading"].includes(stage)) return;
    if (document.visibilityState !== "visible" || busy || batch ||
        document.querySelector("dialog[open]:not(#librarySettings)") ||
        (byId("librarySettings").open && !panel.getClientRects().length)) return;
    deferred = false;
    dialog.showModal();
    later.focus();
  }
  function dismiss() {
    deferred = false;
    if (stage === "installing") return;
    if (stage === "downloading") { send("cancel"); return; }
    if (dialog.open) dialog.close();
    send("later");
  }
  document.addEventListener("visibilitychange", showWhenFree);
  document.addEventListener("close", () => setTimeout(showWhenFree, 0), true);
  dialog.addEventListener("cancel", e => { e.preventDefault(); dismiss(); });
  later.onclick = dismiss;
  skip.onclick = () => { deferred = false; dialog.close(); send("skip"); };
  start.onclick = () => {
    if (stage === "ready") {
      if (busy) { byId("updateMessage").textContent = "当前任务还未结束，请稍后再试。"; return; }
      send("install");
    } else send("download");
  };
  automatic.onchange = () => send(automatic.checked ? "enable" : "disable");
  accelerate.onchange = () => send(accelerate.checked ? "proxy" : "direct");
  check.onclick = () => {
    if (["available","ready","failed","downloading"].includes(stage)) {
      deferred = true; showWhenFree();
    } else send("check");
  };
  bridge.addEventListener("message", ({data}) => {
    if (data?.type !== "keye-update") return;
    panel.hidden = false;
    stage = data.stage;
    const loading = stage === "downloading", ready = stage === "ready", installing = stage === "installing";
    const locked = installing || loading || stage === "checking";
    const canView = ["available","downloading","ready","failed"].includes(stage);
    automatic.checked = data.automatic;
    accelerate.checked = data.acceleration;
    automatic.disabled = accelerate.disabled = locked;
    check.disabled = installing || stage === "checking";
    check.textContent = canView ? "查看更新" : stage === "checking" ? "检查中…" : "检查更新";
    summary.textContent = data.notice || "当前版本 " + data.current;
    if (!canView && !installing) {
      deferred = false;
      if (dialog.open) dialog.close();
      return;
    }
    byId("updateHeading").textContent = ready ? "更新已就绪" : loading ? "正在下载更新" :
      installing ? "正在准备安装" : stage === "failed" ? "下载未完成" : "发现新版本";
    byId("updateVersion").textContent = data.current+" → "+data.version+"  ·  "+(data.bytes/1e6).toFixed(1)+" MB";
    if (byId("updateNotes").textContent !== data.notes) byId("updateNotes").textContent = data.notes;
    byId("updateMessage").textContent = stage === "available" ?
      "下载完成后会校验安装包，确认后再关闭并重启可页。" : data.notice;
    progress.hidden = !loading;
    progress.querySelector("progress").value = data.percent;
    progress.querySelector("span").textContent = (data.source || "") + " " + data.percent + "%";
    skip.hidden = stage !== "available";
    later.textContent = loading ? "暂停下载" : ready ? "稍后安装" : "稍后提醒";
    later.disabled = installing;
    start.hidden = loading || installing;
    start.textContent = ready ? "安装并重启" : stage === "failed" ? "继续下载" : "立即更新";
    if (data.show && !dialog.open) deferred = true;
    showWhenFree();
  });
  send("ready");
  // Delay the network request until the library has rendered. Editing and
  // presenting never initiate an update or receive a download dialog.
  setTimeout(() => send("auto"), 3500);
  setInterval(() => { if (deferred) showWhenFree(); }, 1500);
  setInterval(() => { if (!document.hidden && !dialog.open && !busy) send("auto"); }, 3600000);
})();
