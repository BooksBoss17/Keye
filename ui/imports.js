"use strict";

// Jobs belong to the service. Only a single foreground open may navigate.
const KeyeImports = (() => {
  const desktop = !!window.chrome?.webview && new URLSearchParams(location.search).has("desktop");
  const menu = document.createElement("dialog");
  menu.id = "importMenu";
  menu.setAttribute("aria-labelledby", "importTitle");
  menu.innerHTML = `
    <header class="import-head">
      <h2 id="importTitle">PPT 转 HTMLPPT</h2>
      <button class="import-close" aria-label="关闭导入菜单" title="关闭，任务继续在后台运行">
        <svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5 5 10 10M15 5 5 15"/></svg>
      </button>
    </header>
    <section class="import-drop">
      <svg class="import-icon" viewBox="0 0 36 36" aria-hidden="true">
        <path d="M7 8a3 3 0 0 1 3-3h10l8 8v5M20 5v7a1 1 0 0 0 1 1h7M7 8v18a3 3 0 0 0 3 3h5"/>
        <path d="M24 19v12m-5-5 5 5 5-5"/>
      </svg>
      <div class="import-intro"><strong>拖入 PPT 或 PPTX</strong><span>支持多选，可在后台转换</span></div>
      <div class="import-choices">
        <button class="import-primary" id="batchImport">批量导入</button>
        <button id="convertOnly">仅转换文件</button>
      </div>
      <input id="batchInput" type="file" accept=".ppt,.pptx" multiple hidden />
      <input id="convertInput" type="file" accept=".ppt,.pptx" multiple hidden />
    </section>
    <p class="import-help"></p>
    <section class="import-queue" aria-label="导入队列">
      <div class="import-summary">
        <h3>导入状态</h3>
        <span id="importCounts" role="status"></span>
        <button id="clearImports" hidden>清除记录</button>
      </div>
      <div id="importSchedule" role="status" hidden></div>
      <div class="import-empty">暂无导入任务</div>
      <ol id="importList" aria-label="本次打开可页后的导入任务"></ol>
    </section>
    <p class="import-error" role="alert" hidden></p>
    <footer class="import-foot">
      <button id="cancelImports" hidden>全部取消</button>
      <button class="import-primary" id="backgroundImports">关闭</button>
    </footer>`;
  document.body.append(menu);
  const find = selector => menu.querySelector(selector);
  const trigger = document.getElementById("convertPpt") || document.getElementById("importStatus");
  const list = find("#importList");
  const active = j => ["queued","running","cancelling","saving"].includes(j.state);
  const cancellable = j => j.state === "running" || j.state === "queued";
  const status = {queued:"等待中", running:"导入中", cancelling:"取消中", saving:"保存中",
    done:"已完成", failed:"失败", cancelled:"已取消"};
  const callbacks = {};
  let jobs = [], timer, generation = 0, foreground, sending = false, initialized = false;
  let hiddenResult = false;
  find(".import-help").textContent = desktop
    ? "拖入或批量导入会加入幻灯片库。仅转换文件会直接保存到转换文件夹。"
    : "拖入或批量导入会加入幻灯片库。仅转换文件可在完成后下载。";

  function warning(message = "") {
    const node = find(".import-error");
    node.textContent = message;
    node.hidden = !message;
  }
  function notify(message) {
    if (menu.open) warning(message);
    else callbacks.notice(message);
  }
  function hide() {
    menu.close();
    hiddenResult = false;
    updateTrigger();
  }
  function show() {
    warning();
    hiddenResult = false;
    if (!menu.open) menu.showModal();
    render();
    refresh();
  }
  function updateTrigger() {
    const live = jobs.filter(active);
    const current = live.find(j => j.state === "running") || live[0];
    const value = current ? (current.progress || 0) + "%" : "";
    const title = live.length ? "正在导入 " + live.length + " 份 · " + current.name + " " + value :
      hiddenResult ? "导入已结束，点击查看结果" : "批量导入和查看转换进度";
    trigger.title = title;
    if (trigger.id === "convertPpt") {
      const badge = trigger.querySelector(".import-badge");
      badge.hidden = !(live.length || hiddenResult);
      badge.textContent = live.length ? value : "查看";
    } else {
      trigger.hidden = !live.length && !hiddenResult;
      trigger.setAttribute("aria-label", "导入状态，" + title);
    }
  }

  function rowFor(job) {
    const row = document.createElement("li");
    row.dataset.id = job.id;
    row.innerHTML = `
      <div class="import-info">
        <div class="import-name"></div>
        <progress max="100" aria-label="转换进度" hidden></progress>
        <div class="import-detail"></div>
      </div>
      <span class="import-state"></span>
      <div class="import-action"></div>`;
    const name = row.querySelector(".import-name");
    name.title = name.textContent = job.name;
    return row;
  }

  function updateRow(row, job) {
    const state = job.state;
    const running = state === "running";
    const meter = row.querySelector("progress");
    meter.hidden = !running;
    if (meter.value !== job.progress) meter.value = job.progress;
    const detail = row.querySelector(".import-detail");
    const text = state === "done" ? job.result.file || (job.result.deck ? "已加入幻灯片库" : "可下载 HTMLPPT") :
      state === "queued" && !job.schedule ? (job.mode === "convert" ? "仅转换文件" : "导入到幻灯片库") : job.detail;
    if (detail.textContent !== text) detail.title = detail.textContent = text;
    row.querySelector(".import-state").textContent = running ? job.progress + "%" : status[state];
    if (row.dataset.state === state) return;
    row.dataset.state = state;
    const action = row.querySelector(".import-action");
    action.replaceChildren();
    if (cancellable(job)) {
      const cancel = document.createElement("button");
      cancel.textContent = "取消";
      cancel.setAttribute("aria-label", "取消导入 " + job.name);
      cancel.onclick = () => change("cancel", [job.id]);
      action.append(cancel);
    } else if (state === "done") {
      if (job.result.download) {
        const link = document.createElement("a");
        link.textContent = "下载";
        link.download = job.name.replace(/\.pptx?$/i, ".htmlppt");
        link.href = "/api/export/" + job.id + "?converted=1&title=" + encodeURIComponent(job.name.replace(/\.pptx?$/i, ""));
        action.append(link);
      } else {
        const open = document.createElement("button");
        open.textContent = "打开";
        open.onclick = async () => {
          open.disabled = true;
          try {
            const id = job.result.deck || (await api("/api/imports/open", {id: job.id})).id;
            hide();
            await callbacks.open(id);
          } catch (error) { notify(error.message); }
          finally { open.disabled = false; }
        };
        action.append(open);
      }
      if (job.result.report?.length) {
        const notes = document.createElement("details");
        const summary = document.createElement("summary");
        summary.textContent = "转换说明（" + job.result.report.length + "）";
        notes.append(summary);
        for (const note of job.result.report) {
          const line = document.createElement("p");
          line.textContent = note;
          notes.append(line);
        }
        row.append(notes);
      }
    }
  }

  function showSchedule(live) {
    const node = find("#importSchedule");
    const working = live.filter(j => j.state === "running" || j.state === "saving");
    const pending = live.find(j => j.state === "queued" && j.schedule?.limit === 0);
    const current = working.at(-1);
    const info = current?.schedule;
    let label = "";
    if (pending) label = pending.detail;
    else if (info?.mode === "auto") {
      label = "自动 · " + (working.length > 1 ? working.length + " 份同时转换" : "正在转换 1 份");
      if (working.length === 1 && info.reason) label += " · " + info.reason;
    } else if (info) label = info.mode === "parallel" ? "并行 · 一次转换一份文稿" : "串行 · 逐份转换";
    if (node.textContent !== label) node.textContent = label;
    node.hidden = !label;
  }
  function render() {
    updateTrigger();
    if (!menu.open) return;
    const live = jobs.filter(active), ended = jobs.length - live.length;
    showSchedule(live);
    const waiting = live.filter(j => j.state === "queued").length;
    const failed = jobs.filter(j => j.state === "failed").length;
    const summary = [waiting && waiting + " 份等待", ended && ended + " 份已结束",
      failed && failed + " 份失败"].filter(Boolean).join(" · ");
    find("#importCounts").textContent = sending ? "正在读取 " + sending.count + " 份文件…" :
      (live.length ? "剩余 " + live.length + " / " + jobs.length + " 份" : summary);
    find("#importCounts").title = summary;
    find("#batchImport").disabled = find("#convertOnly").disabled = !!sending;
    find("#clearImports").hidden = !ended;
    find("#clearImports").title = "清除已结束的记录和未下载的临时文件，保留已保存的文件";
    find("#cancelImports").hidden = !sending && !jobs.some(cancellable);
    find("#backgroundImports").textContent = live.length || sending ? "后台转换" : "关闭";
    find(".import-empty").hidden = !!jobs.length || !!sending;
    // Keep focus, scroll position and expanded reports through progress updates.
    const existing = new Map(Array.from(list.children, row => [row.dataset.id, row]));
    // Concurrent completions must not move another row's Cancel under the pointer.
    jobs.forEach((job, index) => {
      const row = existing.get(job.id) || rowFor(job);
      if (list.children[index] !== row) list.insertBefore(row, list.children[index] || null);
      existing.delete(job.id);
      updateRow(row, job);
    });
    for (const row of existing.values()) row.remove();
  }

  function leaveProgress() {
    if (!foreground) return;
    if (window.keyeWindowRouting) window.chrome.webview.postMessage("import-finished");
    foreground.dialog.close();
    foreground.dialog.remove();
    foreground = null;
  }
  function progress(name, id = null) {
    const dialog = document.createElement("dialog");
    dialog.className = "ppt-progress";
    dialog.setAttribute("aria-labelledby", "pptHeading");
    dialog.innerHTML = `<h2 id="pptHeading">正在转换格式</h2>
      <div class="ppt-filename"></div>
      <progress aria-label="转换进度" max="100" value="0"></progress>
      <div class="ppt-status"><span role="status">正在读取原文件</span><strong>0%</strong></div>
      <div class="ppt-actions">
        <button id="cancelImport">取消导入</button>
        <button class="import-primary" id="backgroundImport">后台转换</button>
      </div>`;
    const panel = foreground = {dialog, id};
    dialog.querySelector(".ppt-filename").textContent = name;
    const background = () => {
      leaveProgress();
      callbacks.notice("已转到后台，可在「PPT 转 HTMLPPT」查看导入状态。");
    };
    dialog.oncancel = e => { e.preventDefault(); background(); };
    dialog.querySelector("#backgroundImport").onclick = background;
    dialog.querySelector("#cancelImport").onclick = () => {
      panel.cancelled = true;
      if (panel.id) change("cancel", [panel.id]);
      else if (sending) sending.cancelled = true;
      dialog.querySelector("#cancelImport").disabled = true;
      dialog.querySelector("[role=status]").textContent = "正在取消…";
    };
    document.body.append(dialog);
    dialog.showModal();
    dialog.querySelector("#backgroundImport").focus();
    return panel;
  }
  function updateExit(dialog, busy) {
    const failed = jobs.some(j => j.state === "failed");
    dialog.querySelector("h2").textContent = busy ? "还有文件正在导入" : "导入任务已结束";
    dialog.querySelector("p").textContent = busy
      ? "退出可页会取消未完成的任务。已保存的文件会保留。"
      : failed ? "有文件未能导入。返回可页后，可在导入菜单查看原因。" : "已保存的文件会保留。";
    dialog.querySelector('[value="exit"]').textContent = busy ? "取消任务并退出" : "退出可页";
    dialog.querySelector('[value="keep"]').textContent = busy ? "继续导入" : "返回可页";
  }
  async function applySnapshot(next) {
    const previous = new Map(jobs.map(j => [j.id, j.state]));
    jobs = next;
    const exit = document.getElementById("importExit");
    if (exit) updateExit(exit, sending || jobs.some(active));
    const finished = jobs.filter(j => !active(j) && previous.get(j.id) !== j.state);
    const current = foreground?.id && jobs.find(j => foreground.id === j.id);
    if (current) {
      const panel = foreground.dialog;
      panel.querySelector(".ppt-filename").textContent = current.name;
      panel.querySelector("progress").value = current.progress;
      panel.querySelector("strong").textContent = current.progress + "%";
      panel.querySelector("[role=status]").textContent = current.detail;
      panel.querySelector("#cancelImport").disabled = !cancellable(current);
    }
    if (initialized && !menu.open && finished.some(j => j !== current)) {
      hiddenResult = true;
      if (!jobs.some(active) && !foreground)
        callbacks.notice(finished.some(j => j.state === "failed") ?
          "有文件未能导入，请在导入菜单查看原因。" : "后台任务已结束，可在导入菜单查看结果。");
    }
    const reload = initialized && finished.some(j => j.result?.deck && j !== current);
    initialized = true;
    render();
    if (current && !active(current)) {
      const cancelled = foreground.cancelled;
      leaveProgress();
      if (current.state === "done" && !cancelled && !document.getElementById("importExit"))
        await callbacks.open(current.result.deck);
      else if (current.state === "done") {
        callbacks.notice("文件已保存，可在导入菜单打开。");
        await callbacks.refresh?.();
      } else callbacks.notice(current.detail);
    } else if (foreground?.id && !current) {
      leaveProgress();
      callbacks.notice("导入记录已清除。");
    }
    if (reload) await callbacks.refresh?.();
  }
  async function refresh() {
    clearTimeout(timer);
    const token = ++generation;
    let retry = false;
    try {
      const next = await api("/api/imports");
      if (token !== generation) return;
      await applySnapshot(next);
    } catch (error) {
      if (token !== generation) return;
      retry = true;
      if (foreground) foreground.dialog.querySelector("[role=status]").textContent = "暂时无法获取进度，正在重试…";
      else notify(error.message);
    } finally {
      if (token === generation && (retry || menu.open || foreground || jobs.some(active)))
        timer = setTimeout(refresh, retry || !jobs.some(active) ? 1600 : foreground || menu.open ? 300 : 850);
    }
  }
  async function change(action, ids) {
    try {
      if (ids.length) await api("/api/imports/" + action, {ids});
      await refresh();
    } catch (error) {
      if (foreground) {
        foreground.dialog.querySelector("#cancelImport").disabled = false;
        foreground.dialog.querySelector("[role=status]").textContent = error.message;
      } else notify(error.message);
    }
  }

  async function add(files, mode = "open", single = false) {
    if (!files.length) return;
    if (sending) return notify("正在读取文件，请稍后再添加。");
    const supported = mode === "convert" ? /\.pptx?$/i : /\.(pptx?|htmlppt|html)$/i;
    const valid = files.filter(f => supported.test(f.name));
    if (!valid.length) return notify(mode === "convert" ? "请选择 PPT 或 PPTX 文件。" : "支持打开 PPT、PPTX、HTMLPPT 和 HTML 文件。");
    if (valid.length > 200) return notify("请分批添加，每次最多 200 份文件。");
    if (!single) show();
    if (files.length !== valid.length) warning("已跳过 " + (files.length - valid.length) + " 份不支持的文件。");
    const batch = sending = {count: valid.length};
    const panel = single ? progress(valid[0].name) : null;
    if (!single) list.scrollTop = 0;
    render();
    try {
      // The desktop signs the user's selection. Browsers send bounded file slices
      // in one request, never base64 or an arbitrarily supplied filesystem path.
      const opening = single && mode === "open";
      const selected = desktop && window.chrome.webview.postMessageWithAdditionalObjects
        ? originalFilePaths(valid, true, opening) : null;
      const native = selected && await (opening && window.keyeWindowRouting ? selected : selected.catch(() => null));
      if (native?.focused) {
        if (panel === foreground) leaveProgress();
        return;
      }
      const signed = native?.grants?.length === valid.length && native.grants.every(Boolean);
      const items = valid.map((file, i) => signed
        ? {name:file.name, path:native.paths[i], grant:native.grants[i]}
        : {name:file.name, size:file.size});
      if (batch.cancelled) {
        if (panel === foreground) leaveProgress();
        return;
      }
      const manifest = JSON.stringify({mode, files:items, desktop}) + "\n";
      const body = new Blob(signed ? [manifest] : [manifest, ...valid]);
      const {ids} = await api("/api/imports", body);
      if (panel) panel.id = ids[0];
      if (batch.cancelled) await change("cancel", ids);
    } catch (error) {
      if (panel === foreground) leaveProgress();
      notify(error.message);
    } finally {
      sending = false;
      refresh();
    }
  }

  function dropped(data) {
    if (Array.from(data.items || []).some(item => item.webkitGetAsEntry?.()?.isDirectory)) {
      notify("不支持文件夹，请选择文件后重新拖入。");
      return null;
    }
    return Array.from(data.files);
  }
  for (const type of ["dragenter", "dragover", "drop"]) menu.addEventListener(type, event => {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = sending ? "none" : "copy";
    menu.classList.toggle("dragging", type !== "drop" && !sending);
    if (type === "drop") {
      const files = dropped(event.dataTransfer);
      if (files) add(files);
    }
  });
  menu.addEventListener("dragleave", event => {
    if (!menu.contains(event.relatedTarget)) menu.classList.remove("dragging");
  });
  menu.onclose = () => menu.classList.remove("dragging");
  menu.oncancel = e => { e.preventDefault(); hide(); };
  find(".import-close").onclick = find("#backgroundImports").onclick = hide;
  find("#cancelImports").onclick = () => {
    if (sending) sending.cancelled = true;
    change("cancel", jobs.filter(cancellable).map(j => j.id));
  };
  find("#clearImports").onclick = () => {
    if (jobs.some(j => j.result?.download) && !confirm("清除后将无法再下载这些转换结果。确定清除吗？")) return;
    change("clear", jobs.filter(j => !active(j)).map(j => j.id));
  };
  for (const [button, picker, mode] of [["#batchImport","#batchInput","open"], ["#convertOnly","#convertInput","convert"]]) {
    find(button).onclick = () => find(picker).click();
    find(picker).onchange = e => {
      const files = Array.from(e.target.files);
      e.target.value = "";
      add(files, mode);
    };
  }
  function start(handlers) {
    Object.assign(callbacks, handlers);
    trigger.onclick = show;
    const url = new URL(location.href);
    const id = url.searchParams.get("import");
    if (id === "batch" || /^[0-9a-f]{32}$/.test(id)) {
      url.searchParams.delete("import");
      history.replaceState(null, "", url);
      if (id === "batch") menu.showModal();
      else progress("正在读取文件…", id);
    }
    refresh();
    window.addEventListener("pageshow", e => { if (e.persisted) refresh(); });
  }
  async function canExit() {
    if (sending || jobs.some(active)) {
      if (!sending && !(await api("/api/imports").catch(() => jobs)).some(active)) return true;
      const dialog = document.createElement("dialog");
      dialog.id = "importExit";
      dialog.className = "ppt-progress";
      dialog.setAttribute("aria-labelledby", "importExitTitle");
      dialog.innerHTML = '<h2 id="importExitTitle"></h2><p></p>' +
        '<form method="dialog" class="ppt-actions"><button value="exit"></button>' +
        '<button value="keep" class="import-primary" autofocus></button></form>';
      updateExit(dialog, true);
      document.body.append(dialog);
      return new Promise(resolve => {
        dialog.onclose = () => {
          dialog.remove();
          resolve(dialog.returnValue === "exit");
        };
        dialog.showModal();
        refresh();  // The last file may have finished during the exit check.
      });
    }
    return true;
  }
  return {start, add, show, dropped, canExit};
})();
