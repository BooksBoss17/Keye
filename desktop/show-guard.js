// Installed by the desktop presentation WebView before each document loads.
(() => {
  // A sandboxed srcdoc can already be parsed when its host attaches.
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", install, { once: true });
  } else {
    install();
  }

  function install() {
    const main = window === window.top;
    const stage = main && document.getElementById("stage");
    if (main ? !stage : location.href !== "about:srcdoc") return;

    const style = document.createElement("style");
    style.id = "keye-show-guard";
    style.textContent = `
      html, body { user-select: none; }
      input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"] {
        user-select: text;
      }
    `;
    if (main) style.textContent += "#stage .visual, #stage .ppt-text text { cursor: default; }";
    document.head.append(style);

    const fields = 'input,textarea,select,[role="textbox"]';
    const editable = target => target?.isContentEditable || target?.closest(fields);
    document.addEventListener("selectstart", event => {
      const target = event.composedPath()[0];
      if (!editable(target.nodeType === Node.TEXT_NODE ? target.parentElement : target))
        event.preventDefault();
    }, true);
    document.addEventListener("dragstart", event => {
      if (event.target instanceof HTMLImageElement && !event.target.closest('[draggable="true"]') &&
          !editable(event.target)) event.preventDefault();
    }, true);

    // Embedded animations own their gestures. Only filter the stage's click
    // after a primary drag, including a drag that ended back where it started.
    if (!main) return;
    const tools = 'button,a,audio,video,[role="slider"],[draggable="true"],.presenter-ink,' +
      '.board-pane,.board-tab,.slide-lens,.lens-tools,.speaker-notes,.show-page-menu';
    let press;
    document.addEventListener("pointerdown", event => {
      if (!event.isPrimary) return;
      const target = event.target;
      press = event.button === 0 && stage.contains(target) && !editable(target) && !target.closest(tools)
        ? { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false }
        : null;
    }, true);
    function track(event) {
      if (press && !press.moved && event.pointerId === press.id)
        press.moved = Math.hypot(event.clientX - press.x, event.clientY - press.y) > 6;
    }
    document.addEventListener("pointermove", event => {
      if (event.buttons & 1) track(event);
    }, true);
    document.addEventListener("pointerup", track, true);
    document.addEventListener("pointercancel", event => {
      if (event.pointerId === press?.id) press = null;
    }, true);
    window.addEventListener("blur", () => { press = null; });
    stage.addEventListener("click", event => {
      if (!press || !event.detail || event.button !== 0) return;
      if (press.moved) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      press = null;
    }, true);
  }
})();
