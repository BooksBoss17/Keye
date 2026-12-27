"use strict";
const EditorLayout = (() => {
  const byId = id => document.getElementById(id);
  const workspace = byId("workspace"), holder = byId("holder"), space = byId("canvasSpace");
  const canvas = byId("canvas"), percent = byId("zoom"), slider = byId("zoomSlider");
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
  const minZoom = Number(slider.min), maxZoom = Number(slider.max);
  let manual = null, current = 100, fitPercent = 100;

  function fit(deck) {
    holder.classList.toggle("manual-zoom", manual !== null);
    // Full viewport dimensions stay stable when a scrollbar is added on either axis.
    const viewport = { clientWidth: holder.offsetWidth, clientHeight: holder.offsetHeight };
    if (!viewport.clientWidth || !viewport.clientHeight) return scale;
    const automatic = Classpage.fit(canvas, viewport, deck);
    const factor = manual === null ? automatic : manual / 100;
    canvas.style.transform = "scale(" + factor + ")";
    canvas.style.setProperty("--control-unit", 1 / factor + "px");
    const height = parseFloat(canvas.style.height) || deck.height;
    space.style.width = manual === null ? "100%" : "max(100%, " + deck.width * factor + "px)";
    space.style.height = manual === null ? "100%" : "max(100%, " + height * factor + "px)";
    current = Math.round(factor * 100);
    fitPercent = Math.round(automatic * 100);
    percent.options[0].text = "适应窗口 · " + fitPercent + "%";
    percent.querySelector("[data-custom]")?.remove();
    if (manual !== null && ![...percent.options].some(o => o.value === String(current))) {
      const custom = new Option(current + "%", String(current));
      custom.dataset.custom = "";
      percent.add(custom);
    }
    percent.value = manual === null ? "fit" : String(current);
    slider.value = current;
    slider.setAttribute("aria-valuetext", current + "%");
    byId("zoomOut").disabled = current <= minZoom;
    byId("zoomIn").disabled = current >= maxZoom;
    EditorPreview.positionGrips();
    return factor;
  }

  function setZoom(value, x, y) {
    if (!S || stopPlay || drag || viewingBoards) return;
    const next = value === null ? null : clamp(Math.round(value), minZoom, maxZoom);
    if (next === manual) return;
    const view = holder.getBoundingClientRect(), before = canvas.getBoundingClientRect();
    if (!(x >= view.left && x < view.right && y >= view.top && y < view.bottom)) {
      x = view.left + holder.clientWidth / 2;
      y = view.top + holder.clientHeight / 2;
    }
    const localX = (x - before.left) / scale, localY = (y - before.top) / scale;
    manual = next;
    resize();
    if (manual !== null) {
      const after = canvas.getBoundingClientRect();
      holder.scrollLeft += after.left + localX * scale - x;
      holder.scrollTop += after.top + localY * scale - y;
    } else holder.scrollTo(0, 0);
  }

  percent.onchange = () => setZoom(percent.value === "fit" ? null : Number(percent.value));
  slider.oninput = () => setZoom(Number(slider.value));
  function stepZoom(sign, x, y) {
    const step = sign > 0 ? Math.floor(current / 10) + 1 : Math.ceil(current / 10) - 1;
    const target = step * 10;
    // Include fit as a stop so reversing a zoom step returns the entire page
    // to view, even when the fitted scale is between two ten-percent marks.
    const crossesFit = (fitPercent - current) * sign > 0 && (target - fitPercent) * sign >= 0;
    setZoom(crossesFit ? null : target, x, y);
  }
  byId("zoomIn").onclick = () => stepZoom(1);
  byId("zoomOut").onclick = () => stepZoom(-1);
  // Fractional touchpad deltas accumulate; one mouse notch advances one zoom step.
  let remainder = 0, lastWheel = 0;
  function wheelZoom(delta, mode, x, y) {
    if (!Number.isFinite(delta) || !delta) return;
    const now = performance.now();
    if (now - lastWheel > 250 || Math.sign(remainder) !== Math.sign(delta)) remainder = 0;
    lastWheel = now;
    remainder += mode === 1 ? delta * 40 : mode === 2 ? Math.sign(delta) * 100 : delta;
    const steps = Math.trunc(remainder / 60);
    if (steps) {
      remainder %= 60;
      stepZoom(-Math.sign(steps), x, y);
    }
  }
  window.addEventListener("wheel", e => {
    if (!e.ctrlKey || stopPlay) return;
    e.preventDefault();
    if (!document.querySelector("dialog[open]")) wheelZoom(e.deltaY, e.deltaMode, e.clientX, e.clientY);
  }, {capture:true, passive:false});

  const sides = [
    {key:"railWidth", css:"--rail-width", grip:byId("railGrip"), pane:byId("slideRail"), sign:1},
    {key:"panelWidth", css:"--panel-width", grip:byId("panelGrip"), pane:byId("inspector"), sign:-1},
  ];
  let saving = Promise.resolve();
  function limits(side) {
    const width = workspace.clientWidth, overlay = width <= 820;
    // Keep the slide visible when both panes are expanded.
    if (overlay) return side.sign === 1
      ? [56, Math.max(56, Math.min(width - 290, Math.floor(width * 0.30)))]
      : [200, Math.max(200, Math.min(640, Math.floor(width * 0.8)))];
    const available = width - 360;
    return side.sign === 1
      ? [96, Math.floor(Math.min(480, width * 0.30, available * 0.4))]
      : [200, Math.floor(Math.min(640, width * 0.40, available * 0.6))];
  }
  function apply(side) {
    const [min, max] = limits(side);
    const requested = side.width && clamp(side.width, min, max);
    if (requested) workspace.style.setProperty(side.css, requested + "px");
    else workspace.style.removeProperty(side.css);
    // Dragging already supplies the exact pixel width. Avoid a forced synchronous layout.
    const now = requested || Math.round(side.pane.getBoundingClientRect().width);
    side.grip.setAttribute("aria-valuemin", min);
    side.grip.setAttribute("aria-valuemax", max);
    side.grip.setAttribute("aria-valuenow", clamp(now, min, max));
  }
  function persist(side) {
    const value = side.width || 0;
    side.pending = (side.pending || 0) + 1;
    saving = saving.then(async () => {
      try {
        await api("/api/workspace-options", {[side.key]:value});
        workspaceOptions[side.key] = value;
      } catch (error) {
        toast(error.message);
        if (side.pending === 1 && side.pointer == null) {
          side.width = workspaceOptions[side.key] || 0;
          apply(side);
        }
      } finally { side.pending--; }
    });
  }
  function restoreWidths(options) {
    for (const side of sides) {
      if (side.pointer != null || side.pending) continue;
      side.width = options[side.key] || 0;
      apply(side);
    }
  }
  for (const side of sides) {
    const {grip,sign} = side;
    let origin, startWidth, previous;
    grip.onpointerdown = e => {
      if (!e.isPrimary || e.button !== 0) return;
      origin = e.clientX; startWidth = side.pane.getBoundingClientRect().width;
      previous = side.width || 0; side.pointer = e.pointerId;
      grip.setPointerCapture(e.pointerId);
      grip.classList.add("dragging"); workspace.classList.add("resizing-sidebar");
      e.preventDefault();
    };
    grip.onpointermove = e => {
      if (side.pointer !== e.pointerId) return;
      if (e.clientX === origin) {
        side.width = previous; apply(side); return;
      }
      side.width = clamp(Math.round(startWidth + sign * (e.clientX - origin)), ...limits(side));
      apply(side);
    };
    grip.onpointercancel = () => { side.width = previous; apply(side); };
    grip.onlostpointercapture = () => {
      side.pointer = null;
      grip.classList.remove("dragging"); workspace.classList.remove("resizing-sidebar");
      if ((side.width || 0) !== previous) persist(side);
    };
    grip.ondblclick = () => { side.width = 0; apply(side); persist(side); };
    grip.onkeydown = e => {
      if (!["ArrowLeft","ArrowRight","Home","End"].includes(e.key)) return;
      e.preventDefault(); e.stopPropagation();
      const [min,max] = limits(side);
      side.width = e.key === "Home" ? 0 : e.key === "End" ? max :
        clamp(Math.round(side.pane.getBoundingClientRect().width) + (e.key === "ArrowRight" ? 16 : -16) * sign, min, max);
      apply(side); persist(side);
    };
  }
  new ResizeObserver(() => sides.forEach(apply)).observe(workspace);
  function reset() {
    const resetDone = saving.then(async () => {
      const options = await api("/api/workspace-options", {railWidth:0, panelWidth:0});
      applyWorkspaceOptions(options);
      showComposer();
    });
    saving = resetDone.catch(() => {});
    return resetDone;
  }
  return {fit, restoreWidths, wheelZoom, reset};
})();
