"use strict";
// Shared modal layout; each host supplies only its own categories and controls.
const SettingsScreen = (() => {
  const glyphs = {
    library:"M3 4h4v16H3zm7 0h3v16h-3zm5 2 4-1 3 14-4 1z",
    cache:"M4 6c0-4 16-4 16 0s-16 4-16 0Zm0 0v12c0 4 16 4 16 0V6M4 12c0 4 16 4 16 0",
    about:"M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm0 9v6m0-10v.3",
    format:"M14 2H5v20h14V7l-5-5Zm0 0v5h5M10 10v8l6-4Z",
    canvas:"M3 4h18v16H3zM7 4v16m0-4h14",
    animation:"M3 5h18v14H3zM10 9l5 3-5 3z",
    versions:"M3 11a9 9 0 1 1 2 7M3 4v7h7m3-4v6l4 2",
    agent:"M4 4h16v12H9l-5 4zM8 9h8m-8 3h5",
    resources:"m12 2 9 5-9 5-9-5 9-5Zm-9 5v10l9 5 9-5V7M12 12v10M7.5 4.5l9 5",
    keys:"M2 6h20v13H2zM6 10h1m3 0h1m3 0h1m3 0h.2M7 15h10",
  };
  function create(dialog, title, onSelect) {
    const el=(tag,cls,text)=>{const n=document.createElement(tag);n.className=cls;if(text)n.textContent=text;return n;};
    const sidebar=el("aside","prefs-sidebar"),nav=el("div","prefs-nav"),main=el("div","prefs-main");
    nav.setAttribute("role","tablist");nav.setAttribute("aria-orientation","vertical");nav.setAttribute("aria-label",title+"分类");
    sidebar.append(el("div","prefs-title",title),nav);
    const close=el("button","prefs-close","×");close.type="button";close.setAttribute("aria-label","关闭"+title);
    close.onclick=()=>dialog.close();
    const entries=[...dialog.querySelectorAll(":scope > [data-page]")].map(pane=>{
      const key=pane.dataset.page, label=pane.dataset.title, tab=el("button","prefs-tab");
      tab.type="button";tab.id=dialog.id+"-tab-"+key;pane.id=dialog.id+"-page-"+key;
      tab.setAttribute("role","tab"); tab.setAttribute("aria-controls",pane.id);
      if (pane.dataset.navLabel) tab.setAttribute("aria-label", label);
      pane.setAttribute("role","tabpanel");pane.setAttribute("aria-labelledby",tab.id);pane.tabIndex=0;
      const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
      svg.setAttribute("viewBox","0 0 24 24");svg.setAttribute("aria-hidden","true");
      const path=document.createElementNS(svg.namespaceURI,"path");path.setAttribute("d",glyphs[key]);svg.append(path);
      tab.append(svg,document.createTextNode(pane.dataset.navLabel || label));nav.append(tab);
      const head=el("div","prefs-page-heading");head.append(el("h2","",label));
      if(pane.dataset.scope)head.append(el("span","prefs-scope",pane.dataset.scope));
      pane.prepend(head);main.append(pane);return {key,tab,pane,head};
    });
    dialog.replaceChildren(sidebar,main);dialog.setAttribute("aria-label",title);
    const playback = dialog.querySelector('[data-page="animation"]');
    const loadToolbar = playback && toolbarPreference(playback);
    const library = dialog.querySelector(".resource-browser");
    const gallery = library && KeyeResourceGallery.create(library);
    if (gallery) dialog.addEventListener("close", gallery.stop);
    function select(key){
      for(const entry of entries){
        const active=entry.key===key;
        entry.tab.tabIndex=active?0:-1;entry.tab.setAttribute("aria-selected",String(active));entry.pane.hidden=!active;
        // Keep the single close button inside the scrollport, out of the scrollbar gutter.
        if (active) entry.head.append(close);
      }
      if (key==="resources") gallery?.browse();
      else gallery?.stop();
      if (key==="animation") loadToolbar?.();
      main.scrollTop=0;onSelect?.(key);
    }
    entries.forEach(({key,tab},index)=>{
      tab.onclick=()=>select(key);
      tab.onkeydown=e=>{
        const n=entries.length;
        const next={ArrowDown:(index+1)%n,ArrowUp:(index+n-1)%n,Home:0,End:n-1}[e.key];
        if(next===undefined)return;
        e.preventDefault();e.stopPropagation();select(entries[next].key);entries[next].tab.focus();
      };
    });
    return {open(key=entries[0].key){
      if(!dialog.open)dialog.showModal();
      select(key);entries.find(e=>e.key===key).tab.focus();
    }};
  }
  // Wait for a selection just made in this window, even if the dialog was closed immediately.
  let toolbarWrite;
  async function darkToolbar() {
    if (toolbarWrite) await toolbarWrite;
    return (await api("/api/workspace-options")).darkToolbar === true;
  }
  function toolbarPreference(root) {
    root.insertAdjacentHTML("beforeend", `
      <h3>放映工具栏</h3>
      <div class="prefs-card">
        <label class="prefs-row">工具栏颜色
          <select id="prefToolbarColor" disabled aria-describedby="toolbarColorHint">
            <option value="white">白色</option>
            <option value="black">黑色</option>
          </select>
        </label>
      </div>
      <p class="prefs-note" id="toolbarColorHint">底部工具栏、两侧翻步键和黑板键使用同一配色，背景透明度为 50%。下次放映生效。</p>
      <p id="toolbarColorStatus" role="status"></p>`);
    const select = root.querySelector("#prefToolbarColor"), status = root.querySelector("#toolbarColorStatus");
    let current = "white", generation = 0;
    async function sync(save) {
      if (toolbarWrite) return;
      const ticket = ++generation;
      select.disabled = true;
      status.textContent = "";
      try {
        if (save) toolbarWrite = api("/api/workspace-options", {darkToolbar:select.value === "black"});
        const dark = save ? (await toolbarWrite).darkToolbar : await darkToolbar();
        if (ticket !== generation) return;
        select.value = current = dark ? "black" : "white";
        select.disabled = false;
      } catch (error) {
        if (ticket !== generation) return;
        select.value = current;
        select.disabled = !save;
        status.textContent = error.message;
      } finally {
        if (save) toolbarWrite = null;
      }
    }
    select.onchange = () => sync(true);
    return () => sync(false);
  }
  // Both settings windows edit the same database record. Keep unsent input while switching categories.
  function retention(root) {
    root.innerHTML = `<h3>版本保留 <button type="button" class="rollback-help" aria-label="版本保留说明" aria-describedby="prefVersionHelp">?</button><span id="prefVersionHelp" class="rollback-tip">保存不同内容时保留小版本。静置达到设定时长后，最后保存的版本成为大版本，之前的小版本会清理。初始版本和回档前的原版会保留。</span></h3>
      <form class="prefs-card">
        <label class="prefs-row">每段保留小版本数<input id="prefVersionCount" name="count" type="number" required min="1" max="100" step="1"></label>
        <label class="prefs-row">成为大版本的静置时间（小时）<input id="prefMajorHours" name="hours" type="number" required min="0.01" max="8760" step="any"></label>
        <div class="prefs-row"><button class="prefs-action primary" id="prefVersionApply" type="submit">应用到所有幻灯片</button></div>
      </form>
      <p class="prefs-note">规则适用于本机库中已有和新建的幻灯片。大版本长期保留。可在历史版本中预览，确认回档后才会替换当前内容。</p>
      <p role="status"></p>`;
    const form=root.querySelector("form"), count=form.elements.namedItem("count"), hours=form.elements.namedItem("hours"), status=root.querySelector("[role=status]");
    let generation=0, loaded=false, previous=null;
    function disable(value){for(const c of form.elements)c.disabled=value;}
    function reset(){
      generation++; loaded=false; previous=null;
      count.value=""; hours.value=""; status.textContent=""; disable(true);
    }
    async function load(){
      if(loaded)return;
      const token=generation; loaded=true; status.textContent="正在读取全库规则…";
      try {
        const rules=await api("/api/library-retention");
        if(token!==generation)return;
        previous=rules;count.value=rules.count;hours.value=rules.hours;disable(false);status.textContent="";
      } catch(error){if(token===generation){loaded=false;status.textContent=error.message;}}
    }
    form.onsubmit=async event=>{
      event.preventDefault();
      if(!previous||!form.reportValidity())return;
      const token=generation, changes={count:count.valueAsNumber,hours:hours.valueAsNumber,expected:previous};
      disable(true);
      try {
        const rules=await api("/api/library-retention",changes);
        if(token===generation){previous=rules;status.textContent="已应用到所有幻灯片";}
      } catch(error){if(token===generation)status.textContent=error.message;}
      finally{if(token===generation)disable(false);}
    };
    reset();
    return {load,reset};
  }
  function selectionPreference(root, onUpdate) {
    root.innerHTML = `
      <h3>发送设置</h3>
      <div class="prefs-card">
        <label class="prefs-row">发送时附带选中图层
          <input id="prefSendSelection" name="sendSelection" type="checkbox" aria-describedby="selectionHint" checked disabled />
        </label>
        <label class="prefs-row">长按回车取消发送
          <input id="prefHoldEnter" name="holdEnterToCancel" type="checkbox" aria-describedby="holdEnterHint" checked disabled />
        </label>
        <label class="prefs-row">切页后恢复自适应
          <input id="prefResetScope" name="resetScopeOnPageChange" type="checkbox" aria-describedby="resetScopeHint" checked disabled />
        </label>
      </div>
      <p class="prefs-note" id="holdEnterHint">开启后，短按回车松开即发送，按住满 0.7 秒取消发送并保留草稿。Ctrl+Enter 换行。</p>
      <p class="prefs-note" id="resetScopeHint">选了「仅当前页」或「全部幻灯片」后，切页时自动回到「自适应」。关闭后保留所选范围。</p>
      <p class="prefs-note" id="selectionHint">附带图层可帮助 Agent 或模型定位修改对象。以上设置适用于本机所有幻灯片。</p>
      <h3>Agent 编辑</h3>
      <div class="prefs-card">
        <label class="prefs-row">显示 Agent 编辑过程
          <input id="prefShowAgentEdits" name="showAgentEdits" type="checkbox" checked disabled aria-describedby="agentVisualHint" />
        </label>
        <label class="prefs-row">允许打断 Agent 编辑
          <input id="prefAllowAgentInterrupt" name="allowAgentInterrupt" type="checkbox" checked disabled aria-describedby="agentCancelHint" />
        </label>
        <label class="prefs-row">自动跟随 Agent 切页
          <input id="prefFollowAgentEdits" name="followAgentEdits" type="checkbox" disabled aria-describedby="agentVisualHint" />
        </label>
      </div>
      <p class="prefs-note" id="agentVisualHint">显示编辑目标与蓝色呼吸光。开启跟随后会切到正在编辑的页面，手动切页或编辑时暂停跟随。</p>
      <p class="prefs-note" id="agentCancelHint">默认连接客户端聊天。此设置只控制任务打断，不改变连接方式。打断会保留已写入的修改，必要时请在客户端停止后回到可页确认。</p>
      <p role="status"></p>`;
    const inputs = [...root.querySelectorAll("input")];
    const status = root.querySelector('[role="status"]');
    let saving = false, generation = 0;
    async function sync(input) {
      if (saving) return;
      const ticket = ++generation;
      saving = !!input;
      for (const box of inputs) box.disabled = true;
      status.textContent = "";
      try {
        const options = await api("/api/workspace-options", input ? {[input.name]: input.checked} : undefined);
        if (ticket !== generation) return;
        for (const box of inputs) {
          box.checked = options[box.name];
          box.disabled = false;
        }
        onUpdate?.(options);
      } catch (error) {
        if (ticket !== generation) return;
        if (input) {
          input.checked = !input.checked;
          for (const box of inputs) box.disabled = false;
        }
        status.textContent = error.message;
      } finally {
        if (ticket === generation) saving = false;
      }
    }
    for (const box of inputs) box.onchange = () => sync(box);
    return () => sync();
  }
  return {create,retention,selectionPreference,darkToolbar};
})();
