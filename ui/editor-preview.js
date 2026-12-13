"use strict";
const EditorPreview = (() => {
  const menu=document.createElement("div");
  menu.className="component-menu"; menu.popover="auto";
  menu.setAttribute("role","menu");menu.setAttribute("aria-label","动画预览");
  document.body.append(menu);
  let playing=null, boxDrag=null, ignoreUntil=0, generation=0;
  let hoveredFrame=null;
  function clearHover(){
    hoveredFrame?.closest(".editor-component")?.classList.remove("frame-hovered");
    hoveredFrame=null;
  }
  // A frame may miss pointerout if it moves under a stationary pointer during zoom.
  document.addEventListener("pointermove",e=>{
    if(hoveredFrame && e.target!==hoveredFrame)clearHover();
  },true);
  window.addEventListener("blur",clearHover);
  function stop() {
    generation++;
    if (playing) {playing();playing=null;}
  }
  function reset() {
    clearHover();
    stop();menu.hidePopover();boxDrag?.mark?.remove();boxDrag=null;
  }
  async function setLive(enabled) {
    applyWorkspaceOptions(await api("/api/workspace-options",{liveComponents:enabled}));
  }
  // Reserve a small gap outside the frame so dragging doesn't activate a corner button.
  function positionGrip(layer) {
    const grip=layer.querySelector(".component-grip");
    if(!grip)return;
    const rect=layer.getBoundingClientRect(),view=$("holder").getBoundingClientRect();
    const page=$("canvas").getBoundingClientRect();
    const fits=(x,y)=>[page,view].every(b=>x>=b.left && y>=b.top && x+28<=b.right && y+26<=b.bottom);
    const clear=(x,y)=>fits(x,y) && !document.elementsFromPoint(x+14,y+13)
      .some(el=>el.matches("#canvas > .layer") && el!==layer);
    const edge=clear(rect.right-28,rect.top-30)?"top":
      clear(rect.right+4,rect.top)?"right":clear(rect.left-32,rect.top)?"left":
      clear(rect.left,rect.bottom+4)?"bottom":"inside";
    if(grip.dataset.edge!==edge)grip.dataset.edge=edge;
  }
  function positionGrips() {
    for(const layer of $("canvas").querySelectorAll(".editor-component:is(:hover,.frame-hovered,.selected)"))
      positionGrip(layer);
  }
  document.getElementById("holder").addEventListener("scroll",positionGrips,{passive:true});
  function mount(canvas) {
    for(const layer of canvas.querySelectorAll(":scope > .layer[data-object]")){
      const id=layer.dataset.object,o=obj(id);
      if(o.type!=="component")continue;
      layer.classList.add("editor-component");
      const face=layer.firstElementChild;
      if(workspaceOptions.liveComponents){
        face.replaceChildren(StudioComponent.create(o,true,false,true,null,source));
        const grip=document.createElement("span");
        grip.className="component-grip";grip.title="拖动组件";grip.textContent="⠿";
        layer.append(grip);
        layer.onpointerenter=()=>positionGrip(layer);
      }else if(!o.poster){
        const img=new Image();
        img.alt=o.name+" · 静态预览";img.draggable=false;
        img.onerror=()=>face.replaceChildren(document.createTextNode("预览图未能生成"));
        img.src="/api/component-poster?"+new URLSearchParams({id:docId,page:pageId,object:id,revision:S.revision});
        face.replaceChildren(img);
      }
    }
  }
  function replay(id,layer,steps) {
    stop();
    const token=generation, o=obj(id);
    const overlay=document.createElement("div");
    overlay.className="object-preview";
    Object.assign(overlay.style,{width:S.deck.width+"px",height:S.deck.height+"px"});
    const actor=Classpage.renderObject(o,source,o.type!=="component");
    actor.dataset.object=id;
    if(o.type==="component")actor.firstElementChild.replaceChildren(StudioComponent.create(o,true,false,true,null,source));
    overlay.append(actor);
    // Keep the preview in the object's normal stacking position.
    const originalFrame=layer.querySelector(".component-frame");
    originalFrame?.remove();
    layer.after(overlay);layer.style.visibility="hidden";
    let cancel,timer,url;
    playing=()=>{
      clearTimeout(timer);cancel?.();overlay.remove();layer.style.visibility="";
      if(originalFrame && layer.isConnected)layer.firstElementChild.append(originalFrame);
      if(url)URL.revokeObjectURL(url);
    };
    if(steps.length){
      const sample={...slide(),steps:steps.map((s,i)=>s.trigger==="click"
        ? {...s,trigger:"after",delay:s.delay+(i?0.6:0)} : s)};
      cancel=Classpage.animate(overlay,sample,0);
      if(o.type!=="component" && o.type!=="video"){
        const end=Math.max(...Classpage.groups(sample.steps)[0].map(s=>s.time+s.duration));
        timer=setTimeout(stop,end*1000+350);
      }
    }
    if(o.type==="component" && !o.playbackMode && !steps.some(s=>s.effect==="component")){
      const actions=o.actions||[];
      const start=actions.find(a=>/^(play|start|播放|开始|启动)$/i.test(a)) || actions.find(a=>!/^(pause|stop|reset|暂停|停止|复位|重置)$/i.test(a));
      if(start)StudioComponent.send(actor.querySelector("iframe"),start);
    }else if(o.type==="video" && !steps.length){
      const video=actor.querySelector("video");if(video){video.onended=stop;video.play().catch(()=>{});}
    }else if(o.type==="image" && !steps.length){
      fetch(source(o.asset)).then(r=>{if(!r.ok)throw Error("无法读取图片");return r.blob();}).then(blob=>{
        if(token!==generation)return;
        url=URL.createObjectURL(blob);actor.querySelector("img").src=url;
      }).catch(()=>{if(token===generation)stop();});
    }
  }
  function present(id,x,y,keepInteraction=false) {
    const o=obj(id);
    if(!o || reference)return false;
    const steps=slide().steps.filter(s=>s.target===id);
    if(!steps.length && !["component","video","image"].includes(o.type))return false;
    const layer=[...$("canvas").children].find(n=>n.dataset.object===id);
    if(!layer)return false;
    choose([id]);
    if(!keepInteraction) replay(id,layer,steps);
    menu.replaceChildren();
    function item(label,action){
      const b=button(label,()=>{menu.hidePopover();return action();});
      b.setAttribute("role","menuitem");menu.append(b);
    }
    item("重新播放",()=>replay(id,layer,steps));
    if(playing)item("结束预览",stop);
    if(o.type==="component"){
      for(const [label,on] of [["编辑时可交互",true],["编辑时只显示图片",false]]){
        item(label,async()=>{stop();await setLive(on);});
        menu.lastChild.setAttribute("role","menuitemradio");
        menu.lastChild.setAttribute("aria-checked",String(workspaceOptions.liveComponents===on));
      }
    }
    menu.showPopover();
    menu.style.left=Math.max(0,Math.min(x,innerWidth-menu.offsetWidth-4))+"px";
    menu.style.top=Math.max(0,Math.min(y,innerHeight-menu.offsetHeight-4))+"px";
    return true;
  }
  function suppressContext(){ignoreUntil=performance.now()+350;}
  function context(e){
    if(performance.now()<ignoreUntil){e.preventDefault();return true;}
    let layer=e.target.closest(".layer[data-object]");
    if(!layer && e.target===$("canvas"))layer=document.elementFromPoint(e.clientX,e.clientY)?.closest(".layer[data-object]");
    if(layer && !reference){
      const id=layer.dataset.object, o=obj(id);
      if(o?.type==="image" && o.asset && !slide().steps.some(s=>s.target===id)){
        const {clientX,clientY}=e;
        // Only animated raster assets have a playback menu. Probe their container headers on demand.
        fetch(source(o.asset)).then(r=>r.blob()).then(async blob=>{
          const bytes=new Uint8Array(await blob.arrayBuffer()),view=new DataView(bytes.buffer);
          let animated=blob.type==="image/gif" || (blob.type==="image/webp" && bytes[12]===86 && bytes[15]===88 && !!(bytes[20]&2));
          if(blob.type==="image/png"){
            for(let at=8;at+12<=bytes.length;at+=12+view.getUint32(at)){
              const chunk=view.getUint32(at+4);
              if(chunk===0x6163544c){animated=true;break;}
              if(chunk===0x49444154)break;
            }
          }
          if(animated && layer.isConnected && obj(id)===o)present(id,clientX,clientY);
        }).catch(()=>{});
        e.preventDefault();return true;
      }
      if(present(id,e.clientX,e.clientY)){e.preventDefault();return true;}
    }
    return false;
  }
  function updateBox(op,x,y){
    const start=boxDrag;
    const clamp=(v,max)=>Math.min(max,Math.max(0,v));
    const [x1,x2]=[start.x,x].map(v=>clamp(v,S.deck.width));
    const [y1,y2]=[start.y,y].map(v=>clamp(v,S.deck.height));
    const bounds=[Math.min(x1,x2),Math.min(y1,y2),Math.abs(x2-x1),Math.abs(y2-y1)];
    const moved=Math.max(bounds[2],bounds[3])*scale>=4;
    start.mark?.remove();
    if(op==="move"){
      if(moved && !start.mark && start.area)choose([]);
      start.mark=moved ? marquee(bounds) : null;
    }else{
      boxDrag=null;
      if(op==="end" && moved){suppressContext();finishBoxSelection(bounds,start.area);}
    }
  }
  // When a drag crosses the sandbox boundary Chromium can retarget the
  // remaining events to the outer document, even with capture in the frame.
  function outside(e){
    if(!boxDrag?.area || e.pointerId!==boxDrag.pointer)return;
    const [x,y]=coord(e);
    if(e.type==="pointermove" && (e.buttons & boxDrag.buttons)){
      if(!$("canvas").hasPointerCapture(e.pointerId))$("canvas").setPointerCapture(e.pointerId);
      updateBox("move",x,y);
    }else updateBox(e.type==="pointerup"?"end":"cancel",x,y);
  }
  for(const type of ["pointermove","pointerup","pointercancel"])window.addEventListener(type,outside,true);
  window.addEventListener("blur",()=>{if(boxDrag?.area){boxDrag.mark?.remove();boxDrag=null;}});
  // Sandboxed frames cannot bubble pointer events into the editor. Accept only a frame
  // currently mounted on this canvas, and derive its object ID here in the parent.
  window.addEventListener("message",event=>{
    const m=event.data;
    if(m?.type!=="keye-editor-component" || !S || stopPlay || reference ||
       !Number.isFinite(m.x)||!Number.isFinite(m.y))return;
    const canvas=$("canvas");
    if (m.op === "zoom") {
      const frame = [...canvas.querySelectorAll("iframe.component-frame,iframe.web-page-frame")]
        .find(f => f.contentWindow === event.source);
      if (!frame || document.querySelector("dialog[open]")) return;
      const rect = frame.getBoundingClientRect();
      EditorLayout.wheelZoom(m.delta, m.mode, rect.left + rect.width * m.x, rect.top + rect.height * m.y);
      return;
    }
    const frame=[...canvas.querySelectorAll("iframe.component-frame")].find(f=>f.contentWindow===event.source);
    if(!frame)return;
    if(m.op==="enter" || m.op==="leave"){
      const layer=frame.closest(".editor-component");
      if(!layer)return;
      if(m.op==="leave"){
        if(hoveredFrame===frame)clearHover();
        return;
      }
      if(hoveredFrame===frame)return;
      clearHover();
      hoveredFrame=frame;
      layer.classList.add("frame-hovered");
      positionGrip(layer);
      return;
    }
    const id=frame.closest(".layer").dataset.object,o=obj(id);
    if(!o)return;
    const rad=o.rotation*Math.PI/180, dx=(m.x-.5)*o.w,dy=(m.y-.5)*o.h;
    const x=o.x+o.w/2+dx*Math.cos(rad)-dy*Math.sin(rad);
    const y=o.y+o.h/2+dx*Math.sin(rad)+dy*Math.cos(rad);
    if(m.op==="select"){menu.hidePopover();if(!selected.includes(id))choose([id]);}
    if(m.op==="area-left" || m.op==="area-right"){
      if(m.op!=="area-"+selectionButton || drag || document.querySelector("dialog[open]"))return;
      menu.hidePopover();
      boxDrag?.mark?.remove();
      boxDrag={frame,x,y,area:true,pointer:m.pointer,buttons:selectionButton==="right"?2:1};
    }else if(m.op==="start" && selectionButton==="right"){boxDrag={frame,x,y};}
    if(boxDrag?.frame===frame && ["move","end","cancel"].includes(m.op)){
      updateBox(m.op,x,y);
    }
    if(m.op==="menu" && performance.now()>=ignoreUntil){
      const r=canvas.getBoundingClientRect();present(id,r.left+x*scale,r.top+y*scale,m.hasControls===true);
    }
  });
  document.addEventListener("pointerdown",e=>{
    if(boxDrag?.area){boxDrag.mark?.remove();boxDrag=null;}
    if(playing && !menu.contains(e.target))stop();
  },true);
  document.addEventListener("keydown",e=>{
    if(e.key==="Escape" && boxDrag){boxDrag.mark?.remove();boxDrag=null;}
    if(e.key==="Escape" && playing){menu.hidePopover();stop();e.preventDefault();}
  });
  return {mount,reset,setLive,context,suppressContext,positionGrips};
})();
