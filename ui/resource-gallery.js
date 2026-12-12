"use strict";
// A read-only gallery. Only the open preview needs a running sandbox.
const KeyeResourceGallery=(()=>{
  const el=(tag,cls,text="")=>Object.assign(document.createElement(tag),{className:cls,textContent:text});
  function button(cls,text,label,handler){
    const control=el("button",cls,text);
    control.type="button";control.setAttribute("aria-label",label);
    control.onclick=handler;
    return control;
  }
  function create(root){
    let generation=0,items=[],current=null,grid=null,lastScroll=0;
    const scroller=root.closest(".prefs-main");
    function release(){
      if(current){
        current.remove();current=null;
      }
      generation++;
    }
    function stop(){
      release();
      grid=null;root.replaceChildren();
    }
    function back(index){
      release();
      root.replaceChildren(grid);
      scroller.scrollTop=lastScroll;
      grid.querySelectorAll("button")[index].focus({preventScroll:true});
    }
    function unavailable(card,box){
      if (!box.isConnected) return;
      const image=el("img","");image.src="/api/component-resources/cover/"+card.key;image.alt=card.name;
      box.replaceChildren(image);
      const hint=root.querySelector(".resource-help");
      if(hint)hint.textContent="此设备暂时无法互动，已显示示例画面。";
    }
    async function show(index){
      release();
      const ticket=generation,item=items[index],nav=el("div","resource-nav");
      const leave=button("resource-return","‹  全部资源","返回全部资源",()=>back(index));
      const previous=button("resource-arrow","‹","上一个预览",()=>show((index+items.length-1)%items.length));
      const next=button("resource-arrow","›","下一个预览",()=>show((index+1)%items.length));
      nav.append(leave,el("span","", (index+1)+" / "+items.length),previous,next);
      const stage=el("div","resource-stage");
      stage.append(el("span","prefs-note","正在载入预览…"));
      const detail=el("div","resource-detail");
      detail.append(nav,stage,el("h3","",item.name),el("p","resource-help prefs-note",item.hint));
      root.replaceChildren(detail);scroller.scrollTop=0;
      leave.focus({preventScroll:true});
      try{
        const [pack]=await Promise.all([
          api("/api/component-resources/demo/"+item.key),
          typeof StudioComponent==="undefined"?loadRenderer():null
        ]);
        if(ticket!==generation || !stage.isConnected)return;
        const frame=StudioComponent.create(pack.component,true,false,false,null,hash=>pack.assets[hash]);
        current=frame;
        frame.addEventListener("load",()=>{
          if(current===frame && frame.dataset.resourceError)unavailable(item,stage);
        });
        stage.replaceChildren(frame);
      }catch{
        if(ticket===generation)unavailable(item,stage);
      }
    }
    window.addEventListener("message",e=>{
      if(!current?.isConnected || current.contentWindow!==e.source || e.data?.type!=="keye-preview-unavailable")return;
      const item=items.find(i=>i.name===current.title);
      if(item)unavailable(item,current.parentElement);
    });
    async function browse(){
      stop();
      const ticket=generation;
      root.replaceChildren(el("p","prefs-note","正在读取预览…"));
      try{
        if(!items.length)items=await api("/api/component-resources");
        if(ticket!==generation || !root.isConnected)return;
        grid=el("div","resource-catalog");
        grid.append(el("p","prefs-note","点开画面试一试。制作幻灯片时，Agent 会自动选用所需资源。"));
        const list=el("div","resource-grid");
        for(const [index,item] of items.entries()){
          const card=button("resource-tile","","预览"+item.name,()=>{
            lastScroll=scroller.scrollTop;
            show(index);
          });
          const poster=el("img","");
          poster.alt="";poster.draggable=false;
          poster.src="/api/component-resources/cover/"+item.key;
          card.append(poster,el("strong","",item.name));
          list.append(card);
        }
        grid.append(list);root.replaceChildren(grid);
      }catch{
        if(ticket===generation)root.replaceChildren(el("p","prefs-note","未能读取资源预览，请重新打开设置。"));
      }
    }
    return {browse,stop};
  }
  return {create};
})();
