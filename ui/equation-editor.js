// Independent of the current slide. The caller commits a returned expression in one undoable operation.
const StudioEquation = (() => {
  const {ns}=StudioRichText;
  const templates=[
    ["linear","𝑥","输入"],["fraction","½","分式"],["root","ⁿ√x","根式"],
    ["sup","x²","上标"],["sub","x₂","下标"],["both","x₂³","上下标"],
    ["integral","∫","积分"],["matrix","▦","矩阵"],
  ];
  function template(kind,seed,rows=2,cols=2){
    const doc=document.implementation.createDocument(ns,"m:oMath");
    const create=(name,...children)=>{
      const el=doc.createElementNS(ns,"m:"+name);el.append(...children);return el;
    };
    const variable=text=>create("r",create("t",text));
    const part=(name,text)=>create(name,variable(text));
    const prop=(name,value)=>{
      const el=create(name);el.setAttributeNS(ns,"m:val",value);return el;
    };
    let node;
    switch(kind){
      case "fraction":node=create("f",part("num",seed||"a"),part("den","b"));break;
      case "root":node=create("rad",create("radPr",prop("degHide","1")),part("deg",""),part("e",seed||"x"));break;
      case "both":node=create("sSubSup",part("e",seed||"x"),part("sub","i"),part("sup","2"));break;
      case "sub":node=create("sSub",part("e",seed||"x"),part("sub","i"));break;
      case "sup":node=create("sSup",part("e",seed||"x"),part("sup","2"));break;
      case "integral":node=create("nary",create("naryPr",prop("chr","∫"),prop("limLoc","undOvr")),
        part("sub","0"),part("sup","1"),part("e",seed||"x dx"));break;
      case "matrix":{
        const table=create("m");
        for(let i=0;i<rows;i++){
          const tr=create("mr");
          for(let j=0;j<cols;j++)tr.append(part("e",i===j?"1":"0"));
          table.append(tr);
        }
        node=create("d",create("dPr",prop("begChr","("),prop("endChr",")")),create("e",table));
        break;
      }
      default:node=variable(seed||"x");
    }
    doc.documentElement.append(node);
    return doc.documentElement;
  }
  const serialize=node=>new XMLSerializer().serializeToString(node);
  const leaves=root=>[...root.getElementsByTagNameNS(ns,"t")];
  function slotGroups(root){
    const groups=[];
    for(const [i,t] of leaves(root).entries()){
      const row=t.parentElement,parent=row.parentElement;
      const previous=groups.at(-1);
      // WPS can put each operator and italic variable in its own m:r within one denominator.
      if(previous && previous.last.nextElementSibling===row && row.localName==="r" &&
          previous.last.localName==="r" && previous.last.parentElement===parent &&
          row.getElementsByTagNameNS(ns,"t").length===1){
        previous.last=row;previous.nodes.push(t);previous.indices.push(i);
      }else groups.push({nodes:[t],indices:[i],last:row});
    }
    for(const g of groups)g.original=g.nodes.map(n=>n.textContent);
    return groups;
  }
  function writeSlot(g,value){
    // Reapply a diff to the original splits, so replacing a numerator never restyles its neighbors.
    const old=Array.from(g.original.join("")),now=Array.from(value);
    let a=0,z=0;
    while(a<old.length && a<now.length && old[a]===now[a])a++;
    while(z<old.length-a && z<now.length-a && old[old.length-z-1]===now[now.length-z-1])z++;
    let start=0,inserted=false;
    const replacement=now.slice(a,now.length-z).join("");
    for(const [i,node] of g.nodes.entries()){
      const end=start+Array.from(g.original[i]).length;
      const add=!inserted && (a<end || i===g.nodes.length-1);
      node.textContent=old.slice(start,Math.max(start,Math.min(a,end))).join("")+
        (add?replacement:"")+old.slice(Math.max(start,old.length-z),end).join("");
      if(add)inserted=true;
      start=end;
    }
  }
  function label(node,index) {
    for(let part=node.parentElement;part;part=part.parentElement){
      const role=part.localName, parent=part.parentElement;
      if(role==="e" && parent?.localName==="mr"){
        const col=[...parent.children].filter(n=>n.localName==="e").indexOf(part);
        const row=[...parent.parentElement.children].filter(n=>n.localName==="mr").indexOf(parent);
        return "第 "+(row+1)+" 行 "+(col+1)+" 列";
      }
      if(parent?.localName==="nary" && ["sub","sup","e"].includes(role))
        return {sub:"下限",sup:"上限",e:"被积式"}[role];
      if(role==="e" && parent?.localName==="rad")return "被开方数";
      if(role==="e" && /^s(Sup|Sub)/.test(parent?.localName||""))return "底数";
      const name={num:"分子",den:"分母",deg:"根指数",sub:"下标",sup:"上标",lim:"极限"}[role];
      if(name)return name;
    }
    return "公式文字 "+(index+1);
  }
  function open({xml="",seed="",standalone=false,font=StudioRichText.defaultFont}={}){
    const dialog=nodes("dialog","","eq-editor");
    dialog.setAttribute("aria-label",xml?"编辑公式":"插入公式");
    const header=nodes("div","","eq-head"),grid=nodes("div","","eq-templates"),
      preview=nodes("div","","eq-preview"),form=nodes("div","","eq-form"),
      error=nodes("div","","eq-error"),options=nodes("div","","eq-options"),
      footer=nodes("div","","eq-footer");
    const title=xml?"编辑公式":standalone?"插入独立公式":"插入行内公式";
    error.setAttribute("role","alert");
    const close=button("×",()=>dialog.close());
    close.setAttribute("aria-label","关闭公式编辑器");
    header.append(nodes("h2",title),close);
    preview.setAttribute("aria-label","公式预览");
    const accept=button(xml?"确定":"插入",submit,"primary");
    const cancel=button("取消",()=>dialog.close());
    footer.append(error,cancel,accept);
    const content=nodes("div","","eq-content");
    form.style.setProperty("--equation-font",StudioRichText.family(font));
    content.append(grid,preview,options,form);
    dialog.append(header,content,footer);
    document.body.append(dialog);
    let kind=xml?"original":"linear", result=null, root=xml?new DOMParser().parseFromString(xml,"application/xml").documentElement:null;
    let linear=seed, timer, seq=0, working=false, index=0, matrixRows=2, matrixCols=2;
    const original=xml?serialize(root):null;
    const choices=new Map(),fields=[];
    let groups=[];
    const nested=nodes("input");nested.type="checkbox";
    const nestLabel=nodes("label");
    const inSlot=nodes("span","嵌入当前输入项");
    nestLabel.append(nested,inSlot);
    nestLabel.title="勾选后选择模板，即可在当前输入项里插入另一种结构";
    for(const [k,symbol,name] of templates){
      const control=button("",()=>{
        if(working)return;
        error.textContent="";
        if(k!=="linear" && nested.checked && kind!=="linear" && root){
          const group=groups[index],target=group?.nodes[0],row=target?.parentElement;
          if(row?.localName!=="r" || row.getElementsByTagNameNS(ns,"t").length!==1){
            error.textContent="请选择单个文字项";return;
          }
          const subtree=template(k,group.nodes.map(n=>n.textContent).join(""),matrixRows,matrixCols);
          for(const t of group.nodes.slice(1))t.parentElement.remove();
          row.replaceWith(...subtree.children);
          nested.checked=false;kind="custom";
        }else{
          kind=k;index=0;
          root=k==="linear"?null:template(k,seed,matrixRows,matrixCols);
        }
        refresh();
      },"eq-template");
      control.dataset.template=k;control.title=name;control.setAttribute("aria-label",name);
      const icon=nodes("span",symbol);
      if(k==="fraction"){
        icon.className="eq-fraction-icon";icon.replaceChildren(nodes("i","a"),nodes("i","b"));
      }
      control.append(icon,nodes("small",name));grid.append(control);
      choices.set(k,control);
    }
    if(xml)options.append(button("还原原公式",reset));
    function reset(){
      kind="original";root=new DOMParser().parseFromString(xml,"application/xml").documentElement;
      index=0;nested.checked=false;refresh();
    }
    function highlight(){
      for(const t of preview.querySelectorAll("[data-leaf]"))
        t.classList.toggle("active",kind!=="linear"&&groups[index]?.indices.includes(Number(t.dataset.leaf)));
      for(const [i,input] of fields.entries())input.parentElement.classList.toggle("active",i===index);
      if(fields[index])inSlot.textContent="在"+fields[index].getAttribute("aria-label")+"中嵌套";
    }
    function draw(markup){
      const math=markup&&StudioComponent.officeFormula(markup,kind!=="linear");
      preview.replaceChildren();
      if(math){StudioRichText.styleFormula(math,font);preview.append(math);}
      if(!math?.textContent)preview.append(nodes("span","公式预览","muted"));
      highlight();
    }
    function previewText(){
      clearTimeout(timer);
      const version=++seq;
      timer=setTimeout(async()=>{
        try {
          const data=await api("/api/equation",{text:linear});
          if(seq===version&&kind==="linear")draw(data.omml);
        } catch(e){if(seq===version)error.textContent=e.message;}
      },120);
    }
    function field(name,value,change){
      const label=nodes("label"),input=nodes("input");
      const i=fields.length;
      label.append(nodes("span",name),input);
      input.type="text";input.autocomplete="off";input.spellcheck=false;
      input.setAttribute("aria-label",name);input.dataset.slot=i;
      input.value=value;input.maxLength=16000;
      input.oninput=()=>{error.textContent="";change(input.value);};
      input.onfocus=()=>{index=i;highlight();};
      form.append(label);fields.push(input);return input;
    }
    function dimensions(text,value,fn){
      const select=nodes("select");select.setAttribute("aria-label",text);
      for(let n=1;n<=6;n++)select.add(new Option(n+" "+text,String(n),false,n===value));
      select.onchange=()=>{
        const old=leaves(root).map(t=>t.textContent),oldCols=matrixCols;
        fn(Number(select.value));root=template(kind,seed,matrixRows,matrixCols);
        leaves(root).forEach((t,i)=>{
          const x=i%matrixCols,y=Math.floor(i/matrixCols);
          if(x<oldCols && y*oldCols+x<old.length)t.textContent=old[y*oldCols+x];
        });
        refresh();
      };
      options.append(select);
    }
    function refresh(){
      clearTimeout(timer);seq++;error.textContent="";
      fields.length=0;form.replaceChildren();options.replaceChildren();
      for(const [name,control] of choices)control.setAttribute("aria-pressed",String(kind===name));
      form.classList.toggle("single",kind==="linear");
      form.classList.toggle("matrix",kind==="matrix");
      form.style.setProperty("--cols",String(matrixCols));
      const tableRows=root?[...root.getElementsByTagNameNS(ns,"m")].map(m=>m.getElementsByTagNameNS(ns,"mr").length):[];
      preview.style.setProperty("--rows",String(Math.max(1,...tableRows)));
      if(kind==="linear"){
        nested.checked=false;
        field("输入公式",linear,v=>{linear=v;previewText();}).placeholder="例如 (a+b)/c、x^2、x_1、\\sqrt{x}";
        options.append(nodes("small","输入 a/b 可生成上下分式，或选择上方模板。"));
        draw(null);previewText();
      }else{
        if(kind==="matrix"){
          dimensions("行",matrixRows,v=>matrixRows=v);
          dimensions("列",matrixCols,v=>matrixCols=v);
        }
        groups=slotGroups(root);
        if(groups.length>0){
          options.append(nestLabel);
          groups.forEach((g,i)=>{
            const t=g.nodes[0];
            const title=label(t,i);
            const input=field(title,g.original.join(""),v=>{
              writeSlot(g,v);
              if(title==="根指数"){
                const r=t.closest("deg")?.parentElement||t.parentElement.parentElement.parentElement;
                const hide=r.getElementsByTagNameNS(ns,"degHide")[0];
                if(hide)hide.setAttributeNS(ns,"m:val",v?"0":"1");
              }
              draw(serialize(root));
            });
            if(title==="根指数")input.placeholder="留空为平方根";
            if(kind==="matrix" && matrixCols>=4){
              input.previousElementSibling.textContent=(Math.floor(i/matrixCols)+1)+" , "+(i%matrixCols+1);
              input.title=title;
            }
          });
        }else error.textContent="此公式没有可编辑的文字项，可以选择模板替换。";
        draw(serialize(root));
      }
      if(xml)options.append(button("还原原公式",reset,"eq-reset"));
      const selected=fields[Math.min(index,fields.length-1)];
      if(selected){selected.focus();selected.select();}
    }
    preview.addEventListener("click",e=>{
      const node=e.target.closest("[data-leaf]"),control=node&&fields[groups.findIndex(g=>g.indices.includes(Number(node.dataset.leaf)))];
      if(control){control.focus();control.select();}
    });
    async function submit(){
      if(working)return;
      if(kind==="linear" && !linear.trim()){error.textContent="请填写公式";fields[0].focus();return;}
      if(kind!=="linear" && original && original===serialize(root)){dialog.close();return;}
      if(kind!=="linear"){
        const empty=fields.find(i=>!i.value.trim() && i.getAttribute("aria-label")!=="根指数");
        if(empty){error.textContent="请填写"+empty.getAttribute("aria-label");empty.focus();return;}
      }
      working=true;accept.disabled=true;
      try{
        const data=await api("/api/equation",kind==="linear"?{text:linear,validate:true}:{omml:serialize(root),validate:true});
        if(!dialog.open)return;
        result=data;
        dialog.close();
      }catch(e){error.textContent=e.message;}
      finally{working=false;accept.disabled=false;}
    }
    dialog.addEventListener("keydown",e=>{
      if(e.isComposing)return;
      if(e.key==="Enter"&&e.target.tagName==="INPUT"&&e.target.type==="text"){
        e.preventDefault();
        if(e.ctrlKey||index===fields.length-1)submit();
        else {fields[index+1].focus();fields[index+1].select();}
      }
      e.stopPropagation();
    });
    const done=new Promise(resolve=>{
      dialog.addEventListener("close",()=>{
        clearTimeout(timer);seq++;dialog.remove();resolve(result);
      },{once:true});
    });
    dialog.showModal();refresh();return done;
  }
  return {open};
})();
