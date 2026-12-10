"use strict";
const ModelProfiles = (() => {
  const endpoint = "/api/model-profiles";
  const presets = new Map([
    ["deepseek", {name:"DeepSeek", endpoint:"https://api.deepseek.com", model:"deepseek-flash"}],
    ["qwen", {name:"阿里云百炼（北京）", endpoint:"https://dashscope.aliyuncs.com/compatible-mode/v1", model:"qwen3-vl-plus"}],
    ["openai", {name:"OpenAI", endpoint:"https://api.openai.com/v1", model:"gpt-4.1-mini"}],
    ["gemini", {name:"Google Gemini", endpoint:"https://generativelanguage.googleapis.com/v1beta/openai", model:"gemini-3.8-flash"}],
  ]);
  const list = () => api(endpoint);
  function option(parent, label, value) { parent.append(new Option(label,value)); }
  function readyPicker(select, rows, previous) {
    select.replaceChildren();
    const available = rows.filter(r=>r.verified);
    if (!available.length) option(select,"请先配置 API 并测试模型","");
    for (const r of available) option(select,r.name+" · "+r.model,r.id);
    if (available.some(r=>r.id===previous)) select.value=previous;
    return () => available.find(r=>r.id===select.value);
  }
  async function manage() {
    const dialog=document.createElement("dialog");
    dialog.className="model-manager";dialog.setAttribute("aria-label","配置 API");
    dialog.innerHTML=`<header><h2>配置 API</h2><button type="button" aria-label="关闭 API 配置">×</button></header>
      <section><label>选择配置或服务商预设<select name="profile"></select></label>
      <form><label>显示名称<input name="name" required maxlength="256" placeholder="如：本地视觉模型"></label>
      <label>API 地址<input name="endpoint" required type="url" placeholder="http://127.0.0.1:8081/v1"></label>
      <label>API 密钥（可选）<input name="key" type="password" autocomplete="off"></label>
      <label class="model-clear" hidden><input name="clear" type="checkbox">清除已保存的密钥</label>
      <div class="model-heading"><label for="profileModelId">模型 ID</label><button type="button" data-op="discover">获取可用模型</button></div>
      <input name="model" id="profileModelId" required maxlength="256" placeholder="填写服务端模型 ID">
      <select name="catalog" aria-label="可用模型" hidden></select>
      <p class="model-note">OpenAI Chat Completions · 文本和图片输入</p>
      <details><summary>调用参数</summary>
      <label>推理等级<select name="effort"></select></label>
      <label>最大输出 token 数<input name="output" type="number" min="1" max="2000000" step="1" placeholder="使用模型默认值"></label>
      <label>临时服务错误<select name="retry"><option value="yes">重试一次</option><option value="no">直接返回错误</option></select></label>
      </details><footer><button type="button" data-op="delete">删除配置</button><span></span>
      <button type="submit">保存配置</button><button type="button" data-op="test">测试识图</button></footer></form>
      <p role="status" aria-live="polite"></p></section>`;
    const form=dialog.querySelector("form"), fields=form.elements, select=dialog.querySelector('[name="profile"]');
    const get=name=>fields.namedItem(name), op=name=>dialog.querySelector('[data-op="'+name+'"]');
    const status=dialog.querySelector('[role="status"]');
    for(const value of ["","none","minimal","low","medium","high","xhigh","max"])option(get("effort"),value||"使用模型默认值",value);
    let rows=[], current=null, busy=true, dirty=false;
    function controls(){
      for(const el of fields) el.disabled=busy;
      select.disabled=busy;
      op("test").disabled=busy||!current||dirty;op("delete").disabled=busy||!current;
    }
    function populate(id){
      current=rows.find(r=>r.id===id);
      const preset=presets.get(id), values=current||preset;
      select.value=values?id:"";
      for(const field of ["name","endpoint","model","effort","output"])get(field).value=values?.[field]??"";
      get("retry").value=current?.retry===false?"no":"yes";
      get("key").value="";get("key").placeholder=current?.hasKey?"已保存，留空可沿用":"本地服务可留空";
      get("clear").checked=false;get("clear").parentElement.hidden=!current?.hasKey;
      get("catalog").hidden=true;get("catalog").replaceChildren();
      dirty=false;
      if(current)status.textContent=current.verified?"已通过识图测试，可在幻灯片中使用。":"请点击「测试识图」验证此模型。";
      else status.textContent=preset?"已填入服务商地址和模型 ID。填写密钥后可保存并测试识图。":"可选择服务商预设，也可填写自定义接口。";
      controls();
    }
    async function reload(id){
      rows=await list();select.replaceChildren();
      if(rows.length){
        const saved=document.createElement("optgroup");saved.label="已保存的配置";
        for(const r of rows)option(saved,r.name+" · "+r.model+(r.verified?"（已通过）":"（待测试）"),r.id);
        select.append(saved);
      }
      const group=document.createElement("optgroup");group.label="从服务商预设新建";
      for(const [value,preset] of presets)option(group,preset.name,value);
      select.append(group);option(select,"＋ 自定义配置","");
      populate(id===undefined?rows[0]?.id:id);
    }
    function update(){dirty=true;status.textContent="保存更改后可测试识图。";controls();}
    form.oninput=update;
    get("catalog").onchange=()=>{get("model").value=get("catalog").value;update();};
    select.onchange=()=>populate(select.value);
    async function run(action){
      if(busy)return;
      if(action==="save"&&!form.reportValidity())return;
      if(action==="discover"&&!get("endpoint").reportValidity())return;
      if(action==="delete"&&!confirm("删除模型配置「"+current.name+"」？"))return;
      const identity=current?{id:current.id,revision:current.revision}:{};
      const data={action,...identity};
      if(action==="save"||action==="discover"){
        data.endpoint=get("endpoint").value;
        if(get("key").value||get("clear").checked)data.key=get("key").value;
      }
      if(action==="save")Object.assign(data,{name:get("name").value,model:get("model").value,
        effort:get("effort").value,output:get("output").value?get("output").valueAsNumber:null,retry:get("retry").value==="yes"});
      busy=true;controls();status.textContent=action==="test"?"正在发送测试图并核对识别结果…":"正在处理…";
      try{
        const result=await api(endpoint,data);
        if(action==="discover"){
          const catalog=get("catalog");catalog.replaceChildren();option(catalog,"选择可用模型","");
          for(const name of result.models)option(catalog,name,name);
          catalog.hidden=!result.models.length;status.textContent=result.models.length?"已获取模型目录。":"目录为空，可手动填写模型 ID。";
        }else{
          await reload(action==="delete"?"":result.id||identity.id);
        }
      }catch(error){
        if(action==="test"||error.status===409)await reload(identity.id).catch(()=>{});
        status.textContent=error.message;
      }finally{busy=false;controls();}
    }
    form.onsubmit=e=>{e.preventDefault();run("save");};
    for(const name of ["test","discover","delete"])op(name).onclick=()=>run(name);
    dialog.querySelector("header button").onclick=()=>dialog.close();
    document.body.append(dialog);dialog.showModal();
    const closed=new Promise(resolve=>dialog.addEventListener("close",()=>{dialog.remove();resolve();},{once:true}));
    controls();
    try{await reload();}catch(error){status.textContent=error.message;}
    finally{busy=false;controls();}
    return closed;
  }

  function creation(container) {
    container.innerHTML=`<label>连接方式<select name="connection"><option value="direct">直接进入</option><option value="agent">连接 Agent</option><option value="api">连接 API</option></select></label>
      <div class="create-api" hidden><label>API 模型<select name="verifiedModel"></select></label>
      <button type="button">配置 API</button><span role="status"></span></div>`;
    const mode=container.querySelector('[name="connection"]'),pane=container.querySelector(".create-api"),
          select=pane.querySelector("select"),note=pane.querySelector("[role=status]");
    let chosen=()=>null, ticket=0;
    async function refresh(){
      const n=++ticket;chosen=()=>null;pane.hidden=mode.value!=="api";
      if(pane.hidden)return;
      select.disabled=true;note.textContent="";
      try{const rows=await list();if(n===ticket)chosen=readyPicker(select,rows,select.value);}
      catch(error){if(n===ticket)note.textContent=error.message;}
      finally{if(n===ticket)select.disabled=false;}
    }
    mode.onchange=refresh;pane.querySelector("button").onclick=async()=>{await manage();await refresh();};
    return {reset(){mode.value="direct";refresh();},choice(){
      if(mode.value==="api"&&!chosen()){note.textContent="请先选择通过识图测试的模型。";return null;}
      const r=chosen();return {mode:mode.value,profile:r?{id:r.id,revision:r.revision}:null};
    }};
  }
  return {manage,creation,readyPicker,list};
})();
