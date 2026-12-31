// Controlled contenteditable: DOM selection uses UTF-16 offsets, documents use stable paragraph/run IDs.
// A formula, a soft break and the boundary between paragraphs each occupy one editing position.
const StudioTextEditor = (() => {
  const {id,create,mount,populate,fit}=StudioRichText;
  const props=["font","latin","size","color","bold","italic","underline","shift","tracking"];
  const styleOf=r=>Object.fromEntries(props.filter(k=>r&&r[k]!==undefined).map(k=>[k,r[k]]));
  const length=r=>r.kind==="text"?r.text.length:1;
  const total=p=>p.runs.reduce((n,r)=>n+length(r),0);
  const size=doc=>doc.paragraphs.reduce((n,p)=>n+total(p)+1,-1);
  const clone=structuredClone;
  const caret=n=>({start:n,end:n});
  const plain=(doc,math="\ufffc")=>doc.paragraphs.map(p=>p.runs.map(r=>r.kind==="math"
    ? (typeof math==="function"?math(r):math):r.kind==="break"?"\v":r.text).join("")).join("\n");
  let current=null;
  const fonts={
    [StudioRichText.defaultFont]:"微软雅黑 / Times New Roman",
    "system-ui":"系统字体","Microsoft YaHei":"微软雅黑","宋体":"宋体","Times New Roman":"Times New Roman",
    "华文细黑":"华文细黑","黑体":"黑体",KaiTi:"楷体","仿宋":"仿宋",Arial:"Arial",Calibri:"Calibri",
    "Cambria Math":"Cambria Math","Noto Sans SC":"思源黑体（内置）","Noto Serif SC":"思源宋体（内置）",
    "LXGW WenKai":"霞鹜文楷（内置）","Ma Shan Zheng":"马善政毛笔楷书（内置）",
    Carlito:"Carlito（内置）","Comic Neue":"Comic Neue（内置）","STIX Two Math":"STIX Two Math（内置）",serif:"衬线",
  };
  const fontName=name=>/^simsun$/i.test(name)?"宋体":name==="楷体"?"KaiTi":name||"system-ui";
  const fontChoices=name=>Object.hasOwn(fonts,fontName(name))?fonts:{...fonts,[name]:name};
  function at(doc,n){
    for(const [i,p] of doc.paragraphs.entries()){
      const count=total(p);
      if(n<=count || i===doc.paragraphs.length-1)return {i,p,offset:Math.min(Math.max(0,n),count)};
      n-=count+1;
    }
  }
  function position(doc,i){
    return doc.paragraphs.slice(0,i).reduce((n,p)=>n+total(p)+1,0);
  }
  function runAt(p,offset){
    let start=0;
    for(const [i,r] of p.runs.entries()){
      const end=start+length(r);
      if(offset<end || offset===end && (r.kind==="text"||i===p.runs.length-1))
        return {r,i,start,end};
      start=end;
    }
    return {r:p.runs.at(-1),i:p.runs.length-1,start,end:start};
  }
  function split(runs,offset){
    const left=[],right=[];
    for(const r of runs){
      const width=length(r);
      if(offset>=width)left.push(r);
      else if(offset<=0)right.push(r);
      else{
        left.push({...r,text:r.text.slice(0,offset)});
        right.push({...r,id:id(),text:r.text.slice(offset)});
      }
      offset-=width;
    }
    return [left,right];
  }
  function replace(doc,range,value,pending={}){
    const a=at(doc,range.start),b=at(doc,range.end),{r,start,end}=runAt(a.p,a.offset+(range.end>range.start?1:0));
    if(a.p.cell!==b.p.cell){
      toast("请在同一个单元格内改字或插入公式");
      return range.start;
    }
    const isText=typeof value==="string";
    // Keep the original ID even for a complete replacement within the same run.
    if(isText && a.p===b.p && r?.kind==="text" && b.offset<=end && !/[\n\v]/.test(value)
        && !Object.keys(pending).length){
      r.text=r.text.slice(0,a.offset-start)+value+r.text.slice(b.offset-start);
      return range.start+value.length;
    }
    const inherited={...styleOf(r),...pending};
    if("font" in pending)delete inherited.latin;
    const [left,tail]=split(a.p.runs,a.offset);
    const right=split(a.p===b.p?tail:b.p.runs,b.offset-(a.p===b.p?a.offset:0))[1];
    const first={...a.p,runs:left};
    const next=[first];
    if(isText){
      const rows=value.split("\n");
      for(const [i,line] of rows.entries()){
        if(i)next.push({...a.p,id:id(),runs:[]});
        for(const [j,text] of line.split("\v").entries()){
          const list=next.at(-1).runs;
          if(j)list.push({id:id(),kind:"break"});
          if(text)list.push({id:id(),kind:"text",...inherited,text});
        }
      }
    }else first.runs.push({id:id(),kind:"math",...inherited,omml:value.omml});
    next.at(-1).runs.push(...right);
    doc.paragraphs.splice(a.i,b.i-a.i+1,...next);
    return range.start+(isText?value.length:1);
  }
  function format(doc,range,style,paragraph=false){
    const a=at(doc,range.start),b=at(doc,range.end);
    for(let i=a.i;i<=b.i;i++){
      const p=doc.paragraphs[i];
      if(paragraph){
        if(i!==a.i && i===b.i && b.offset===0)continue;
        Object.assign(p,style);if(style.line)delete p.linePt;
        continue;
      }
      const from=i===a.i?a.offset:0,to=i===b.i?b.offset:total(p);
      if(to===from)continue;
      const [left,tail]=split(p.runs,from);
      const [middle,right]=split(tail,to-from);
      for(const r of middle){
        if(r.kind==="break")continue;
        Object.assign(r,style);
        if("font" in style)delete r.latin;
      }
      p.runs=[...left,...middle,...right];
    }
  }
  function textOffset(body,doc,node,index){
    if(node===body)return Math.min(size(doc),position(doc,index));
    const element=node.nodeType===3?node.parentElement:node;
    const parent=element?.closest(".rt-paragraph");
    if(!parent||!body.contains(parent))return null;
    const i=doc.paragraphs.findIndex(p=>p.id===parent.dataset.paragraph);
    if(i<0)return null;
    const p=doc.paragraphs[i],first=position(doc,i);
    if(node===parent)return first+p.runs.slice(0,index).reduce((n,r)=>n+length(r),0);
    const run=element.closest("[data-run]");
    let n=first;
    for(const r of p.runs){
      if(r.id===run?.dataset.run){
        if(r.kind!=="text")return n+(index?1:0);
        const dom=document.createRange();
        dom.setStart(run,0);dom.setEnd(node,index);
        return n+Math.min(length(r),dom.toString().length);
      }
      n+=length(r);
    }
    return n;
  }
  function boundary(body,doc,n){
    const {p,i,offset}=at(doc,n);
    const row=doc.grid?body.querySelectorAll(".rt-paragraph")[i]:body.children[i];
    let k=0;
    for(const [j,r] of p.runs.entries()){
      const span=row.children[j],len=length(r);
      if(r.kind==="text" && span?.firstChild && offset<=k+len)
        return [span.firstChild,offset-k];
      if(offset===k)return [row,j];
      k+=len;
    }
    return [row,p.runs.length];
  }
  function read(c){
    const s=getSelection();
    if(!s.rangeCount || !c.body.contains(s.anchorNode) || !c.body.contains(s.focusNode) || c.composing)
      return c.range;
    const x=textOffset(c.body,c.doc,s.anchorNode,s.anchorOffset);
    const y=textOffset(c.body,c.doc,s.focusNode,s.focusOffset);
    if(x!==null&&y!==null){
      const start=Math.min(x,y),end=Math.max(x,y);
      if(c.range.start!==start||c.range.end!==end)c.pending={};
      c.range={start,end};
    }
    return c.range;
  }
  function restore(c){
    if(current!==c || !c.body.isConnected || c.composing)return;
    c.body.focus({preventScroll:true});
    const selection=getSelection(),dom=document.createRange();
    dom.setStart(...boundary(c.body,c.doc,c.range.start));
    dom.setEnd(...boundary(c.body,c.doc,c.range.end));
    selection.removeAllRanges();selection.addRange(dom);
    c.sync?.();
  }
  function draw(c){
    populate(c.body,c.doc,c.object,true);fit(c.body);
    restore(c);
    const dirty=JSON.stringify(c.doc)!==c.initial;
    c.box.classList.toggle("rt-modified",dirty);
    updateSaveStatus();
    c.sync?.();
  }
  const snapshot=c=>({doc:clone(c.doc),range:{...c.range}});
  function change(c,fn,typing=false){
    if(current!==c || c.composing)return;
    const old=snapshot(c);
    fn();
    if(JSON.stringify(c.doc)!==JSON.stringify(old.doc)){
      const now=performance.now();
      if(!typing || !c.typing || now-c.typing.time>750 || c.typing.at!==old.range.start ||
          old.range.start!==old.range.end){
        c.undo.push(old);
        if(c.undo.length>60)c.undo.shift();
      }
      c.typing=typing?{at:c.range.start,time:now}:null;
      c.redo=[];
    }
    draw(c);
  }
  function history(c,redo=false){
    const from=redo?c.redo:c.undo,to=redo?c.undo:c.redo;
    if(!from.length)return;
    to.push(snapshot(c));
    Object.assign(c,from.pop(),{pending:{},typing:null});draw(c);
  }
  function insertText(c,text,typing=false){
    const clean=text.replace(/\r\n?/g,"\n").replace(/[\x00-\x08\x0c\x0e-\x1f]/g,"");
    change(c,()=>{
      c.range=caret(replace(c.doc,c.range,clean,c.pending));
      c.pending={};
    },typing);
  }
  function erase(c,backward,word=false){
    const range={...c.range};
    if(range.start===range.end){
      const text=plain(c.doc);
      const segments=new Intl.Segmenter("zh",{granularity:word?"word":"grapheme"}).segment(text);
      const item=segments.containing(range.start-(backward?1:0));
      if(!item)return;
      if(backward)range.start=item.index;
      else range.end=item.index+item.segment.length;
    }
    change(c,()=>{c.range=caret(replace(c.doc,range,""));});
  }
  function state(c){
    const {p,offset}=at(c.doc,c.range.start);
    let point=offset;
    if(c.range.end>c.range.start && point<total(p))point++;
    const {r,start}=runAt(p,point);
    const style={font:c.object.font,size:c.object.size,bold:c.object.bold,color:c.object.color,
      align:p.align||c.object.align,line:p.line||1.15,...styleOf(r)};
    if(r?.latin && r.kind==="text" && /^[A-Za-z0-9]$/.test(r.text[Math.max(0,point-start-1)]||""))style.font=r.latin;
    return {...style,...c.pending};
  }
  function apply(c,style,para=false){
    if(current!==c || c.composing)return;
    if(!para && c.range.start===c.range.end){
      c.pending={...c.pending,...style};restore(c);
    }else change(c,()=>format(c.doc,c.range,style,para));
  }
  function toggle(c,key){
    const value=state(c);
    if(key==="sup"||key==="sub"){
      const shift=key==="sup"?.32:-.22;
      apply(c,{shift:value.shift*shift>0?0:shift});
    }else apply(c,{[key]:!value[key]});
  }
  async function formula(c,ident){
    if(current!==c || c.modal || c.composing)return;
    read(c);
    let target;
    if(ident){
      target=c.doc.paragraphs.flatMap(p=>p.runs).find(r=>r.id===ident&&r.kind==="math");
      if(!target)return;
    }
    const seed=target?"":plain(c.doc).slice(c.range.start,c.range.end).replace(/[\n\v\ufffc]/g," ");
    c.modal=true;
    let data;
    const font = target ? target.font || c.object.font : c.pending.font || StudioRichText.defaultFont;
    try {data=await StudioEquation.open({xml:target?.omml,seed,font});}
    finally{c.modal=false;}
    if(current!==c)return;
    if(!data){restore(c);return;}
    change(c,()=>{
      if(target)target.omml=data.omml;
      else c.range=caret(replace(c.doc,c.range,data,{...c.pending,font}));
      c.pending={};
    });
  }
  function bind(c){
    const {body}=c;
    const options={signal:c.events.signal};
    document.addEventListener("selectionchange",()=>{
      if(current!==c || c.modal || c.composing || !body.contains(getSelection().anchorNode))return;
      read(c);c.sync?.();
    },options);
    body.addEventListener("beforeinput",event=>{
      if(c.composing||event.isComposing||event.inputType==="insertCompositionText")return;
      event.preventDefault();read(c);
      const type=event.inputType;
      if(type==="insertText"||type==="insertReplacementText")insertText(c,event.data||"",true);
      else if(type==="insertParagraph"||type==="insertLineBreak")insertText(c,type==="insertParagraph"?"\n":"\v");
      else if(type.startsWith("delete"))erase(c,!type.endsWith("Forward"),type.includes("Word"));
      else if(type==="historyUndo"||type==="historyRedo")history(c,type==="historyRedo");
      else if(type==="formatBold" || type==="formatItalic" || type==="formatUnderline")toggle(c,type.slice(6).toLowerCase());
    },options);
    body.addEventListener("compositionstart",()=>{read(c);c.composing=true;},options);
    body.addEventListener("compositionend",e=>{
      if(current!==c)return;
      c.composing=false;
      if(e.data)insertText(c,e.data);else draw(c);
    },options);
    body.addEventListener("paste",e=>{
      e.preventDefault();e.stopPropagation();read(c);
      const value=e.clipboardData?.getData("text/plain");
      if(value)insertText(c,value);
    },options);
    for(const name of ["copy","cut"])body.addEventListener(name,e=>{
      read(c);
      if(c.range.start===c.range.end)return;
      const text=plain(c.doc),expr=[...body.querySelectorAll(".rt-math")];
      let i=text.slice(0,c.range.start).split("\ufffc").length-1;
      const value=text.slice(c.range.start,c.range.end).replace(/\ufffc/g,()=>expr[i++]?.innerText||"").replace(/\v/g,"\n");
      e.preventDefault();e.clipboardData.setData("text/plain",value);
      if(name==="cut")erase(c,true);
    },options);
    body.addEventListener("drop",e=>{e.preventDefault();e.stopPropagation();},options);
    body.addEventListener("dragstart",e=>e.preventDefault(),options);
    body.addEventListener("click",e=>{
      const eq=e.target.closest(".rt-math");
      if(eq){e.preventDefault();formula(c,eq.dataset.run);}
    },options);
    body.addEventListener("keydown",e=>{
      if(e.isComposing||c.composing)return;
      const ctrl=e.ctrlKey||e.metaKey,key=e.key.toLowerCase();
      if((ctrl&&["s","o"].includes(key))||key==="f5")return;
      e.stopPropagation();read(c);
      const action=()=>{
        if(key==="escape")finish(false);
        else if(key==="enter"&&ctrl)finish(true);
        else if(key==="enter")insertText(c,e.shiftKey?"\v":"\n");
        else if(key==="tab")insertText(c,"\t");
        else if(key==="backspace"||key==="delete")erase(c,key==="backspace",ctrl);
        else if(ctrl&&key==="a"){
          if(c.doc.grid){
            const cell=at(c.doc,c.range.start).p.cell;
            const i=c.doc.paragraphs.findIndex(p=>p.cell===cell);
            const j=c.doc.paragraphs.findLastIndex(p=>p.cell===cell);
            c.range={start:position(c.doc,i),end:position(c.doc,j)+total(c.doc.paragraphs[j])};
          }else c.range={start:0,end:size(c.doc)};
          restore(c);
        }
        else if(ctrl&&["b","i","u"].includes(key))toggle(c,{b:"bold",i:"italic",u:"underline"}[key]);
        else if(ctrl&&["z","y"].includes(key))history(c,key==="y"||e.shiftKey);
        else if(e.altKey&&key==="=")formula(c);
        else return false;
        return true;
      };
      if(action())e.preventDefault();
    },options);
    document.addEventListener("pointerdown",e=>{
      if(c.modal||body.contains(e.target)||c.tools?.contains(e.target)||e.target.closest("#textTool,#shapeTool,#designToggle"))return;
      if(body.parentElement?.contains(e.target) && e.button===0){
        if(!c.composing) {
          e.preventDefault();
          pointCaret(c,e);
          restore(c);
        }
        return;
      }
      // Keep the local text selection when folding the ribbon or stopping a remote task.
      if(e.target.closest("#agentStop,#focusEdit")){e.preventDefault();return;}
      if(e.target.closest(".insert-menu"))return;
      if(e.target.closest("#undo,#redo") && (c.undo.length||c.redo.length)){
        e.preventDefault();return;
      }
      if(c.composing){body.blur();if(c.composing)return;}
      finish(true);
    },{capture:true,...options});
  }
  function tools(host){
    const c=current;
    const pane=nodes("section","","rt-tools");
    c.tools=pane;
    const heading=nodes("div","","rt-heading");
    const count=nodes("span","","rt-count");
    heading.append(nodes("h3","编辑文字"),count);
    const fontRow=nodes("div","","rt-fonts"),font=nodes("select"),
      pt=nodes("input"),color=nodes("input");
    for(const [name,label] of Object.entries(fonts))font.add(new Option(label,name));
    font.onchange=()=>apply(c,{font:font.value});
    pt.type="number";pt.min=1;pt.max=1000;pt.step=.5;pt.inputMode="decimal";
    pt.onchange=()=>{
      const n=Number(pt.value);
      if(n>=1&&n<=1000)apply(c,{size:n});else restore(c);
    };
    color.type="color";color.onchange=()=>apply(c,{color:color.value});
    StudioPalette.bind(color,"文字颜色");
    for(const [name,input] of [["字体",font],["字号",pt],["文字颜色",color]]){
      input.title=name;input.setAttribute("aria-label",name);fontRow.append(input);
      input.onkeydown=e=>{
        if(e.key==="Enter"&&!e.isComposing){e.preventDefault();input.blur();restore(c);}
      };
    }
    const chars=nodes("div","","rt-chars"),controls=new Map();
    for(const [key,text,name] of [["bold","B","加粗"],["italic","I","斜体"],["underline","U","下划线"],
        ["sup","x²","上标"],["sub","x₂","下标"]]){
      const el=button(text,()=>toggle(c,key));
      el.title=name;el.setAttribute("aria-label",name);el.dataset.style=key;controls.set(key,el);
      chars.append(el);
    }
    const para=nodes("div","","rt-para"),align=nodes("select"),line=nodes("select");
    align.title="段落对齐";align.setAttribute("aria-label",align.title);
    for(const [key,text] of Object.entries({left:"左对齐",center:"居中",right:"右对齐",justify:"两端对齐"}))
      align.add(new Option(text,key));
    align.onchange=()=>apply(c,{align:align.value},true);
    line.title="行距";line.setAttribute("aria-label",line.title);
    for(const n of [1,1.15,1.25,1.5,1.75,2,2.5,3])line.add(new Option(n+" 倍行距",String(n)));
    line.onchange=()=>apply(c,{line:Number(line.value)},true);
    para.append(align,line);
    const eq=button("＋ 插入行内公式",()=>formula(c),"rt-add-formula");
    eq.title="在光标处插入公式或替换所选文字  Alt+=";
    const tip=nodes("p","单击公式可编辑。Enter 分段，Shift+Enter 换行。","rt-tip");
    const row=nodes("div","","rt-done");
    row.append(button("取消",()=>finish(false)),button("完成",()=>finish(true),"primary"));
    pane.append(heading,fontRow,chars,nodes("h3","段落"),para,eq,tip);
    if(c.doc.recovered)pane.append(nodes("p","旧文件仅保留了部分样式，请在完成前核对排版。","rt-note"));
    pane.append(row);
    pane.addEventListener("pointerdown",e=>{if(e.target.closest("button"))e.preventDefault();});
    pane.addEventListener("keydown",e=>{
      if(e.key==="Escape"){e.preventDefault();e.stopPropagation();restore(c);}
    });
    c.sync=()=>{
      const style=state(c);
      count.textContent=c.range.start===c.range.end?"光标处":"已选 "+(c.range.end-c.range.start);
      const family=fontName(style.font);
      if(![...font.options].some(o=>o.value===family))font.add(new Option(family,family));
      if(document.activeElement!==font)font.value=family;
      font.title = font.selectedOptions[0]?.textContent || family;
      if(document.activeElement!==pt)pt.value=style.size;
      if(document.activeElement!==color)color.value=style.color;
      align.value=style.align;
      if(![...line.options].some(o=>o.value===String(style.line)))line.add(new Option(style.line+" 倍行距",String(style.line)));
      line.value=String(style.line);
      for(const [key,el] of controls){
        const active=key==="sup"?style.shift>0:key==="sub"?style.shift<0:!!style[key];
        el.setAttribute("aria-pressed",String(active));
      }
      $("undo").disabled=!c.undo.length;$("redo").disabled=!c.redo.length;
    };
    host.append(pane);host.scrollTop=0;c.sync();
  }
  function pointCaret(c,event){
    // The visual fills the box even when its editable lines only occupy the top.
    // Snap a click in the remaining padding to the nearest line.
    const {body,doc}=c;
    const rect=body.getBoundingClientRect();
    const x=Math.max(rect.left+1,Math.min(event.clientX,rect.right-1));
    const y=Math.max(rect.top+1,Math.min(event.clientY,rect.bottom-1));
    const range=document.caretRangeFromPoint(x,y);
    const offset=range && body.contains(range.startContainer)
      ? textOffset(body,doc,range.startContainer,range.startOffset) : null;
    c.range=caret(offset ?? (event.clientY<rect.top ? 0 : size(doc)));
    c.pending={};
  }
  function begin(oid,event){
    if(current)return;
    const box=$("canvas").querySelector('[data-object="'+oid+'"]'),object=obj(oid);
    if(!box || !object || !["text","formula"].includes(object.type))return;
    if(drag)stopPointer();
    if(!selected.includes(oid))choose([oid]);
    const doc=create(object),face=box.querySelector(":scope > .visual");
    if(!face)return;
    const oldFace=face.cloneNode(true);
    const body=mount(face,object,doc,true);
    body.setAttribute("role","textbox");body.setAttribute("aria-label","编辑文本框");
    body.setAttribute("aria-multiline","true");
    body.contentEditable="true";body.spellcheck=false;
    box.classList.add("rt-editing");
    const c=current={doc,initial:JSON.stringify(doc),box,body,oldFace,object,oid,
      path:ep(oid,"richText"),base:S.revision,
      range:caret(0),pending:{},undo:[],redo:[],events:new AbortController()};
    renderDesign();
    bind(c);
    if(event)pointCaret(c,event);
    else c.range={start:0,end:size(doc)};
    restore(c);
    if(event){
      const math=document.elementFromPoint(event.clientX,event.clientY)?.closest(".rt-math");
      if(math && body.contains(math))formula(c,math.dataset.run);
    }
  }
  function edits(c){
    const full=[set(c.path,c.doc)];
    const old=c.object.richText;
    if(!old || c.doc.paragraphs.length!==old.paragraphs.length)return full;
    const ops=[];
    for (const [i,p] of c.doc.paragraphs.entries()){
      const before=old.paragraphs[i];
      if(before.id!==p.id || p.runs.length!==before.runs.length)return full;
      const style={};
      for(const key of ["align","line"])if(p[key]!==before[key])style[key]=p[key];
      if(Object.keys(style).length)ops.push(set([...c.path,p.id],{style}));
      for(const [j,part] of p.runs.entries()){
        const prior=before.runs[j];
        if(part.id!==prior.id || part.kind!==prior.kind)return full;
        const change={},attrs={};
        for(const key of props){
          if(part[key]===prior[key])continue;
          if(part[key]===undefined)return full;
          attrs[key]=part[key];
        }
        if(Object.keys(attrs).length)change.style=attrs;
        if(part.kind==="text" && part.text!==prior.text){
          change.expected=prior.text;change.text=part.text;
        }else if(part.kind==="math" && part.omml!==prior.omml){
          change.expected=prior.omml;change.omml=part.omml;
        }
        if(Object.keys(change).length)ops.push(set([...c.path,part.id],change));
      }
    }
    // Structural edits (new IDs, splits, merges or inserted formulas) are always one atomic write.
    return ops.length && ops.length<=64?ops:full;
  }
  function finish(commit=true){
    const c=current;
    if(!c)return true;
    if(c.modal)return false;
    if(c.composing){c.body.blur();if(c.composing)return false;}
    const changed=commit && c.initial!==JSON.stringify(c.doc);
    current=null;
    c.events.abort();
    c.box.classList.remove("rt-editing","rt-modified");
    c.body.parentElement?.replaceWith(c.oldFace);
    updateSaveStatus();
    $("undo").disabled=!S.canUndo;$("redo").disabled=!S.canRedo;
    if(c.tools?.isConnected)panel();
    if(changed)return edit(edits(c),c.base);
    return true;
  }
  return {
    get dirty(){return !!current?.box.classList.contains("rt-modified");},
    get active(){return !!current;},get dialog(){return !!current?.modal;},
    begin,finish,tools,fontChoices,fontName,inline:()=>current&&formula(current),undo:redo=>current&&history(current,redo),
  };
})();

