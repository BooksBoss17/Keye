"use strict";
// Commands share the editor's selected object IDs and revision-checked write queue.
// Keep the clipboard and the format brush local to this editor and document.
const EditorCommands = (() => {
  const byId = id => document.getElementById(id);
  const nav=byId("commandBar"), ribbon=byId("designRibbon");
  const menu=byId("objectMenu");
  let clipboard=null, style=null, brushing=false, motion=null;
  // Only the top ribbon folds. Keep the same button reachable in the title
  // bar, along with the compact inspector trigger on narrow screens.
  function focusMode(collapsed) {
    if (ribbon.hidden===collapsed) return;
    const button=byId("focusEdit"), inspectorButton=byId("inspectorToggle");
    const restoreFocus=document.activeElement===button || ribbon.contains(document.activeElement);
    dismissDesign();
    if (collapsed) {
      byId("versionHistory").before(inspectorButton,button);
    } else {
      byId("designToggle").after(inspectorButton);
      nav.append(button);
    }
    ribbon.hidden=collapsed;
    button.classList.toggle("quick",collapsed);
    inspectorButton.classList.toggle("quick",collapsed);
    button.setAttribute("aria-expanded",String(!collapsed));
    const label=collapsed?"展开工具栏":"专注编辑";
    button.setAttribute("aria-label",label);
    button.lastElementChild.textContent=label;
    button.title=(collapsed?label:"专注编辑，收起上方工具栏")+"（Ctrl+F1）";
    if (restoreFocus) button.focus({preventScroll:true});
  }
  function reset(){
    clipboard=style=motion=null;
    brush(false);
    menu.hidePopover();
  }
  function sync(){
    if(brushing && StudioTextEditor.active)brush(false);
    const text=selected.length>0 && selected.every(k=>obj(k)?.type==="text"&&!obj(k).pptTableLocked);
    byId("paintFormat").disabled=!brushing && (!text||selected.length!==1||StudioTextEditor.active);
    if(menu.matches(":popover-open"))menu.hidePopover();
  }
  function brush(enabled){
    brushing=enabled;
    byId("paintFormat").setAttribute("aria-pressed",String(enabled));
    byId("holder").classList.toggle("brush-active",enabled);
  }
  function copyStyle(arm){
    const o=selected.length===1 && obj(selected[0]);
    if(o?.type!=="text"||o.pptTableLocked)return toast("请先选中一个文本框");
    style=Object.fromEntries(["font","size","color","bold","align","fill"].map(k=>[k,o[k]]));
    brush(arm);
    toast(arm?"点击目标文本框套用格式，Esc 取消":"已复制文本框格式，按 Ctrl+Shift+V 套用");
  }
  function applyStyle(ids){
    if(!style || !ids.length || ids.some(id=>obj(id)?.type!=="text"||obj(id).pptTableLocked))
      return toast("请先复制格式并选择文本框");
    // Mixed formatting in imported paragraphs is intentionally normalized by this command.
    const edits=[];
    for(const id of ids){
      const o=obj(id);
      for(const [prop,v] of Object.entries(style)) if(o[prop]!==v)edits.push(set(ep(id,prop),v));
      if(o.richText){
        const doc=structuredClone(o.richText);
        for(const p of doc.paragraphs){
          p.align=style.align;
          for(const run of p.runs){
            for(const k of ["font","size","color","bold"])run[k]=style[k];
            delete run.latin;delete run.tracking;
          }
        }
        if(JSON.stringify(doc)!==JSON.stringify(o.richText))edits.push(set(ep(id,"richText"),doc));
      }
    }
    if(edits.length)return edit(edits);
  }
  function brushClick(id){
    if(!brushing)return false;
    brush(false);
    if(id){choose([id]);applyStyle([id]);}
    return true;
  }
  function textStyle(action){
    if(!selected.length||selected.some(k=>obj(k)?.type!=="text"||obj(k).pptTableLocked))return;
    return action==="bold"?nudge("bold",1):nudge("size",action);
  }
  const inOrder=()=>{const ids=new Set(selected);return slide().order.filter(id=>ids.has(id))};
  function capture(ids){
    const chosen=new Set(ids),list=slide().order.filter(k=>chosen.has(k));
    return {page:pageId,token:uuid(),offset:0,items:list.map(k=>[k,structuredClone(obj(k))]),
      steps:structuredClone(slide().steps.filter(s=>chosen.has(s.target)))};
  }
  async function paste(data,delta,base=S.revision){
    if(!data?.items.length)return;
    const deck=docId,page=pageId,groups=new Map(),copies=new Map(),ops=[];
    for(const [id,o] of data.items){
      const clone=structuredClone(o),n=uuid();
      copies.set(id,n);
      if(clone.group){
        if(!groups.has(clone.group))groups.set(clone.group,uuid());
        clone.group=groups.get(clone.group);
      }
      clone.x+=delta[0];clone.y+=delta[1];ops.push(set(ep(n),clone));
    }
    const ids=[...copies.values()];
    ops.push(set(pp("order"),[...slide().order,...ids]));
    if(data.steps.length)ops.push(set(pp("steps"),[...slide().steps,...data.steps.map(s=>({...s,target:copies.get(s.target)}))]));
    if(await edit(ops,base) && docId===deck && pageId===page && ids.every(id=>obj(id)))choose(ids);
  }
  function pasteCopy(){
    if(!clipboard)return;
    if(clipboard.destination!==pageId){
      clipboard.destination=pageId;clipboard.offset=clipboard.page===pageId?12:0;
    }else clipboard.offset=(clipboard.offset+12)%108;
    return paste(clipboard,[clipboard.offset,clipboard.offset]);
  }
  const duplicate=(ids=selected,delta=[12,12],base=S.revision)=>paste(capture(ids),delta,base);
  function group(split){
    if(split){
      const ops=selected.filter(k=>obj(k).group).map(k=>del(ep(k,"group")));
      if(ops.length)return edit(ops);
    }else if(selected.length>1){
      const id=uuid();
      return edit(selected.map(k=>set(ep(k,"group"),id)));
    }
  }
  function reorder(top){
    const rest=slide().order.filter(k=>!selected.includes(k)),stack=inOrder();
    if(stack.length)return edit([set(pp("order"),top?[...rest,...stack]:[...stack,...rest])]);
  }
  function context(event){
    if(!S || viewingBoards || drag || areaMode || StudioTextEditor.active || event.target.closest("input,textarea,[contenteditable=true]"))return;
    const id=event.target.closest("[data-object]")?.dataset.object;
    if(!id || !obj(id))return;
    event.preventDefault();
    if(!selected.includes(id))choose(obj(id).group?slide().order.filter(k=>obj(k).group===obj(id).group):[id]);
    menu.replaceChildren();
    function item(label,key,fn){
      const b=button(label,()=>{menu.hidePopover();return fn()});
      b.setAttribute("role","menuitem");
      b.append(nodes("kbd",key));menu.append(b);
    }
    if(selected.length===1&&["text","formula"].includes(obj(id).type))item("编辑内容","F2",()=>editTextBox(id));
    item("创建副本","Ctrl+D",()=>duplicate());
    item("复制对象","Ctrl+C",()=>{clipboard=capture(selected);toast("可在本稿其他页面粘贴")});
    if(clipboard)item("粘贴对象","",pasteCopy);
    item("置于顶层","",()=>reorder(true));
    item("置于底层","",()=>reorder(false));
    if(new Set(selected.map(k=>obj(k).group||Symbol())).size>1)item("组合","Ctrl+G",()=>group(false));
    if(selected.some(k=>obj(k).group))item("取消组合","Ctrl+Shift+G",()=>group(true));
    item("删除","Delete",removeObjects);
    menu.showPopover();
    menu.style.left=Math.max(2,Math.min(event.clientX,innerWidth-menu.offsetWidth-4))+"px";
    menu.style.top=Math.max(2,Math.min(event.clientY,innerHeight-menu.offsetHeight-4))+"px";
    menu.firstChild.focus({preventScroll:true});
  }
  menu.onkeydown=e=>{
    if(!["ArrowDown","ArrowUp","Home","End"].includes(e.key))return;
    e.preventDefault();e.stopPropagation();
    const items=[...menu.children],i=items.indexOf(document.activeElement);
    items[e.key==="Home"?0:e.key==="End"?items.length-1:(i+(e.key==="ArrowDown"?1:-1)+items.length)%items.length].focus();
  };
  // Merge autorepeat within one frame window and queue it *before* save/undo.
  // Advance only from an acknowledged position, never rebase on a collaborator's move.
  function nudge(axis,amount){
    const same=motion && !motion.stale && motion.key===docId && motion.page===pageId &&
      motion.ids.length===selected.length && motion.ids.every((k,i)=>k===selected[i]);
    const m=same?motion:(motion={key:docId,page:pageId,ids:[...selected],base:S.revision,changes:[],
      origin:selected.map(id=>{
        const {x,y,bold,size}=obj(id);return {x,y,bold,size};
      })});
    m.changes.push([axis,amount]);
    if(m.pending)return writes;
    m.pending=true;
    const send=async()=>{
      await new Promise(r=>setTimeout(r,36));
      m.pending=false;
      if(m.stale)return false;
      const ops=[],next=m.origin.map(o=>({...o}));
      for(const [a,v] of m.changes){
        if(a==="bold"){
          const bold=!next.every(o=>o.bold);
          for(const o of next)o.bold=bold;
        }else for(const o of next)o[a]=a==="size"?Math.min(100000,Math.max(1,o.size+v)):o[a]+v;
      }
      m.changes=[];
      m.ids.forEach((id,i)=>{
        for(const a of Object.keys(next[i]))if(next[i][a]!==m.origin[i][a])
          ops.push(set(["slides",m.page,"elements",id,a],next[i][a]));
      });
      if(!ops.length)return true;
      const ok=await commandNow(m.key,"edit",{edits:ops},m.base,revision=>{
        m.base=revision;m.applied=true;
      });
      const elements=docId===m.key && S.deck.slides[m.page]?.elements;
      if(!ok||!elements||m.ids.some((id,i)=>!elements[id]||Object.keys(next[i]).some(a=>elements[id][a]!==next[i][a])))m.stale=true;
      else m.origin=next;
      return ok;
    };
    writes=writes.then(send).catch(e=>{m.stale=true;toast(e.message);return false}).finally(()=>{
      if(!m.pending && motion===m)motion=null;
    });
    return writes;
  }
  function canUse(e){
    return S&&!stopPlay&&!viewingBoards&&!drag&&!StudioTextEditor.active&&!e.isComposing &&
      !document.querySelector("dialog[open],:popover-open") &&
      !document.activeElement?.closest("input,textarea,select,[contenteditable=true],[role=textbox]") &&
      !e.target.closest?.("input,textarea,select,[contenteditable=true],[role=textbox]");
  }
  function shortcut(e){
    if(e.defaultPrevented||e.altKey||!canUse(e))return false;
    const ctrl=e.ctrlKey||e.metaKey,key=e.key.toLowerCase(),shift=e.shiftKey;
    let action;
    if(ctrl){
      if(key==="d"&&!shift && (selected.length||e.target.closest?.("#thumbs")))
        action=()=>selected.length?duplicate():addPage(true);
      if(key==="m"&&!shift)action=()=>addPage(false);
      if(key==="h"&&!shift)action=replaceText;
      if(key==="g"&&selected.length)action=()=>group(shift);
      if(key==="b"&&selected.length&&!shift)action=()=>textStyle("bold");
      if(key==="c"&&shift&&selected.length)action=()=>copyStyle(false);
      if(key==="v"&&shift&&selected.length&&style)action=()=>applyStyle(selected);
    }else if(!shift){
      if(key==="escape"&&brushing)action=()=>brush(false);
      else if(key==="escape"&&selected.length)action=()=>choose([]);
      else if((key==="f2"||key==="enter"&&!e.target.closest?.("button,a"))&&selected.length===1)
        action=()=>editTextBox(selected[0]);
      else if(key==="pageup"||key==="pagedown"){
        const next=S.deck.order[S.deck.order.indexOf(pageId)+(key==="pageup"?-1:1)];
        action=()=>{if(next)pickPage(next)};
      }
    }
    if(!action)return false;
    e.preventDefault();
    if(!e.repeat||key.startsWith("page"))Promise.resolve(action()).catch(error=>toast(error.message));
    return true;
  }
  const mime="application/x-keye-selection";
  document.addEventListener("copy",e=>{
    if(e.defaultPrevented||!canUse(e)||!selected.length||!getSelection()?.isCollapsed||!e.clipboardData)return;
    const data=clipboard=capture(selected);
    e.clipboardData.setData("text/plain",data.items.map(([,o])=>o.text||o.name).join("\n"));
    e.clipboardData.setData(mime,data.token);
    e.preventDefault();
  });
  document.addEventListener("paste",e=>{
    if(e.defaultPrevented||!canUse(e)||!clipboard||e.clipboardData?.getData(mime)!==clipboard.token)return;
    e.preventDefault();pasteCopy();
  });
  function handles(){
    const canvas=byId("canvas");
    for(const dot of canvas.querySelectorAll(".layer > .scale-dot"))dot.remove();
    if(selected.length!==1 || areaMode)return;
    const layer=canvas.querySelector(":scope > .layer.selected"),o=obj(selected[0]);
    if(!layer || !o || o.type==="ink")return;
    for(const edge of ["nw","n","ne","e","se","s","sw","w"]){
      const dot=nodes("i","","scale-dot");
      dot.dataset.edge=edge;
      dot.style.left=edge.includes("e")?"100%":edge.includes("w")?"0":"50%";
      dot.style.top=edge.includes("s")?"100%":edge.includes("n")?"0":"50%";
      dot.style.cursor=edge+"-resize";
      dot.setAttribute("aria-hidden","true");layer.append(dot);
    }
  }
  // Measure the live typesetting surface in slide pixels, before rotation and
  // canvas zoom. Only cache widths for this drag, never change the text runs.
  function textBounds(o,node){
    if(!StudioRichText.isTextFrame(o))return;
    const face=node.querySelector(":scope > .visual"),body=face?.querySelector(":scope > .rt-body");
    if(!face || body?._wordArt)return;
    const art=face.querySelector(":scope > .ppt-raster,:scope > .ppt-text");
    if(art){
      // Historical Office labels can be a fixed SVG or a raster ink crop.
      // Hold the original drawing surface steady; only the frame moves.
      const width=parseFloat(face.style.width)||o.w,height=parseFloat(face.style.height)||o.h;
      let minW=width,minH=height;
      if(art instanceof SVGSVGElement){
        const ink=art.getBBox(),view=art.viewBox.baseVal;
        minW=Math.min(width,Math.ceil(width*(ink.x+ink.width)/view.width));
        minH=Math.min(height,Math.ceil(height*(ink.y+ink.height)/view.height));
      }
      return (w,h,proportional)=>{
        if(proportional){
          const factor=Math.max(w/o.w,minW/o.w,minH/o.h);
          w=o.w*factor;h=o.h*factor;
        }else{w=Math.max(w,minW);h=Math.max(h,minH);}
        const box={w,h};
        if(!o.textArtworkSize && (w!==o.w || h!==o.h)){
          box.textArtworkSize=[width,height];
          StudioRichText.fixArtwork(face,box.textArtworkSize);
        }
        return box;
      };
    }
    const [l,t,r,b]=body?._insets||[0,0,0,0];
    const scale=body ? Number(body.dataset.scale)||1 : parseFloat(face.style.fontSize)/o.size;
    // Some old slides open with auto-fit already active. Keep that appearance
    // on enlargement, without replacing the authored font sizes.
    const fitted=scale>0 && scale<.99999 && !(body?._fixedPresentation);
    const cache=new Map();
    function needed(w){
      if(cache.has(w))return cache.get(w);
      if(!o.text && w<Math.min(o.w,o.size*scale+l+r))return Infinity;
      const target=body||face,css=target.style.cssText;
      let min;
      try{
        if(body){
          const width=Math.max(1,Math.round(w)-l-r);
          body.style.minHeight="";
          body.style.width=width/scale+"px";
          min=w>=l+r+1 && body.scrollWidth*scale<=width+.55
            ? Math.ceil(Math.max(body.offsetHeight,body.scrollHeight)*scale+t+b) : Infinity;
        }else{
          face.style.width=w+"px";face.style.height="1px";
          min=face.scrollWidth<=face.clientWidth ? face.scrollHeight : Infinity;
          if(!o.text)min=Math.max(min,Math.ceil(parseFloat(getComputedStyle(face).lineHeight)));
        }
      }finally{target.style.cssText=css;}
      if(!o.text)min=Math.max(min,Math.ceil(o.size*scale+t+b));
      if(cache.size>=256)cache.clear();
      cache.set(w,min);return min;
    }
    return (w,h,proportional=false)=>{
      // With a horizontal handle height is fixed. A corner can use the extra
      // height to wrap, and Shift keeps the opposite corner and aspect ratio.
      const budget=Math.max(o.h,h);
      const heightAt=x=>proportional ? x*o.h/o.w : budget;
      const fits=x=>needed(x)<=heightAt(x);
      if(w<o.w && !fits(w)){
        // Search integer slide pixels so a second drag against the same
        // limit cannot shave off another pixel or create a spurious undo.
        let lo=Math.floor(w),hi=Math.ceil(o.w);
        while(hi-lo>1){
          const mid=Math.floor((lo+hi)/2);
          if(fits(mid))hi=mid;else lo=mid;
        }
        w=Math.min(o.w,hi);
      }
      if(proportional)h=heightAt(w);
      else if(h<o.h)h=Math.max(h,Math.min(o.h,needed(w)));
      const box={w,h};
      if(fitted && (w!==o.w || h!==o.h) && Math.abs((o.textFrameScale||1)-scale)>.000001)
        box.textFrameScale=scale;
      return box;
    };
  }
  function scaleBox(o,edge,dx,dy,keep,limit){
    const sx=edge.includes("e")?1:edge.includes("w")?-1:0;
    const sy=edge.includes("s")?1:edge.includes("n")?-1:0;
    const angle=o.rotation*Math.PI/180,cos=Math.cos(angle),sin=Math.sin(angle);
    // Use local slide axes so the opposite anchor stays put on a rotated object.
    let dw=sx*(cos*dx+sin*dy),dh=sy*(cos*dy-sin*dx);
    if(keep && sx && sy){
      const factor=Math.max((dw*o.w+dh*o.h)/(o.w*o.w+o.h*o.h),1/o.w-1,1/o.h-1);
      dw=o.w*factor;dh=o.h*factor;
    }
    dw=Math.max(1-o.w,dw);dh=Math.max(1-o.h,dh);
    const box=limit?.(o.w+dw,o.h+dh,keep && sx && sy);
    if(box){dw=box.w-o.w;dh=box.h-o.h;}
    const round=v=>Math.round(v*10000)/10000;
    return {...box,w:round(o.w+dw),h:round(o.h+dh),
      x:round(o.x+(sx*dw*cos-sy*dh*sin-dw)/2),
      y:round(o.y+(sx*dw*sin+sy*dh*cos-dh)/2)};
  }
  function bindSlides(){
    const rail=byId("thumbs");
    let source=null,target=null,after=false;
    function clear(){
      target?.classList.remove("drop-above","drop-below");target=null;
    }
    function end(){
      clear();source?.node.classList.remove("drag-thumb");source=null;
    }
    rail.addEventListener("dragstart",e=>{
      const node=e.target.closest(".thumb");
      if(!node||!S||viewingBoards||drag||stopPlay)return e.preventDefault();
      source={node,deck:docId,id:node.dataset.slide,base:S.revision};
      e.dataTransfer.effectAllowed="move";
      e.dataTransfer.setData("application/x-keye-slide","move");
      node.classList.add("drag-thumb");
    });
    rail.addEventListener("dragover",e=>{
      if(!source || source.deck!==docId)return;
      e.preventDefault();e.dataTransfer.dropEffect="move";
      const node=e.target.closest(".thumb");
      clear();
      if(!node||node===source.node)return;
      target=node;
      const r=node.getBoundingClientRect();
      after=e.clientY>r.top+r.height/2;
      target.classList.add(after?"drop-below":"drop-above");
    });
    rail.addEventListener("dragleave",e=>{if(!rail.contains(e.relatedTarget))clear()});
    rail.addEventListener("dragend",end);
    rail.addEventListener("drop",async e=>{
      if(!source)return;
      e.preventDefault();
      const {deck,id,base}=source,ref=target?.dataset.slide;
      end();
      if(!ref||deck!==docId||!S.deck.slides[ref]||!S.deck.slides[id])return;
      const order=S.deck.order.filter(k=>k!==id);
      order.splice(order.indexOf(ref)+Number(after),0,id);
      if(order.indexOf(id)===S.deck.order.indexOf(id))return;
      if(await edit([set(["order"],order)],base)&&docId===deck&&S.deck.slides[id])pickPage(id);
    });
  }
  function bind(){
    bindSlides();
    byId("paintFormat").onclick=()=>brushing?brush(false):copyStyle(true);
    byId("focusEdit").onclick=()=>focusMode(!ribbon.hidden);
    document.addEventListener("keydown",e=>{
      if(e.key!=="F1" || !e.ctrlKey || e.shiftKey || e.metaKey || e.altKey ||
         e.isComposing || !S || stopPlay || viewingBoards || drag || document.querySelector("dialog[open]"))return;
      e.preventDefault();
      if(!e.repeat)focusMode(!ribbon.hidden);
    },true);
    byId("openReplace").onclick=replaceText;
  }
  // Match literal text across differently formatted runs, never across a formula
  // or paragraph. Replacement characters inherit the first character's style.
  function replaceObject(o,find,value){
    let count=0;
    const change=runs=>{
      const source=runs.map(r=>r.text).join("");
      const matches=[];
      for(let i=source.indexOf(find);i!==-1;i=source.indexOf(find,i+find.length))matches.push(i);
      if(!matches.length)return;
      count+=matches.length;
      let offset=0,j=0;
      for(const run of runs){
        const start=offset,end=start+run.text.length;
        let text="",at=start;
        while(j<matches.length&&matches[j]<end){
          const i=matches[j];
          if(i>=start)text+=source.slice(at,i)+value;
          at=Math.min(i+find.length,end);
          if(i+find.length>end)break;
          j++;
        }
        run.text=text+source.slice(at,end);offset=end;
      }
    };
    if(!o.richText){
      const part={text:o.text};
      change([part]);
      return {count,key:"text",value:part.text};
    }
    const doc=structuredClone(o.richText);
    for(const p of doc.paragraphs){
      let runs=[];
      for(const r of p.runs){
        if(r.kind==="text")runs.push(r);
        else{change(runs);runs=[]}
      }
      change(runs);
    }
    return {count,key:"richText",value:doc};
  }
  async function replaceText(){
    if(!await finishEdits())return;
    const body=openDialog("查找替换"),root=nodes("div","","replace-panel");
    const key=docId,initial=pageId;
    body.append(root);
    const find=field(root,"查找文字","",()=>{}),replacement=field(root,"替换为","",()=>{});
    const range=field(root,"替换范围","page",()=>{},"",{"page":"当前页","deck":"全部幻灯片"});
    const summary=nodes("div","","replace-summary"),list=nodes("div","","replace-results");
    summary.setAttribute("role","status");
    root.append(nodes("p","只替换文本框内的原文，区分大小写。公式、备注和页标题保持不变。","minor"),summary,list);
    const submit=button("替换选中项",async()=>{
      if(submit.disabled || key!==docId || !root.isConnected)return;
      // Normal polling pauses under a modal. Check again before bulk replacement.
      submit.disabled=true;
      const inputs=root.querySelectorAll("input,select");
      inputs.forEach(input=>input.disabled=true);
      try { await refresh(); }
      catch(error){update();summary.textContent=error.message;return}
      finally {inputs.forEach(input=>input.disabled=false)}
      if(key!==docId || !root.isConnected || !byId("dialog").open)return;
      if(base!==S.revision){
        scan({target:replacement});
        summary.prepend("文稿已变化，请重新核对预览。");
        return;
      }
      const checked=hits.filter(h=>h.input.checked);
      if(!checked.length || checked.length>2000 || find.value===replacement.value)return update();
      const ops=checked.map(h=>set(["slides",h.page,"elements",h.id,h.key],h.value));
      if(await edit(ops,base)){
        if(root.isConnected)byId("dialog").close();
        if(docId===key)toast("已替换 "+checked.reduce((s,h)=>s+h.count,0)+" 处，可按 Ctrl+Z 撤销");
      }else if(root.isConnected)scan();
    },"primary");
    byId("dialogActions").append(submit);
    let hits=[],base;
    function update(){
      const picked=hits.filter(h=>h.input.checked);
      const count=picked.reduce((s,h)=>s+h.count,0);
      summary.textContent=!find.value?"输入要查找的文字":!hits.length?"未找到匹配的文本框":
        "已选 "+new Set(picked.map(h=>h.page)).size+" 页，共 "+count+" 处"+(!replacement.value?"，将删除匹配文字":"");
      submit.disabled=!count||picked.length>2000||find.value===replacement.value;
      submit.textContent=picked.length>2000?"请缩小范围":(replacement.value?"替换选中项":"删除匹配文字")+(count?" ("+count+")":"");
    }
    function scan(event){
      const omitted=new Set(event?.target===replacement ? hits.filter(h=>!h.input.checked).map(h=>h.page+"/"+h.id) : []);
      base=S.revision;hits=[];list.replaceChildren();
      if(find.value)S.deck.order.forEach((page,i)=>{
        if(range.value==="page"&&page!==initial)return;
        const slide=S.deck.slides[page];
        for(const id of slide.order){
          const o=slide.elements[id];
          if(o.type!=="text"||o.pptTableLocked)continue;
          const change=replaceObject(o,find.value,replacement.value);
          if(!change.count)continue;
          const label=nodes("label"),input=nodes("input");
          input.type="checkbox";input.checked=!omitted.has(page+"/"+id);input.onchange=update;
          const at=Math.max(0,o.text.indexOf(find.value)),from=Math.max(0,at-14);
          const preview=nodes("span", (from?"…":"")+o.text.slice(from,at));
          preview.append(nodes("del",find.value)," → ",nodes("ins",replacement.value||"（删除）"),
            o.text.slice(at+find.value.length,at+find.value.length+26));
          label.append(input,nodes("strong","第 "+(i+1)+" 页 · "+change.count+" 处"),preview);
          list.append(label);hits.push({...change,page,id,input});
        }
      });
      update();
    }
    find.oninput=replacement.oninput=range.onchange=scan;
    scan();find.focus();
  }
  return {bind,reset,sync,handles,textBounds,scaleBox,duplicate,shortcut,context,nudge,brushClick,reorder,textStyle,group,
    get pending(){return !!motion},
    takePending(){const prior=motion;motion=null;return prior},
    showHome(){focusMode(false)}};
})();

// The grip lives in unscaled editor space. It remains a finger-sized target
// outside the clipped slide and never becomes part of a slide or a thumbnail.
const EditorRotation = (() => {
  const grip = document.getElementById("rotateHandle");
  const label = document.getElementById("rotateAngle");
  const holder = document.getElementById("holder");
  const space = document.getElementById("canvasSpace");
  const rad = Math.PI / 180;
  const round = value => Math.round(value * 10000) / 10000;
  const norm = value => ((value % 360) + 360) % 360;
  let site = null;

  function selection() {
    if (!S || !selected.length || areaMode || viewingBoards || StudioTextEditor.active) return null;
    const members = selected.map(id => ({id, object:obj(id)}));
    if (members.some(({object:o}) => !o || o.pptHidden)) return null;
    if (members.length === 1) {
      const {x,y,w,h,rotation} = members[0].object;
      return {cx:x+w/2, cy:y+h/2, w, h, rotation, members};
    }
    // A multi-selection rotates about the shared visual centre, including
    // already rotated members. Their individual centres and angles move together.
    let left=Infinity, right=-Infinity, top=Infinity, bottom=-Infinity;
    for (const {object} of members) {
      const {x,y} = edges(object);
      left=Math.min(left,x[0]); right=Math.max(right,x[2]);
      top=Math.min(top,y[0]); bottom=Math.max(bottom,y[2]);
    }
    return {cx:(left+right)/2, cy:(top+bottom)/2, w:right-left, h:bottom-top, rotation:0, members};
  }

  function place(x, y, angle, inward) {
    grip.style.left = x + "px";
    grip.style.top = y + "px";
    grip.style.setProperty("--stem", (angle + (inward ? 180 : 0)) + "deg");
    grip.hidden = false;
  }
  function position() {
    if (drag?.kind === "rotate") return;
    site = null;
    const box = selection();
    if (!box || !holder.clientWidth || !scale) { grip.hidden=true; return; }
    const canvas = $("canvas").getBoundingClientRect();
    const rect = space.getBoundingClientRect();
    const x = canvas.left-rect.left+box.cx*scale, y = canvas.top-rect.top+box.cy*scale;
    const visible = (u,v) => u >= holder.scrollLeft+14 && v >= holder.scrollTop+14 &&
      u <= holder.scrollLeft+holder.clientWidth-14 && v <= holder.scrollTop+holder.clientHeight-14;
    // Prefer the top edge. Fall back to another side or an inset grip for a
    // full-bleed image rather than leaving the control behind the viewport.
    for (const inward of [false,true]) for (const side of [0,180,90,270]) {
      const angle = box.rotation + side;
      const radius = (side%180 ? box.w : box.h)*scale/2 + (inward ? -29 : 29);
      if (radius < 19) continue;
      const u=x+Math.sin(angle*rad)*radius, v=y-Math.cos(angle*rad)*radius;
      if (!visible(u,v)) continue;
      site = {angle,radius,inward};
      place(u,v,angle,inward);
      return;
    }
    grip.hidden = true;
  }

  function begin(event) {
    const box = selection();
    if (!site || !box) return null;
    const rect = $("canvas").getBoundingClientRect();
    const x=rect.left+box.cx*scale, y=rect.top+box.cy*scale;
    const from = Math.atan2(event.clientY-y,event.clientX-x)/rad;
    const originals = new Map();
    for (const layer of $("canvas").querySelectorAll(".layer.selected"))
      originals.set(layer.dataset.object, {layer, transform:layer.style.transform, translate:layer.style.translate});
    if (originals.size !== box.members.length) return null;
    space.classList.add("rotating");
    return {kind:"rotate", base:S.revision, deck:docId, page:pageId,
      box, site, from, originals, delta:0, startX:event.clientX, startY:event.clientY};
  }
  function rotated(box, delta, visit) {
    const cos=Math.cos(delta*rad), sin=Math.sin(delta*rad);
    for (const {id,object:o} of box.members) {
      const dx=o.x+o.w/2-box.cx, dy=o.y+o.h/2-box.cy;
      visit(id,o,dx*(cos-1)-dy*sin,dx*sin+dy*(cos-1));
    }
  }
  function preview(d, event) {
    const {cx,cy,rotation} = d.box;
    const dx=event.clientX-d.rect.left-cx*d.scale, dy=event.clientY-d.rect.top-cy*d.scale;
    if (Math.hypot(dx,dy)<4) return;
    const raw = Math.atan2(dy,dx)/rad-d.from;
    const step = event.shiftKey ? 15 : 0.1;
    const snapped = Math.round((rotation+raw)/step)*step;
    d.delta = Math.hypot(event.clientX-d.startX,event.clientY-d.startY)<2 ? 0 :
      round(norm(snapped-rotation+180)-180);
    rotated(d.box,d.delta,(id,o,x,y)=>{
      const {layer,transform} = d.originals.get(id);
      layer.style.transform=transform+" rotate("+d.delta+"deg)";
      if(d.box.members.length>1) layer.style.translate=x+"px "+y+"px";
    });
    const rect=space.getBoundingClientRect(), angle=d.site.angle+d.delta;
    const x=d.rect.left-rect.left+cx*d.scale+Math.sin(angle*rad)*d.site.radius;
    const y=d.rect.top-rect.top+cy*d.scale-Math.cos(angle*rad)*d.site.radius;
    place(x,y,angle,d.site.inward);
    label.textContent = round(norm(rotation+d.delta))+"°";
    label.hidden = false;
    label.style.left = Math.max(holder.scrollLeft+35, Math.min(x+48,holder.scrollLeft+holder.clientWidth-35))+"px";
    label.style.top = Math.max(holder.scrollTop+15, Math.min(y-18,holder.scrollTop+holder.clientHeight-15))+"px";
  }
  function end(d) {
    for (const {layer,transform,translate} of d.originals.values()) {
      layer.style.transform=transform;
      layer.style.translate=translate;
    }
    space.classList.remove("rotating");
    label.hidden = true;
    position();
  }
  function commit({deck,page,base,box,delta}) {
    if (!delta || docId!==deck || pageId!==page) return;
    if (base!==S.revision) return toast("页面已更新，请重新旋转");
    const changes=[];
    rotated(box,delta,(id,o,dx,dy)=>{
      if (Math.abs(dx)>0.00005) changes.push(set(ep(id,"x"),round(o.x+dx)));
      if (Math.abs(dy)>0.00005) changes.push(set(ep(id,"y"),round(o.y+dy)));
      changes.push(set(ep(id,"rotation"),round(norm(o.rotation+delta))));
    });
    return edit(changes,base);
  }
  function step(delta) {
    const box=selection();
    if (!box || drag || sending) return;
    return commit({deck:docId,page:pageId,base:S.revision,box,delta});
  }
  grip.onkeydown = e => {
    if (e.ctrlKey || e.altKey || e.metaKey || !["ArrowLeft","ArrowRight","Enter"," "].includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat) step((e.key==="ArrowLeft"?-1:1)*(e.shiftKey ? 15 : 1));
  };
  holder.addEventListener("scroll",position,{passive:true});
  return {begin, preview, end, commit, position, step};
})();

// A native color input remains the value owner, including for assistive technology.
// Keep recent choices local to this window and never put them in a presentation.
const StudioPalette = (() => {
  const standard = ["#c00000","#ff0000","#ff9900","#ffff00","#92d050",
    "#00b050","#00b0f0","#0070c0","#002060","#7030a0"];
  const recent=[];
  function shades(accent) {
    const base=["#ffffff","#000000","#e7e9ec","#203864",accent,
      "#ed7d31","#8492a6","#ffc000","#5b9bd5","#70ad47"];
    const blend=(color,ratio)=>{
      const parts=color.slice(1).match(/../g);
      return "#"+parts.map(v=>Math.round(parseInt(v,16)*(1-Math.abs(ratio))+
        255*Math.max(0,ratio)).toString(16).padStart(2,"0")).join("");
    };
    const rows=base.slice();
    for(let i=0;i<5;i++) {
      base.forEach((color,j)=>{
        const ratios=j===0||j===2?[-.05,-.15,-.25,-.4,-.55]:
          j===1||j===3?[.55,.4,.3,.2,.1]:[.8,.6,.4,-.25,-.5];
        rows.push(blend(color,ratios[i]));
      });
    }
    return rows;
  }
  function remember(color) {
    const old=recent.indexOf(color);
    if(old!==-1)recent.splice(old,1);
    recent.unshift(color);
    recent.length=Math.min(10,recent.length);
  }
  function bind(input, name, noFill) {
    input.setAttribute("aria-haspopup","dialog");
    input.setAttribute("aria-expanded","false");
    input.title=name+" · 选择预设颜色或自定义颜色";
    input.addEventListener("change",()=>remember(input.value));
    let menu,closeOnClick=false;
    input.addEventListener("pointerdown",()=>{ closeOnClick=!!menu?.matches(":popover-open"); });
    input.addEventListener("keydown",e=>{
      if(!["Enter"," ","ArrowDown"].includes(e.key))return;
      e.preventDefault();e.stopImmediatePropagation();
      closeOnClick=false;
      input.click();
    });
    input.addEventListener("click",e=>{
      e.preventDefault();
      if(closeOnClick || menu?.matches(":popover-open")) {
        closeOnClick=false;
        if(menu?.matches(":popover-open"))menu.hidePopover();
        return;
      }
      const popup=nodes("div","","studio-palette");
      menu=popup;
      popup.popover="auto";
      popup.setAttribute("role","dialog");
      popup.setAttribute("aria-label",name+"色板");
      const finish=()=>popup.hidePopover();
      function select(color) {
        finish();
        input.value=color;
        input.dispatchEvent(new Event("change",{bubbles:true}));
      }
      const heading=nodes("div",name,"palette-title");
      const code=nodes("span",input.value.toUpperCase());
      heading.append(code);
      popup.append(heading);
      const group=(title,colors)=>{
        const grid=nodes("div","","palette-grid");
        grid.setAttribute("role","group");
        grid.setAttribute("aria-label",title);
        for(const hex of colors) {
          const cell=nodes("button","","palette-swatch");
          cell.type="button";
          cell.title=hex.toUpperCase();
          cell.dataset.hex=hex;
          cell.setAttribute("aria-label",title+" "+cell.title);
          cell.setAttribute("aria-pressed",String(hex===input.value && !input.classList.contains("unfilled")));
          cell.style.backgroundColor=hex;
          cell.onpointerenter=cell.onfocus=()=>{ code.textContent=cell.title; };
          cell.onclick=()=>select(hex);
          grid.append(cell);
        }
        popup.append(nodes("div",title,"palette-caption"),grid);
      };
      const accent=S.deck.theme?.accent?.toLowerCase();
      group("主题颜色",shades(/^#[a-f0-9]{6}$/.test(accent)?accent:"#2463d4"));
      group("标准颜色",standard);
      if(recent.length) group("最近使用",recent);
      if(noFill) {
        const empty=button("无填充",()=>{finish();return noFill();},"palette-empty");
        popup.append(empty);
      }
      const more=nodes("button","其他颜色…","palette-custom");
      more.type="button";
      more.onclick=()=>{
        finish();
        if(input.showPicker)input.showPicker();
        else {
          const picker=nodes("input");
          picker.type="color";picker.value=input.value;
          picker.onchange=()=>select(picker.value);
          picker.click();
        }
      };
      popup.append(more);
      // Keep this inside the text tools or a nested ribbon popover, so opening it
      // neither commits the active text range nor closes the containing sheet.
      const host=input.closest(".rt-tools,.details-sheet,#designBody");
      host.append(popup);
      const place=()=>{
        const r=input.getBoundingClientRect(), w=popup.offsetWidth, h=popup.offsetHeight;
        const left=Math.max(6,Math.min(r.left-8,innerWidth-w-6));
        const top=r.bottom+h+10<=innerHeight?r.bottom+5:Math.max(6,r.top-h-5);
        Object.assign(popup.style,{left:left+"px",top:top+"px"});
      };
      popup.onpointerdown=e=>e.preventDefault();
      popup.onkeydown=e=>{
        e.stopPropagation();
        if(e.key==="Escape"){
          e.preventDefault();finish();input.focus({preventScroll:true});return;
        }
        const buttons=[...popup.querySelectorAll("button")];
        const index=buttons.indexOf(document.activeElement);
        const n=({ArrowUp:-10,ArrowDown:10,ArrowLeft:-1,ArrowRight:1})[e.key];
        if(n) {
          e.preventDefault();
          buttons[Math.max(0,Math.min(buttons.length-1,index+n))].focus();
        }
      };
      popup.addEventListener("beforetoggle",ev=>{
        if(ev.newState==="closed") input.setAttribute("aria-expanded","false");
      });
      popup.ontoggle=ev=>{if(ev.newState==="closed")popup.remove();};
      popup.showPopover();
      input.setAttribute("aria-expanded","true");
      place();
      if(!e.detail) (popup.querySelector('[aria-pressed=true]')||popup.querySelector("button")).focus();
    });
  }
  return {bind};
})();
