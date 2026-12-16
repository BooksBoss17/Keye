"use strict";
// Read saved text only. Never insert model HTML, fetch remote assets or re-run a request.
const ReplyReader = (() => {
  const byId=id=>document.getElementById(id);
  const panel=byId("replyReader"), paper=byId("readerBody"), content=byId("readerText");
  let current=null, origin=null, size=18, raw=false, ticket=0;
  const key="keye.reader.font.v1";
  const limit=n=>Math.max(14,Math.min(32,n));
  try {const n=Number(localStorage.getItem(key));if(Number.isInteger(n)&&n>=14&&n<=32)size=n;} catch {}
  function el(tag,text,cls) {
    const node=document.createElement(tag);
    if (text!=null) node.textContent=text;
    if(cls) node.className=cls;
    return node;
  }
  const font=delta=>{
    size=limit(size+delta);
    panel.style.setProperty("--reader-font",size+"px");
    byId("readerSize").textContent=size;
    byId("readerMinus").disabled=size<=14;
    byId("readerPlus").disabled=size>=32;
    if(delta)try{localStorage.setItem(key,String(size))}catch{}
  };
  // A bounded subset of TeX rendered as native MathML. Preserve unfamiliar
  // notation as copyable text, rather than silently dropping a command.
  const symbols={alpha:"α",beta:"β",gamma:"γ",theta:"θ",phi:"φ",mu:"μ",rho:"ρ",sigma:"σ",pi:"π",omega:"ω",
    Delta:"Δ",Omega:"Ω",lambda:"λ",tau:"τ",epsilon:"ε",cdot:"·",times:"×",div:"÷",pm:"±",le:"≤",leq:"≤",
    ge:"≥",geq:"≥",approx:"≈",neq:"≠",infty:"∞",to:"→",rightarrow:"→",sum:"∑",int:"∫",partial:"∂",
    sin:"sin",cos:"cos",tan:"tan",log:"log",ln:"ln",nabla:"∇",delta:"δ"};
  function formula(source,display) {
    const fallback=()=>el("code",source,"reader-math-source");
    if(!source || source.length>800)return fallback();
    let i=0,depth=0;
    const m=(tag,...children)=>{
      const n=document.createElementNS("http://www.w3.org/1998/Math/MathML",tag);
      n.append(...children);return n;
    };
    const bad=()=>{throw Error("notation")};
    function atom(){
      if(++depth>20)bad();
      while(source[i]===" ")i++;
      let t=source[i++],node;
      if(!t || "}_^".includes(t))bad();
      if(t==="{"){node=row();if(source[i++]!=="}")bad();}
      else if(t==="\\"){
        const match=/^[a-zA-Z]+/.exec(source.slice(i));if(!match)bad();
        const cmd=match[0];i+=cmd.length;
        if(cmd==="frac"||cmd==="dfrac")node=m("mfrac",atom(),atom());
        else if(cmd==="sqrt"){if(source[i]==="[")bad();node=m("msqrt",atom());}
        else if(cmd==="vec")node=m("mover",atom(),m("mo","→"));
        else if(cmd==="text" || cmd==="mathrm"){
          const text=/^\{([^{}\\]*)\}/.exec(source.slice(i));if(!text)bad();
          i+=text[0].length;node=m("mtext",text[1]);
        } else if(Object.hasOwn(symbols,cmd))node=m(/^[a-zA-Zα-ωΑ-Ω]+$/u.test(symbols[cmd])?"mi":"mo",symbols[cmd]);
        else bad();
      }else node=m(/[0-9.]/.test(t)?"mn":/[a-zA-Zα-ωΑ-Ω]/u.test(t)?"mi":"mo",t);
      depth--;
      return node;
    }
    function row(){
      const out=m("mrow");
      while(i<source.length && source[i]!=="}"){
        if(/\s/.test(source[i])){i++;continue;}
        const base=atom();
        let sub,sup;
        while(source[i]==="_" || source[i]==="^"){
          if(source[i++]==="_"){if(sub)bad();sub=atom();}
          else{if(sup)bad();sup=atom();}
        }
        out.append(sub&&sup?m("msubsup",base,sub,sup):sub?m("msub",base,sub):sup?m("msup",base,sup):base);
      }
      return out;
    }
    try{
      const math=m("math",row());if(i!==source.length)bad();
      math.setAttribute("display",display?"block":"inline");
      math.setAttribute("aria-label",source);
      math.title=source;return math;
    }catch{return fallback();}
  }
  function inline(parent,text){
    const pattern=/`([^`\n]+)`|\*\*([^\n]+?)\*\*|\\\((.+?)\\\)|\$([^$\n]+)\$|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g;
    let last=0;
    for(const match of text.matchAll(pattern)){
      const [full,code,strong,tex,dollar,label,url]=match;
      parent.append(text.slice(last,match.index));
      if(code)parent.append(el("code",code));
      else if(strong)parent.append(el("strong",strong));
      else if(tex||dollar)parent.append(formula(tex||dollar,false));
      else parent.append(label," (",url,")");
      last=match.index+full.length;
    }
    parent.append(text.slice(last));
  }
  function render(text){
    const fragment=document.createDocumentFragment();
    const lines=text.replace(/\r\n?/g,"\n").split("\n");
    let list=null;
    for(let i=0;i<lines.length;i++){
      const line=lines[i],trim=line.trim();
      if(!trim){list=null;continue;}
      const bullet=/^\s*([-*+]|\d+[.)])\s+(.+)$/.exec(line);
      if(bullet){
        const tag=/^\d/.test(bullet[1])?"ol":"ul";
        if(!list || list.localName!==tag){
          list=el(tag);if(tag==="ol")list.start=parseInt(bullet[1],10);
          fragment.append(list);
        }
        const li=el("li");if(tag==="ol")li.value=parseInt(bullet[1],10);
        inline(li,bullet[2]);list.append(li);continue;
      }
      list=null;
      if(/^```/.test(trim)){
        const linesOfCode=[];while(++i<lines.length&&!/^```/.test(lines[i].trim()))linesOfCode.push(lines[i]);
        const pre=el("pre");pre.append(el("code",linesOfCode.join("\n")));fragment.append(pre);continue;
      }
      if(trim.startsWith("$$")||trim.startsWith("\\[")){
        const end=trim.startsWith("$$")?"$$":"\\]";
        let value=trim.slice(2);
        while(!value.endsWith(end) && i+1<lines.length)value+="\n"+lines[++i];
        if(value.endsWith(end)){
          const box=el("div",null,"reader-equation");box.append(formula(value.slice(0,-2).trim(),true));fragment.append(box);
        }else fragment.append(el("p",trim.slice(0,2)+value));
        continue;
      }
      const heading=/^(#{1,6})\s+(.+)$/.exec(trim);
      const target=el(heading?"h3":/^>\s/.test(trim)?"blockquote":"p");
      inline(target,heading?heading[2]:line.replace(/^>\s+/,""));fragment.append(target);
    }
    return fragment;
  }
  function paint(){
    const answer=current.answer;
    content.replaceChildren(raw?el("pre",answer,"reader-original"):render(answer));
    byId("readerRaw").textContent=raw?"排版阅读":"查看原文";
    byId("readerRaw").setAttribute("aria-pressed",String(raw));
    byId("readerCopy").textContent=current.reply?"复制答复":"复制留言";
  }
  function open(item,from){
    ++ticket;origin=from;raw=false;current=item;
    byId("readerMeta").textContent=item.header;
    byId("readerMeta").title=item.header;
    byId("readerTitle").textContent=item.reply?"答复全文":"留言全文";
    byId("readerQuestion").hidden=!item.reply;
    byId("readerQuestion").textContent=item.reply?item.question:"";
    byId("readerNote").textContent="";
    font(0);paint();
    if(!panel.open)panel.showModal();
    paper.scrollTop=0;paper.focus({preventScroll:true});
  }
  function fileChip(name){
    const chip=el("span",null,"api-file");
    chip.title=name;
    chip.setAttribute("role","listitem");
    const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
    svg.setAttribute("class","ui-icon");
    svg.setAttribute("aria-hidden","true");
    const use=document.createElementNS(svg.namespaceURI,"use");
    use.setAttribute("href","#i-notes");
    svg.append(use);
    const dot=name.lastIndexOf(".");
    const split=dot>0 && name.length-dot<=7 ? dot : name.length;
    chip.append(svg,el("span",name.slice(0,split),"api-file-name"));
    if(split<name.length)chip.append(el("span",name.slice(split),"api-file-type"));
    return chip;
  }
  function add(row,item,header,location){
    const question=String(item.message||""),reply=String(item.reply||"");
    const stats=item.context?.nativeResult;
    const details=stats?(stats.attachments?" · 已读取 "+stats.attachments+" 个附件":"")+" · "+stats.rounds+" 轮调用 · "+stats.previews+" 次预览"+(stats.tokens?" · "+stats.tokens+" tokens":""):"";
    const entry={question,reply,answer:reply||question,header:header+details};
    const head=el("div",null,"reader-heading");
    const meta=row.firstElementChild;
    const button=el("button",reply?"展开全文":"查看留言","read-reply");
    button.type="button";button.title=header+" · "+button.textContent;
    const inspect=()=>open(entry,button);
    button.addEventListener("click",inspect);
    head.append(meta,button);
    const previewOf=value=>value.length<=1000?value:value.slice(0,1000).replace(/[\ud800-\udbff]$/,"")+"…";
    const stamp=el("small",location,"reader-location");
    if(item.chatUpdated){
      const updated=new Date(item.chatUpdated*1000);
      stamp.textContent+=" · "+updated.toLocaleString("zh-CN",{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"});
      stamp.title="最后更新 "+updated.toLocaleString("zh-CN");
    }
    const files=item.context?.apiProfile && item.context.documentAttachments;
    let prompt=question;
    if(Array.isArray(files) && files.length && files.every(f=>typeof f?.name==="string")){
      const group=el("div",null,"api-sent-files");
      group.setAttribute("role","list");
      group.setAttribute("aria-label","已发送的附件");
      for(const f of files)group.append(fileChip(f.name));
      row.append(group);
      // Remove only the delivery suffix. A filename typed in the request is user text.
      const suffix=files.map(f=>f.name).join("\n");
      if(question===suffix)prompt="";
      else if(question.endsWith("\n"+suffix))prompt=question.slice(0,-suffix.length-1);
    }
    if(prompt)row.append(el("p",previewOf(prompt),"reader-prompt"));
    row.append(stamp,head);
    if(reply){
      const preview=el("div",null,"reader-preview");
      preview.append(render(previewOf(reply)));
      preview.title="点按查看全文";
      preview.onclick=()=>{if(!getSelection()?.toString())inspect()};
      row.append(preview);
    }
  }
  byId("readerCopy").onclick=async()=>{
    const epoch=ticket;
    try{
      await navigator.clipboard.writeText(current.answer);
      if(ticket===epoch)byId("readerNote").textContent="已复制";
    }catch{
      if(ticket!==epoch)return;
      raw=true;paint();
      const range=document.createRange();range.selectNodeContents(content);
      const selection=getSelection();selection.removeAllRanges();selection.addRange(range);
      byId("readerNote").textContent="已选中，请复制";
    }
  };
  byId("readerRaw").onclick=()=>{raw=!raw;paint();byId("readerNote").textContent="";};
  byId("readerMinus").onclick=()=>font(-2);
  byId("readerPlus").onclick=()=>font(2);
  byId("readerClose").onclick=()=>panel.close();
  panel.addEventListener("close",()=>{
    ++ticket;current=null;content.replaceChildren();byId("readerQuestion").textContent="";
    if(origin?.isConnected)origin.focus({preventScroll:true});
    origin=null;
  });
  return {add,fileChip,close:()=>{if(panel.open)panel.close()}};
})();
