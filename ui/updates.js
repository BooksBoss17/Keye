"use strict";
(() => {
  const bridge = window.chrome?.webview;
  if (!bridge || !new URLSearchParams(location.search).has("desktop")) return;
  const byId = name => document.getElementById(name);
  const dock = byId("updateDock"), action = byId("updateAction"), details = byId("updateDetails");
  const settings = byId("settingsUpdate"), panel = byId("updatePanel"), check = byId("checkUpdate");
  const automatic = byId("automaticUpdate"), interval = byId("updateInterval");
  const autoDownload = byId("autoDownload"), accelerator = byId("accelerateUpdate");
  const closeMode = byId("closeMode");
  const send = command => bridge.postMessage("keye-update:" + command);
  let stage = "idle", leaveTimer, focusBack = false;

  function position() {
    if (details.hidden) return;
    const box = action.getBoundingClientRect();
    const left = Math.max(10, Math.min(box.left, innerWidth - details.offsetWidth - 10));
    const bottom = Math.max(10, innerHeight - box.top + 8);
    details.style.setProperty("--update-left", left + "px");
    details.style.setProperty("--update-bottom", Math.min(bottom, Math.max(10, innerHeight - 175)) + "px");
  }
  function reveal() {
    clearTimeout(leaveTimer);
    if (dock.hidden || focusBack || document.querySelector("dialog[open]")) return;
    details.hidden = false;
    action.setAttribute("aria-expanded", "true");
    position();
  }
  function hide() {
    clearTimeout(leaveTimer);
    details.hidden = true;
    action.setAttribute("aria-expanded", "false");
  }
  function leave() {
    clearTimeout(leaveTimer);
    leaveTimer = setTimeout(() => {
      if (!dock.matches(":hover") && !details.contains(document.activeElement)) hide();
    }, 220);
  }
  action.addEventListener("pointerenter", reveal);
  // A native confirmation can blur WebView while the pointer stays on the
  // action. Re-entry won't fire in that case.
  window.addEventListener("focus", () => { if (action.matches(":hover")) reveal(); });
  action.addEventListener("pointermove", () => { if (details.hidden) reveal(); });
  details.addEventListener("pointerenter", reveal);
  dock.addEventListener("pointerleave", leave);
  details.addEventListener("pointerleave", leave);
  dock.addEventListener("focusin", e => {
    if (e.target !== action || action.matches(":focus-visible")) reveal();
  });
  dock.addEventListener("focusout", e => {
    if (!dock.contains(e.relatedTarget)) hide();
  });
  document.addEventListener("keydown", e => {
    if (e.key !== "Escape" || details.hidden) return;
    e.preventDefault();
    if (details.contains(document.activeElement)) {
      focusBack = true;
      action.focus({preventScroll:true});
      focusBack = false;
    }
    hide();
  });
  document.addEventListener("pointerdown", e => { if (!dock.contains(e.target)) hide(); });
  window.addEventListener("blur", hide);
  window.addEventListener("resize", position);
  byId("updateDock").closest(".sidebar").addEventListener("scroll", position);

  function perform() {
    if (stage === "ready") {
      if (busy || batch) {
        showNotice("请先完成当前操作，再安装更新。");
        return;
      }
      send("install");
    } else if (stage === "downloading") send("cancel");
    else if (["available","paused","failed"].includes(stage)) send("download");
  }
  action.onclick = () => {
    if (stage === "downloading") reveal();
    else perform();
  };
  const cards = [details, settings].map(root => {
    root.append(byId("releaseCard").content.cloneNode(true));
    const find = selector => root.querySelector(selector);
    const buttons = {};
    for (const button of root.querySelectorAll("[data-update]")) {
      const key = button.dataset.update;
      buttons[key] = button;
      button.onclick = key === "primary" ? perform : () => send(key);
    }
    return {heading: find(".release-heading"), size: find(".release-size"), notes: find(".release-notes"),
      message: find(".release-message"), bar: find("progress"), ...buttons};
  });

  automatic.onchange = () => send(automatic.checked ? "enable" : "disable");
  interval.onchange = () => send("interval:" + interval.value);
  autoDownload.onchange = () => send(autoDownload.checked ? "auto-download" : "ask-download");
  accelerator.onchange = () => send(accelerator.checked ? "proxy" : "direct");
  closeMode.onchange = () => send("close:" + closeMode.value);
  check.onclick = () => send("check");

  bridge.addEventListener("message", ({data}) => {
    if (data?.type === "keye-desktop") {
      closeMode.value = data.closeMode;
      byId("closeModeRow").hidden = false;
      return;
    }
    if (data?.type !== "keye-update") return;
    panel.hidden = false;
    stage = data.stage;
    const loading = stage === "downloading", installing = stage === "installing";
    const locked = installing || loading || stage === "checking";
    automatic.checked = !!data.automatic;
    interval.value = String(data.interval || 0);
    accelerator.checked = !!data.acceleration;
    autoDownload.checked = !!data.autoDownload;
    for (const el of [automatic, interval, accelerator, autoDownload, check]) el.disabled = locked;
    check.textContent = stage === "checking" ? "检查中…" : "检查更新";
    byId("updateSummary").textContent = data.notice || "当前版本 " + data.current;
    const hasRelease = !!data.version && ["available","downloading","paused","failed","ready","installing"].includes(stage);
    dock.hidden = settings.hidden = !hasRelease;
    if (!hasRelease) {
      hide();
      if (data.manual && !byId("librarySettings").open && data.notice) showNotice(data.notice);
      return;
    }
    const percent = Math.min(100, Math.max(0, Number(data.percent) || 0));
    const labels = {available:"更新可页", downloading:"下载中 " + percent + "%", paused:"继续下载",
                    failed:"重试下载", ready:"安装并重启", installing:"准备重启…"};
    const text = labels[stage];
    action.querySelector("span").textContent = text;
    action.disabled = installing;
    action.style.setProperty("--progress", (loading ? percent : 0) + "%");
    const message = loading ? (data.source || "GitHub") + " · 正在后台下载 " + percent + "%" :
      stage === "available" ? "下载完成后由你确认安装和重启。" : data.notice;
    for (const card of cards) {
      card.heading.textContent = "可页 " + data.version;
      card.size.textContent = (data.bytes / 1e6).toFixed(1) + " MB";
      const notes = (data.notes || "").replace(/^可页\s+\d+\.\d+\.\d+[ \t]*\r?\n/, "");
      if (card.notes.textContent !== notes) card.notes.textContent = notes;
      card.notes.hidden = !notes;
      card.message.textContent = message;
      card.bar.hidden = !loading;
      card.bar.value = percent;
      card.skip.hidden = stage !== "available";
      card.later.hidden = loading || installing;
      card.later.textContent = stage === "ready" ? "稍后安装" : "稍后提醒";
      card.primary.textContent = loading ? "暂停下载" : stage === "available" ? "下载更新" : text;
      card.primary.disabled = installing;
    }
    position();
  });
  // The desktop host owns startup, periodic checks and in-flight downloads.
  send("ready");
})();
