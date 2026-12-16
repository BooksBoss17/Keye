"use strict";
// A single list of wire values backs the slider and its exact-value menu.
// The empty option means "omit the parameter" and has no position on the scale.
function effortSlider(menu, label, compact=false) {
  const root=document.createElement("div");
  root.className="effort-control";
  root.innerHTML=`
    <div class="effort-scale">
      <div class="effort-track" aria-hidden="true">
        <div class="effort-fill"></div>
        <div class="effort-sky"><i></i><i></i></div>
        <div class="effort-marks"></div>
      </div>
      <div class="effort-travel" aria-hidden="true"><div class="effort-knob">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.15" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 12C9.7 8.8 8 6.8 5.6 6.8a5.2 5.2 0 0 0 0 10.4c4.7 0 8.1-10.4 12.8-10.4a5.2 5.2 0 0 1 0 10.4c-2.4 0-4.1-2-6.4-5.2z"/>
        </svg>
      </div></div>
      <input type="range" min="0" step="1">
    </div>
    <div class="effort-value"><span aria-hidden="true"></span></div>`;
  const scale=root.querySelector(".effort-scale"), range=scale.querySelector("input");
  const marks=scale.querySelector(".effort-marks"), value=root.querySelector(".effort-value");
  range.id=menu.id+"Range";
  range.setAttribute("aria-label",label);
  menu.before(root);
  value.append(menu);
  menu.setAttribute("aria-label",label+"档位");
  const knob=scale.querySelector(".effort-knob");
  const percent=(index,count)=>count<=1?"50%":100*index/(count-1)+"%";
  let drag=null;
  function position(index){
    scale.style.setProperty("--position",percent(index,marks.childElementCount));
  }
  function paint(){
    const count=marks.childElementCount, index=menu.selectedIndex-1;
    const title=menu.selectedOptions[0]?.textContent||"模型默认";
    const full=count>1 && index===count-1;
    root.classList.toggle("at-limit",full);
    root.classList.toggle("is-default",index<0);
    range.value=String(Math.max(0,index));
    range.setAttribute("aria-valuetext",title);
    range.title=label+" · "+title;
    value.firstElementChild.textContent=compact?(title==="模型默认"?"默认":title.split(" · ")[0]):title;
    menu.title=title+" · 点选档位或恢复模型默认";
    if(!drag)position(Math.max(0,index));
    for(let i=0;i<count;i++)marks.children[i].classList.toggle("lit",i<index);
  }
  function refresh(){
    release();
    const count=Math.max(0,menu.options.length-1);
    root.classList.toggle("no-levels",!count);
    range.max=String(Math.max(0,count-1));
    marks.replaceChildren();
    marks.style.setProperty("--dot",count>16?"2px":count>8?"3px":"4px");
    marks.style.setProperty("--spacing",60/Math.max(1,count-1)+"%");
    for(let i=0;i<count;i++){
      const mark=document.createElement("i");
      mark.style.left=percent(i,count);
      marks.append(mark);
    }
    paint();
    sync();
  }
  function sync(){
    range.disabled=menu.disabled||menu.options.length<2;
    if(range.disabled)release();
  }
  function choose(index){
    if(range.disabled || menu.selectedIndex===index+1)return;
    menu.selectedIndex=index+1;
    menu.dispatchEvent(new Event("change",{bubbles:true}));
  }
  // The thumb can travel between marks, but only a snap changes the wire value.
  // Keep geometry fixed for this gesture; the press animation never changes the hit area.
  function move(e){
    if(!drag || drag.id!==e.pointerId)return;
    const d=drag;
    const x=Math.min(d.last,Math.max(0,(e.clientX-d.left)/d.pitch));
    const near=Math.round(x), delta=x-near, distance=Math.abs(delta);
    const radius=d.snap*(d.latched===near?1.25:1);
    d.moved ||= Math.abs(e.clientX-d.start)>Math.min(3,d.pitch*.25);
    if(distance<=radius){
      d.latched=near;
      choose(near);
      position(near);
    }else{
      // A fast pointer may cross a mark between two delivered samples.
      if(d.previous!=null){
        const crossed=x>d.previous?Math.floor(x):Math.ceil(x);
        if((x>d.previous && crossed>d.previous) || (x<d.previous && crossed<d.previous))
          choose(crossed);
      }
      d.latched=null;
      // Ease into the detent without introducing a time delay behind the pointer.
      const t=Math.min(1,(distance-d.snap)/(d.snap*1.25));
      position(near+delta*t*t*(3-2*t));
    }
    d.previous=x;
  }
  function release(e){
    if(!drag || (e && e.pointerId!==drag.id))return;
    const d=drag;
    if(e?.type==="pointerup"){
      move(e);
      // A plain track click still selects the nearest level.
      if(!d.moved || menu.selectedIndex===0)choose(Math.round(d.previous));
    }
    drag=null;
    if(range.hasPointerCapture(d.id))range.releasePointerCapture(d.id);
    scale.classList.remove("is-pressed");
    paint();
  }
  range.addEventListener("pointerdown",e=>{
    if(drag || !e.isPrimary || e.button!==0 || range.disabled)return;
    e.preventDefault();
    const rect=scale.getBoundingClientRect(), size=knob.offsetWidth;
    const last=marks.childElementCount-1;
    const pitch=last>0?Math.max(1,rect.width-size)/last:1;
    const left=rect.left+size/2;
    const offset=e.clientX-left-(menu.selectedIndex-1)*pitch;
    const grab=menu.selectedIndex>0 && Math.abs(offset)<Math.min(size/2,pitch*.34);
    scale.classList.add("pointer-focus");
    range.focus({preventScroll:true});
    range.setPointerCapture(e.pointerId);
    drag={id:e.pointerId,start:e.clientX,moved:false,last,pitch,left:left+(grab?offset:0),
          snap:Math.min(.18,(e.pointerType==="touch"?10:7)/pitch)};
    scale.classList.add("is-pressed");
    move(e);
  });
  range.addEventListener("pointermove",move);
  for(const type of ["pointerup","pointercancel","lostpointercapture"])
    range.addEventListener(type,release);
  window.addEventListener("blur",()=>release());
  range.addEventListener("blur",()=>{scale.classList.remove("pointer-focus");release();});
  menu.addEventListener("change",paint);
  range.addEventListener("input",event=>{
    event.stopPropagation();
    if(drag)range.value=String(Math.max(0,menu.selectedIndex-1));
    else choose(range.valueAsNumber);
  });
  range.addEventListener("change",event=>event.stopPropagation());
  // Assistive activation may arrive without a pointer gesture.
  range.addEventListener("click",e=>{if(!e.detail && !drag)choose(range.valueAsNumber);});
  range.addEventListener("keydown",e=>{
    if(drag && e.key==="Escape"){e.stopPropagation();release();return;}
    if(!["Home","End","ArrowDown","ArrowLeft","ArrowUp","ArrowRight","PageUp","PageDown"," "].includes(e.key))return;
    e.stopPropagation();
    release();
    scale.classList.remove("pointer-focus");
    if(e.key===" "||(!menu.value && e.key!=="End")){
      e.preventDefault();
      choose(range.valueAsNumber);
    }else if(range.max==="0" && e.key==="End")choose(0);
  });
  return {refresh,sync,release};
}

const ModelProfiles = (() => {
  const endpoint = "/api/model-profiles";
  const list = () => api(endpoint);
  function option(parent, label, value) { parent.append(new Option(label,value)); }
  function readyPicker(select, rows, previous) {
    select.replaceChildren();
    const available = rows.filter(r=>r.verified);
    if (!available.length) option(select,"请先配置 API 并测试模型","");
    for (const r of available) option(select,(r.engine==="native"?"内置 Agent · ":"")+r.name+" · "+r.model,r.id);
    if (available.some(r=>r.id===previous)) select.value=previous;
    return () => available.find(r=>r.id===select.value);
  }
  async function manage() {
    const presets=new Map();
    const dialog=document.createElement("dialog");
    dialog.className="model-manager";dialog.setAttribute("aria-label","配置 API");
    dialog.innerHTML=`<header><h2>配置 API</h2><button type="button" aria-label="关闭 API 配置">×</button></header>
      <section>
        <div class="profile-list" aria-label="已保存的模型"></div>
        <button class="add-profile" type="button" data-op="new">＋ 添加模型</button>
        <form hidden autocomplete="off">
          <div class="profile-body">
            <div class="profile-tabs" role="group" aria-label="配置方式">
              <button type="button" data-op="preset" aria-pressed="true">模型提供商</button>
              <button type="button" data-op="custom" aria-pressed="false">自定义模型 API</button>
            </div>
            <p class="model-note" id="routeHint"></p>
            <div class="provider-fields">
              <label>提供商<select name="provider"></select></label>
              <label>显示名称<input name="name" required maxlength="256" placeholder="例如，本地模型"></label>
            </div>
            <label>API 地址<input name="endpoint" required type="url" placeholder="https://example.com/v1" spellcheck="false"></label>
            <div class="model-heading"><label for="modelApiKey">API 密钥</label>
              <button type="button" data-op="replace" class="text-op" hidden>更换密钥</button></div>
            <div class="profile-secret">
              <input id="modelApiKey" name="key" type="password" autocomplete="new-password" spellcheck="false">
              <button type="button" data-op="reveal" aria-pressed="false">显示</button>
            </div>
            <label class="model-clear" hidden><input name="clear" type="checkbox">清除已保存的密钥</label>
            <div class="model-section">
              <div class="model-heading"><button type="button" data-op="model" class="fold" aria-controls="modelFields" aria-expanded="false">模型</button>
                <span id="selectedModel"></span><button type="button" data-op="discover">获取可用模型</button></div>
              <div id="modelFields" hidden>
                <label>模型 ID<input name="model" id="profileModelId" required maxlength="256" placeholder="填写服务端模型 ID" spellcheck="false"></label>
                <select name="catalog" aria-label="可用模型" hidden></select>
                <label>处理方式<select name="engine">
                  <option value="native">可页内置 Agent</option><option value="direct">直接编辑</option>
                </select></label>
                <div class="effort-box">
                  <div class="model-heading"><label for="profileEffort">默认思考强度</label>
                    <button type="button" data-op="levels" aria-expanded="false" aria-controls="editLevels" hidden>管理档位</button>
                  </div>
                  <select id="profileEffort" name="effort"></select>
                  <p class="model-note" id="effortInfo"></p>
                  <div id="editLevels" hidden>
                    <h3 id="effortTagsTitle">已添加的思考强度档位</h3>
                    <div class="effort-tags" role="group" aria-labelledby="effortTagsTitle"></div>
                    <div class="effort-add"><input name="level" maxlength="48" aria-label="自定义档位值" placeholder="输入参数值，如 ultra">
                      <button type="button" data-op="add">添加</button><button type="button" data-op="reset">恢复预设</button></div>
                    <div role="alert" class="effort-alert"></div>
                  </div>
                </div>
              </div>
            </div>
            <div class="model-section">
              <div class="model-heading"><button type="button" data-op="advanced" class="fold" aria-expanded="false" aria-controls="advancedFields">高级设置</button>
                <span id="outputSummary"></span></div>
              <div id="advancedFields" hidden>
                <div class="provider-fields">
                  <label>每轮最大输出（tokens）<input name="output" type="number" min="1" step="1"></label>
                  <label>临时服务错误<select name="retry"></select></label>
                </div>
                <p id="outputHint" class="model-note"></p>
                <label class="model-clear"><input name="recover" type="checkbox" checked>遇到截断或工具参数不完整时，每批重试一次，每条消息最多三次</label>
                <button type="button" class="text-op" data-op="defaults">恢复调用默认值</button>
              </div>
            </div>
            <p class="model-note" id="methodHint"></p>
          </div>
          <footer><button type="button" data-op="cancel">取消</button><span></span>
            <button type="button" data-op="save">保存</button><button type="submit" data-op="test">保存并测试</button>
          </footer>
        </form>
        <p role="status" aria-live="polite"></p>
      </section>`;
    const form=dialog.querySelector("form"), fields=form.elements;
    const get=name=>fields.namedItem(name), op=name=>dialog.querySelector('[data-op="'+name+'"]');
    const status=dialog.querySelector('[role="status"]');
    const levels=dialog.querySelector("#editLevels"), notice=dialog.querySelector(".effort-alert");
    let policy=null, custom=null, loading=null, stamp=0, activeRule="";
    function expand(show){
      levels.hidden=!show;
      op("levels").setAttribute("aria-expanded",String(show));
      if(show)get("level").focus();
    }
    function display(wanted){
      const customMode=!!policy?.custom;
      const values=customMode?custom:policy?.levels||[];
      const menu=get("effort");
      menu.replaceChildren();
      option(menu,"模型默认","");
      for(const v of values)option(menu,customMode?v:policy.labels[v],v);
      menu.value=values.includes(wanted)?wanted:"";
      op("levels").hidden=!customMode;
      if(!customMode)expand(false);
      dialog.querySelector("#effortInfo").textContent=policy?.hint||"正在核对模型…";
      const tags=dialog.querySelector(".effort-tags");
      tags.replaceChildren();
      if(customMode)for(const value of values){
        const remove=document.createElement("button");
        remove.type="button";
        remove.textContent=value+"  ×";
        remove.title="删除 "+value;
        remove.setAttribute("aria-label",remove.title);
        remove.onclick=()=>{
          custom=custom.filter(v=>v!==value);
          notice.textContent="";
          display(menu.value);update();
        };
        tags.append(remove);
      }
      controls();
    }
    function selectedLimits(){
      const catalog=get("catalog"),address=get("endpoint").value.trim(),model=get("model").value.trim();
      const entry=catalog.dataset.endpoint===address&&Array.from(catalog.options).find(o=>o.value===model&&model);
      if(entry)return {catalogWindow:Number(entry.dataset.window)||null,catalogOutput:Number(entry.dataset.output)||null};
      if(current?.endpoint===address&&current.model===model)
        return {catalogWindow:current.catalogWindow,catalogOutput:current.catalogOutput};
      return {};
    }
    function rules(wanted=get("effort").value){
      const address=get("endpoint").value.trim(), model=get("model").value.trim(),engine=get("engine").value;
      const limits=selectedLimits(),signature=JSON.stringify([address,model,engine,customRoute,limits]);
      if(activeRule===signature)return;
      activeRule=signature;
      const serial=++stamp;
      policy=null;
      notice.textContent="";
      controls();
      loading=api(endpoint,{action:"efforts",endpoint:address,model,engine,customProvider:customRoute,...limits}).then(result=>{
        if(serial!==stamp||!dialog.open)return;
        policy=result;
        if(result.custom && !custom)custom=result.presets.slice();
        display(wanted);
      }).catch(()=>{
        if(serial!==stamp)return;
        activeRule="";
        dialog.querySelector("#effortInfo").textContent="无法读取档位，请重新选择模型。";
        controls();
      });
    }
    op("levels").onclick=()=>expand(levels.hidden);
    op("add").onclick=()=>{
      const v=get("level").value.trim();
      if(!/^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/.test(v)){
        notice.textContent="请用字母或数字开头，支持点、短横线和下划线。";return;
      }
      if(custom.some(x=>x.toLowerCase()===v.toLowerCase())){
        notice.textContent="这个档位已存在。";return;
      }
      if(custom.length>=32){notice.textContent="最多保存 32 个档位。";return;}
      custom.push(v);get("level").value="";notice.textContent="";
      display(v);update();get("level").focus();
    };
    get("level").onkeydown=e=>{
      if(e.key==="Enter"&&!e.isComposing){e.preventDefault();op("add").click();}
    };
    op("reset").onclick=()=>{
      custom=policy.presets.slice();notice.textContent="";get("level").value="";
      display(get("effort").value);update();
    };
let rows=[], current=null, busy=true, dirty=false, customRoute=false;
    const native=()=>get("engine").value==="native";
    const saved=dialog.querySelector(".profile-list");
    const scroll=dialog.querySelector("section"),fieldsPane=form.querySelector(".profile-body");
    const byId=id=>dialog.querySelector("#"+id);
    const routeFor=r=>r.effortLevels?"":[...presets].find(([,p])=>p.endpoint===r.endpoint)?.[0]||"";
    function inform(message,error=false){
      status.textContent=message;
      status.classList.toggle("is-error",error);
      if(error)status.scrollIntoView({block:"nearest"});
    }
    function fold(name,open){
      const trigger=op(name);
      byId(trigger.getAttribute("aria-controls")).hidden=!open;
      trigger.setAttribute("aria-expanded",String(open));
    }
    for(const name of ["model","advanced"]){
      op(name).onclick=()=>fold(name,op(name).getAttribute("aria-expanded")!=="true");
    }
    function renderList(){
      saved.replaceChildren();
      for(const row of rows){
        const card=document.createElement("div");
        card.className="saved-profile";
        card.dataset.valid=String(row.verified);
        card.innerHTML='<div class="profile-id"><div><strong></strong><small>自定义</small><span></span></div><div class="model-note"></div></div>'+
          '<div class="profile-actions"><button type="button" data-action="verify">测试</button><button type="button" data-action="edit">编辑</button><button type="button" class="remove-profile" data-action="remove">删除</button></div>';
        card.querySelector("strong").textContent=row.name;
        card.querySelector("small").hidden=!!routeFor(row);
        card.querySelector(".profile-id span").textContent=row.verified?"已验证":"待测试";
        const info=card.querySelector(".model-note");
        info.textContent=row.model+" · "+(row.engine==="native"?"内置 Agent":"直接编辑");
        info.title=info.textContent;
        const action=name=>card.querySelector('[data-action="'+name+'"]');
        action("edit").onclick=()=>openEditor(row);
        action("verify").onclick=()=>run("test",row);
        action("verify").title="发送测试图并验证当前配置，会调用模型";
        action("remove").onclick=()=>run("delete",row);
        saved.append(card);
      }
      saved.hidden=!rows.length||!form.hidden;
      op("new").hidden=!form.hidden;
    }
    function describe(){
      const cap=policy?.defaultOutput,raw=get("output").value;
      const amount=raw?Number(raw):null;
      get("output").max=String(policy?.maxOutput||2000000);
      get("output").placeholder=cap?"自适应":"自动 · 由服务商决定";
      byId("outputSummary").textContent=raw?"每轮最多 "+amount.toLocaleString("en-US")+" tokens":
        (cap?"自适应":"由服务商决定");
      const windowSize=policy?.contextWindow;
      byId("outputHint").textContent=(windowSize?"上下文窗口 "+windowSize.toLocaleString("en-US")+" tokens，输入和输出共用。":"")+
        (cap?"留空时自动使用当前模型的输出上限，思考和正文共用。":"未获取到输出上限。留空时由服务商决定。")+
        (native()?"大任务分批暂存，全部完成后再写入文稿。":"");
      get("recover").parentElement.hidden=!native();
      byId("methodHint").textContent=(native()?"内置 Agent 需支持识图和工具调用。":"直接编辑需支持识图。")+"测试会发送色卡，使用时按需发送文稿与附件图文，可能产生费用。";
      byId("selectedModel").textContent=get("model").value.trim()||"请填写模型 ID";
      byId("selectedModel").title=byId("selectedModel").textContent;
      op("test").textContent=current&&!dirty?"测试连接":"保存并测试";
      if(raw&&cap&&amount>cap){
        byId("outputSummary").textContent="已超出模型上限 "+cap.toLocaleString("en-US")+"，清空可恢复自适应";
      }
    }
    function controls(){
      for(const el of fields)el.disabled=busy;
      for(const el of saved.querySelectorAll("button"))el.disabled=busy;
      op("new").disabled=busy;
      get("effort").disabled=busy||!policy||get("effort").options.length<2;
      for(const button of levels.querySelectorAll("button"))button.disabled=busy||!policy;
      op("levels").disabled=busy||!policy;
      op("test").disabled=busy||!policy;
      op("save").disabled=busy||!policy||!!(current&&!dirty);
      get("key").disabled=busy||get("clear").checked;
      op("reveal").disabled=busy||get("key").readOnly||get("clear").checked;
      dialog.querySelector("header button").disabled=busy;
      if(!form.hidden)describe();
    }
    for(let i=0;i<=5;i++)option(get("retry"),i?"最多重试 "+i+" 次":"不重试",String(i));
    function reveal(visible){
      get("key").type=visible?"text":"password";
      op("reveal").textContent=visible?"隐藏":"显示";
      op("reveal").setAttribute("aria-pressed",String(visible));
    }
    function wipeKey(){
      reveal(false);get("key").value="";get("clear").checked=false;
    }
    function route(customMode){
      customRoute=customMode;
      op("custom").setAttribute("aria-pressed",String(customMode));
      op("preset").setAttribute("aria-pressed",String(!customMode));
      get("endpoint").parentElement.hidden=!customMode;
      get("provider").parentElement.hidden=customMode;
      get("name").parentElement.parentElement.classList.toggle("single-field",customMode);
      const preset=presets.get(get("provider").value);
      byId("routeHint").textContent=customMode?"使用兼容 OpenAI Chat Completions 的接口。本机服务可不填密钥。":
        "请求发送至 "+new URL(preset.endpoint).hostname+"。请使用该平台的 API 密钥。";
      byId("routeHint").title=customMode?"":preset.endpoint;
    }
    function fill(row,presetId){
      const preset=presets.get(presetId),values=row||preset;
      current=row||null;
      wipeKey();
      get("provider").value=presetId||"deepseek";
      route(!preset);
      for(const field of ["name","endpoint","model","output"])get(field).value=values?.[field]??"";
      get("retry").value=String(row?.retries??(row?(row.retry===false?0:1):5));
      get("recover").checked=row?.recover!==false;
      get("engine").value=values?.engine||(row?"direct":"native");
      get("key").readOnly=!!row?.hasKey;
      get("key").placeholder=row?.hasKey?"密钥已保存":"输入 API 密钥";
      get("clear").parentElement.hidden=op("replace").hidden=!row?.hasKey;
      get("catalog").hidden=true;get("catalog").replaceChildren();
      custom=row?.effortLevels?.slice()||null;activeRule="";get("level").value="";
      expand(false);fold("model",!preset);fold("advanced",false);
      dirty=false;
      rules(values?.effort??(presetId==="deepseek"?"high":""));
      controls();
      inform("");
    }
    function openEditor(row=null){
      form.hidden=false;
      renderList();
      fill(row,row?routeFor(row):"deepseek");
      fieldsPane.scrollTop=0;
    }
    function closeEditor(){
      ++stamp;activeRule="";policy=null;current=null;dirty=false;
      wipeKey();form.hidden=true;
      renderList();controls();scroll.scrollTop=0;
    }
    function update(){
      dirty=true;inform("");
      rules();controls();
    }
    function switchRoute(useCustom){
      if(customRoute===useCustom)return;
      if(!current){fill(null,useCustom?"":"deepseek");return;}
      route(useCustom);
      if(!useCustom)selectProvider();
      else update();
    }
    function selectProvider(){
      const id=get("provider").value,preset=presets.get(id);
      if(!current){fill(null,id);return;}
      route(false);
      const same=current.endpoint===preset.endpoint;
      wipeKey();get("key").readOnly=same&&current.hasKey;
      get("key").placeholder=get("key").readOnly?"密钥已保存":"请为新的提供商填写密钥";
      op("replace").hidden=!get("key").readOnly;
      for(const key of ["endpoint","model","name"])get(key).value=preset[key];
      get("catalog").hidden=true;get("catalog").replaceChildren();
      custom=null;activeRule="";rules(id==="deepseek"?"high":"");update();
    }
    op("preset").onclick=()=>switchRoute(false);
    op("custom").onclick=()=>switchRoute(true);
    op("replace").onclick=()=>{
      get("key").readOnly=false;get("key").placeholder="留空沿用已保存的密钥";
      get("clear").checked=false;op("replace").hidden=true;controls();get("key").focus();
    };
    op("reveal").onclick=()=>reveal(get("key").type==="password");
    get("clear").onchange=()=>{get("key").value="";reveal(false);controls();};
    get("provider").onchange=selectProvider;
    get("key").oninput=()=>{get("key").dataset.address=get("endpoint").value.trim();};
    get("endpoint").oninput=()=>{
      get("catalog").hidden=true;get("catalog").replaceChildren();
      if(get("key").value&&get("key").dataset.address)wipeKey();
      if(current?.hasKey && get("key").readOnly && current.endpoint!==get("endpoint").value.trim()){
        get("key").readOnly=false;op("replace").hidden=true;get("key").placeholder="更换地址后请重新填入密钥";
      }
    };
    op("defaults").onclick=()=>{
      get("output").value="";get("retry").value=String(policy?.defaultRetries??5);
      get("recover").checked=true;update();
    };
    op("new").onclick=()=>openEditor();
    op("cancel").onclick=()=>{if(!rows.length)dialog.close();else{closeEditor();inform("");}};
    form.oninput=e=>{if(e.target!==get("level")&&e.target!==get("provider"))update();};
    form.onchange=e=>{if(e.target!==get("level")&&e.target!==get("provider"))update();};
    get("catalog").onchange=()=>{if(get("catalog").value){get("model").value=get("catalog").value;update();}};
    async function run(action,row=current){
      if(busy)return;
      const saving=action==="save"||action==="save_test";
      if(saving){
        rules();await loading;
        if(!policy||busy)return;
        if(!get("model").value.trim())fold("model",true);
        if(!get("output").validity.valid)fold("advanced",true);
        if(!form.reportValidity())return;
        if(policy.custom&&get("level").value.trim()){
          fold("model",true);expand(true);notice.textContent="请先添加或清空输入的档位。";return;
        }
      }
      if(action==="discover"&&!get("endpoint").reportValidity())return;
      if(action==="delete"&&!confirm("删除模型配置「"+row.name+"」？已保存的密钥也会移除。"))return;
      const identity=row?{id:row.id,revision:row.revision}:{};
      const data={action,...identity};
      if(saving||action==="discover"){
        data.endpoint=get("endpoint").value;
        if(get("key").value||get("clear").checked)data.key=get("clear").checked?"":get("key").value;
      }
      if(saving)Object.assign(data,selectedLimits());
      if(saving)Object.assign(data,{engine:get("engine").value,name:get("name").value,model:get("model").value,
        effort:get("effort").value,...(policy.custom?{effortLevels:custom}:{}),output:get("output").value?get("output").valueAsNumber:null,
        retries:Number(get("retry").value),recover:get("recover").checked});
      busy=true;controls();
      inform(action==="discover"?"正在获取可用模型…":action==="test"||action==="save_test"?"正在测试模型，请稍候…":"正在处理…");
      try{
        const result=await api(endpoint,data);
        if(action==="discover"){
          const catalog=get("catalog");catalog.replaceChildren();option(catalog,"选择可用模型","");
          catalog.dataset.endpoint=data.endpoint.trim();
          for(const name of result.models){
            option(catalog,name,name);
            const size=result.windows?.[name];
            if(Number.isSafeInteger(size)&&size>0)catalog.lastElementChild.dataset.window=String(size);
            const output=result.outputs?.[name];
            if(Number.isSafeInteger(output)&&output>0)catalog.lastElementChild.dataset.output=String(output);
          }
          const selected=selectedLimits();
          if(current&&(selected.catalogOutput||null)!==(current.catalogOutput||null))dirty=true;
          rules();
          catalog.hidden=!result.models.length;fold("model",true);
          inform(result.models.length?"请选择模型或填写模型 ID。":"目录为空，请手动填写模型 ID。");
          (catalog.hidden?get("model"):catalog).scrollIntoView({block:"nearest"});
        }else{
          rows=await list();closeEditor();
          inform(action==="delete"?"已删除配置。":action==="save"?"已保存。点击「测试」验证后即可连接。":"已通过验证，可在幻灯片中使用。");
        }
      }catch(error){
        if(action==="test"||error.status===409){
          try{rows=await list();closeEditor();}catch{}
        }
        if(action==="discover")fold("model",true);
        inform(error.message,true);
      }finally{busy=false;controls();}
    }
    form.noValidate=true;
    form.onsubmit=e=>{e.preventDefault();run(current&&!dirty?"test":"save_test");};
    op("save").onclick=()=>run("save");
    op("discover").onclick=()=>run("discover");
    dialog.oncancel=e=>{if(busy)e.preventDefault();};
    dialog.querySelector("header button").onclick=()=>dialog.close();
    document.body.append(dialog);dialog.showModal();
    const closed=new Promise(resolve=>dialog.addEventListener("close",()=>{wipeKey();dialog.remove();resolve();},{once:true}));
    controls();
    try{
      const [profiles,providers]=await Promise.all([list(),api(endpoint,{action:"providers"})]);
      for(const item of providers){
        presets.set(item.id,item);
        option(get("provider"),item.name,item.id);
      }
      rows=profiles;
      if(rows.length)closeEditor();else openEditor();
    }
    catch(error){inform(error.message,true);}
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
      if(mode.value==="api"&&!chosen()){note.textContent="请先选择通过连接测试的模型。";return null;}
      const r=chosen();return {mode:mode.value,profile:r?{id:r.id,revision:r.revision}:null};
    }};
  }
  return {manage,creation,readyPicker,list};
})();
