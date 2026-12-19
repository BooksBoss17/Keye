"use strict";
(() => {
  const el = id => document.getElementById(id);
  const dialog = el("problemDialog"), form = el("problemForm");
  const text = el("problemText"), submit = el("problemSubmit"), error = el("problemError");
  const details = el("problemSteps"), done = el("problemDone");
  const version = document.querySelector('[data-page="about"]').dataset.scope.match(/\d+\.\d+\.\d+/)[0];
  el("problemVersion").textContent = "可页 " + version;
  const prompts = {
    bug: ["你遇到了什么问题？", text.placeholder],
    idea: ["你希望怎样改进？", "例如，希望在搜索幻灯片时，也能按页标题查找。"],
    other: ["你想告诉我们什么？", "请描述你在使用可页时的体验或疑问。"],
  };
  let pending = false, lastAttempt = null;
  function refresh() {
    const kind = form.elements.kind.value;
    const [label, example] = prompts[kind];
    el("problemPrompt").textContent = label;
    text.placeholder = example;
    details.hidden = kind !== "bug";
    el("problemCount").textContent = text.value.length + " / 2000";
    submit.disabled = pending || !text.value.trim();
    submit.textContent = pending ? "正在提交…" : lastAttempt && !error.hidden ? "重试提交" : "提交反馈";
    for (const field of form.querySelectorAll("input,textarea")) field.disabled = pending;
    renderFiles();
    el("problemCancel").textContent = pending ? "后台发送" : "取消";
    form.setAttribute("aria-busy", String(pending));
  }
  el("reportProblem").onclick = () => {
    refresh();
    dialog.showModal();
    if (!done.hidden) el("finishProblem").focus();
    else if (!pending) text.focus();
  };
  el("problemClose").onclick = el("problemCancel").onclick = el("finishProblem").onclick = () => dialog.close();
  dialog.addEventListener("close", () => {
    if (!done.hidden) {
      done.hidden = true;
      form.hidden = false;
      el("problemNumber").textContent = "";
      el("copyProblem").textContent = "复制";
    }
  });
  const picker=el("problemFile"), attach=el("attachProblem"), fileList=el("problemFileList");
  const extensions=new Set(picker.accept.split(","));
  const files=[], maxSize=100*1024*1024, upload=el("problemUpload");
  let revision=0;
  const bytes=()=>files.reduce((n,file)=>n+file.size,0);
  const fileSize=n=>n>=1048576 ? (n/1048576).toFixed(1)+" MB" : Math.max(1,Math.ceil(n/1024))+" KB";
  function fileError(message) {
    const field=el("problemFileError");
    field.textContent=message;
    field.hidden=!message;
  }
  function renderFiles() {
    fileList.hidden=files.length===0;
    attach.disabled=pending || files.length>=3;
    el("problemFileTip").textContent=files.length ?
      files.length+" / 3 个，已选 "+fileSize(bytes())+"，合计上限 100 MB" :
      "可拖入文件或粘贴截图，最多 3 个，共 100 MB";
    fileList.replaceChildren(...files.map((file,index)=>{
      const item=document.createElement("li"),name=document.createElement("span");
      const size=document.createElement("small"),remove=document.createElement("button");
      name.textContent=file.name; name.title=file.name;
      size.textContent=fileSize(file.size);
      remove.type="button"; remove.textContent="×"; remove.disabled=pending;
      remove.setAttribute("aria-label","移除 "+file.name);
      remove.onclick=()=>{
        if(pending)return;
        files.splice(index,1);
        revision++; fileError(""); error.hidden=true; refresh();
        if(!attach.disabled)attach.focus();
      };
      item.append(name,size,remove);
      return item;
    }));
  }
  function addFiles(list) {
    if (pending || !done.hidden) return;
    let warning="";
    for(const file of list){
      if(files.length>=3){warning="最多添加 3 个附件，超出的文件未添加。";break}
      if(!file.name.includes(".") || !extensions.has(file.name.slice(file.name.lastIndexOf(".")).toLowerCase())){
        warning="未添加不支持的文件。可选图片、PDF、PPT、HTMLPPT、HTML、文本、日志和录屏。";continue
      }
      if(file.name.length>180 || /[\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(file.name)){
        warning="有文件名过长或包含特殊字符，请改名后重试。";continue
      }
      if(!file.size || file.size+bytes()>maxSize){warning="空文件或合计超过 100 MB 的附件未添加。";continue}
      if(files.some(f=>f.name===file.name&&f.size===file.size&&f.lastModified===file.lastModified)){
        warning="已添加过这个文件。";continue
      }
      files.push(file);revision++;
    }
    fileError(warning);
    error.hidden=true; refresh();
  }
  attach.onclick=()=>picker.click();
  picker.onchange=()=>{addFiles([...picker.files]);picker.value=""};
  dialog.addEventListener("paste",e=>{
    const photos=[...(e.clipboardData?.files||[])].filter(f=>f.type.startsWith("image/"));
    if(photos.length){e.preventDefault();addFiles(photos)}
  });
  for(const name of ["dragenter","dragover","dragleave","drop"])dialog.addEventListener(name,e=>{
    if(!e.dataTransfer?.types.includes("Files"))return;
    e.preventDefault();e.stopPropagation();
    const available=!pending&&done.hidden;
    e.dataTransfer.dropEffect=available?"copy":"none";
    if(name==="drop"||name==="dragleave")dialog.classList.remove("dragging");
    else if(available)dialog.classList.add("dragging");
    if(name==="drop"&&available)addFiles([...e.dataTransfer.files]);
  });
  function transmit(body) {
    return new Promise((resolve,reject)=>{
      const request=new XMLHttpRequest();
      const header=new TextEncoder().encode(JSON.stringify({...body,files:files.map(f=>({name:f.name,size:f.size}))}));
      request.open("POST","/api/home/report");
      request.setRequestHeader("Content-Type","application/octet-stream");
      request.setRequestHeader("X-Keye-Meta",String(header.length));
      request.timeout=600000;
      upload.hidden=false;
      upload.textContent="正在发送附件…";
      request.upload.onprogress=e=>{
        if(e.lengthComputable)upload.textContent=e.loaded<e.total ?
          "正在发送附件　"+Math.floor(e.loaded*100/e.total)+"%" : "正在等待服务器确认…";
      };
      request.onload=()=>{
        if(request.status!==200)return reject({status:request.status});
        try{resolve(JSON.parse(request.responseText))}catch{reject({})}
      };
      request.onerror=request.ontimeout=request.onabort=()=>reject({});
      request.send(new Blob([header,...files],{type:"application/octet-stream"}));
    });
  }
  form.oninput = e => { if(e.target===picker)return; error.hidden = true; refresh(); };
  form.onsubmit = async event => {
    event.preventDefault();
    if (pending || !text.value.trim()) return;
    const kind = form.elements.kind.value;
    const fields = {kind, description:text.value.trim(), steps:kind === "bug" ? form.elements.steps.value.trim() : "", version};
    const key = JSON.stringify([fields,revision]);
    if (lastAttempt?.key !== key) lastAttempt = {key, id:crypto.randomUUID()};
    const id = lastAttempt.id;
    pending = true;
    error.hidden = true;
    refresh();
    const controller = new AbortController();
    const timer = files.length ? null : setTimeout(() => controller.abort(), 18000);
    try {
      const result = files.length ? await transmit({...fields,id}) : await api("/api/home/report", {...fields, id}, {signal:controller.signal});
      if (!/^KY-[A-F0-9]{12}$/.test(result.ticket)) throw Error();
      el("problemNumber").textContent = result.ticket;
      lastAttempt = null;
      files.length=0; revision++; fileError(""); form.reset();
      details.open = false;
      form.hidden = true;
      done.hidden = false;
      if (dialog.open) el("finishProblem").focus();
      else showNotice("反馈已收到，编号 " + result.ticket);
    } catch (err) {
      error.textContent = err.status === 429 ? "提交较频繁，请稍后重试。内容已保留。" :
        err.status === 422 ? "附件未送达，请检查附件格式与大小。" :
        err.status === 400 ? "请检查填写内容，删除可能包含的密钥或无效字符后重试。" :
        "暂时无法确认送达，内容已保留。请检查网络后重试，不会重复提交。";
      error.hidden = false;
      if (dialog.open) error.scrollIntoView({block:"nearest"});
      else showNotice("反馈未确认送达，请重新打开「反馈问题」重试。");
    } finally {
      upload.hidden=true; clearTimeout(timer);
      pending = false;
      refresh();
    }
  };
  el("copyProblem").onclick = async () => {
    try { await navigator.clipboard.writeText(el("problemNumber").textContent); el("copyProblem").textContent = "已复制"; }
    catch { const range = document.createRange(); range.selectNodeContents(el("problemNumber")); getSelection().removeAllRanges(); getSelection().addRange(range); el("copyProblem").textContent = "按 Ctrl+C"; }
  };
})();
