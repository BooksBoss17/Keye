"use strict";
// The menu owns a single live preview. Entries are references to saved revisions,
// never the unsaved editor state or another copy of the user's files.
function setupLocalWorks(insertWork) {
  const trigger = $("mediaTool"), menu = $("mediaMenu"), list = $("worksList"),
    search = $("worksSearch"), stage = $("worksStage"), add = $("worksInsert"),
    replay = $("worksReplay"), step = $("worksStep"), refresh = $("worksRefresh"),
    filters = [...menu.querySelectorAll(".works-filters button")];
  let generation = 0, preview = 0, entries = [], category = 0, active = null;
  const showing = () => menu.matches(":popover-open");
  function position() {
    const rect = trigger.getBoundingClientRect();
    // A docked inspector should stay readable as the list loads or narrows.
    const panel = $("inspector").getBoundingClientRect();
    const edge = panel.width && panel.left >= rect.right ? panel.left : innerWidth;
    menu.style.setProperty("--works-room", Math.floor(edge - 16) + "px");
    menu.style.setProperty("--menu-left", "min(" + rect.left + "px, var(--works-room) + 8px - var(--menu-size))");
    menu.style.setProperty("--menu-top", Math.min(rect.bottom+5, Math.max(8, innerHeight-248))+"px");
  }
  function message(title, hint = "") {
    const note = nodes("div", "", "works-note");
    note.append(nodes("strong", title));
    if (hint) note.append(nodes("span", hint));
    stage.replaceChildren(note);
  }
  function clear() {
    preview++;
    active = null;
    menu.classList.remove("previewing");
    step.onclick = null;
    add.disabled = true;
    step.hidden = replay.hidden = true;
    stage.replaceChildren();
  }
  function fitPreview() {
    const frame = stage.querySelector("iframe");
    if (!frame || !active || !stage.clientWidth || !stage.clientHeight) return;
    const {w, h} = active.data.component;
    const cap = Math.min(1, 2048 / Math.max(w,h));
    const width = Math.max(1,Math.round(w*cap)), height = Math.max(1,Math.round(h*cap));
    const scale = Math.min(stage.clientWidth / width, stage.clientHeight / height, 2);
    Object.assign(frame.style, {
      width:width+"px", height:height+"px", transformOrigin:"top left",
      left:(stage.clientWidth-width*scale)/2+"px", top:(stage.clientHeight-height*scale)/2+"px",
      transform:"translateZ(0) scale("+scale+")"
    });
  }
  new ResizeObserver(fitPreview).observe(stage);
  window.addEventListener("message", e => {
    if (e.data?.type !== "keye-preview-close" || !showing()) return;
    const frame = stage.querySelector("iframe");
    if (frame && e.source === frame.contentWindow) {
      menu.hidePopover();
      trigger.focus();
    }
  });
  function showPreview() {
    const {component, steps} = active.data;
    const frame = StudioComponent.create(component, true, false, false, null, source, true);
    frame.title = active.item.name || "作品预览";
    frame.addEventListener("load", () => {
      if (!frame.isConnected || !frame.dataset.resourceError) return;
      add.disabled = true;
      step.hidden = true;
    });
    stage.replaceChildren(frame);
    fitPreview();
    replay.hidden = false;
    add.disabled = false;
    const actions = steps.map(s => s.action);
    if (!actions.length) actions.push(...(component.actions || []));
    let next = 0;
    step.hidden = !actions.length || ["interactive","auto"].includes(component.playbackMode);
    step.disabled = false;
    step.onclick = () => {
      StudioComponent.send(frame, actions[next++]);
      step.disabled = next === actions.length;
    };
  }
  async function select(item, row) {
    clear();
    list.querySelector('[aria-pressed="true"]')?.setAttribute("aria-pressed", "false");
    row.setAttribute("aria-pressed", "true");
    menu.classList.add("previewing");
    const id = preview;
    message("正在载入预览…");
    try {
      const data = await api("/api/saved-work", item);
      if (id !== preview || !showing()) return;
      active = {item, data};
      showPreview();
    } catch (error) {
      if (id === preview) message("无法预览", error.message);
    }
  }
  function filter() {
    clear();
    const q = search.value.trim().toLowerCase();
    const visible = entries.filter(item =>
      (!category || filters[category].textContent === item.kind) &&
      [item.name, item.title, item.slide, item.kind].some(s => s.toLowerCase().includes(q)));
    filters.forEach((b,i) => b.setAttribute("aria-pressed", String(i === category)));
    menu.classList.toggle("no-works", !entries.length);
    menu.classList.toggle("no-results", !visible.length);
    $("worksCount").textContent = visible.length+" 件";
    list.replaceChildren();
    for (const item of visible) {
      const row = nodes("button", "", "works-item");
      row.type = "button";
      row.setAttribute("aria-pressed", "false");
      const icon = nodes("span", "", "works-symbol");
      icon.append(insertIcon(item.kind === "3D 模型" ? "model" : "demo"));
      const label = nodes("span", "", "works-label");
      label.append(nodes("strong", item.name || item.kind), nodes("small", item.title+" · 第 "+item.number+" 页"));
      row.append(icon, label);
      row.title = [item.name || item.kind, item.title, item.slide].filter(Boolean).join(" · ");
      row.onclick = () => select(item, row);
      list.append(row);
    }
    list.scrollTop = 0;
    if (!entries.length) {
      message("还没有保存的作品", "保存课件后，可在这里复用 3D 模型和互动组件。");
    } else if (!visible.length) {
      message("没有匹配的作品", "试试其他关键词或切换到「全部」。");
    } else {
      message("选择作品查看预览", "插入后可以独立编辑，原课件保持不变。");
    }
  }
  async function load() {
    const id = ++generation;
    clear();
    entries = [];
    list.replaceChildren();
    $("worksCount").textContent = "";
    refresh.disabled = search.disabled = true;
    for (const b of filters) b.disabled = true;
    message("正在读取本机作品…");
    try {
      const data = await api("/api/saved-works");
      if (id !== generation || !showing()) return;
      entries = data;
      filter();
    } catch (error) {
      if (id === generation) message("无法读取本机作品", error.message);
    } finally {
      if (id === generation) {
        refresh.disabled = search.disabled = false;
        for (const b of filters) b.disabled = false;
      }
    }
  }
  $("worksUpload").onclick = () => {
    menu.hidePopover();
    $("asset").click();
  };
  filters.forEach((b,i) => b.onclick = () => {category = i; filter();});
  search.oninput = filter;
  refresh.onclick = load;
  $("worksBack").onclick = () => {
    const row = list.querySelector('[aria-pressed="true"]');
    clear();
    row?.setAttribute("aria-pressed","false");
    row?.focus();
    message("选择作品查看预览", "插入后可以独立编辑，原课件保持不变。");
  };
  replay.onclick = () => { if (active) showPreview(); };
  add.onclick = async () => {
    if (!active || add.disabled) return;
    const id = preview, key = docId, page = pageId;
    add.disabled = true;
    try {
      // A second editor might have saved or deleted the source since preview.
      const data = await api("/api/saved-work", active.item);
      if (id !== preview || !showing()) return;
      if (key !== docId || page !== pageId) throw Error("当前页已切换，请重新选择。");
      menu.hidePopover();
      await insertWork(data);
    } catch (error) {
      if (id !== preview) return;
      clear();
      menu.classList.add("previewing");
      message("未插入作品", error.message);
    }
  };
  menu.addEventListener("beforetoggle", e => {
    const open = e.newState === "open";
    trigger.setAttribute("aria-expanded", String(open));
    if (open) {
      position();
      category = 0;
      search.value = "";
      load();
    } else {
      ++generation;
      clear();
      entries = [];
      list.replaceChildren();
    }
  });
  trigger.addEventListener("keydown", e => {
    if (!["ArrowDown","ArrowUp"].includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    if (!showing()) trigger.click();
    $("worksUpload").focus();
  });
  menu.addEventListener("keydown", e => {
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      menu.hidePopover();
      trigger.focus();
    } else if (["ArrowDown","ArrowUp"].includes(e.key) && (list.contains(e.target) || e.target === search)) {
      e.preventDefault();
      const row = e.key === "ArrowDown" ? e.target.nextElementSibling : e.target.previousElementSibling;
      if (e.target === search) list.firstElementChild?.focus();
      else (row || search).focus();
    }
  });
  window.addEventListener("resize", () => { if (showing()) position(); });
}
