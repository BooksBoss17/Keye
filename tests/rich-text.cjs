/* Isolated Edge/WebView2 editing regression.
 * basic fixture: label = 甲乙丙丁 Alpha. WPS fixtures exercise a real imported inline fraction.
 * Only point this test at disposable local copies. */
const {chromium}=require(process.env.STUDIO_PLAYWRIGHT||"playwright-core");
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const [home,out]=process.argv.slice(2);
const scenario=process.env.CASE_NAME||"basic";
const report={scenario,results:[],errors:[]};
const dest=name=>path.join(out,path.basename(scenario).replace(/\W/g,"-")+"-"+name);
const ok=msg=>{report.results.push(msg);console.log("✓ "+msg);};
const sleep=n=>new Promise(r=>setTimeout(r,n));
let p,kb;
const box=id=>p.locator('#canvas [data-object="'+id+'"]');
const field=label=>p.locator('.eq-editor [aria-label="'+label+'"]');
const shot=label=>p.screenshot({path:dest(label+".png")});
const state=()=>p.evaluate(async()=>{const id=new URL(location.href).searchParams.get("deck");return (await fetch("/api/state/"+id)).json();});
async function enter(id,x=15,y=12){
  const b=await box(id).boundingBox();
  await p.mouse.dblclick(b.x+x,b.y+y,{delay:28});
  await p.locator("#canvas .rt-editing .rt-body").waitFor();
}
async function waitDone(){
  await p.locator(".rt-editing").waitFor({state:"detached"});
  await p.waitForFunction(()=>!sending && !document.querySelector("#saved").textContent.includes("正在同步"));
  await sleep(130);
}
async function leave(){
  const b=await p.locator("#canvas").boundingBox();
  await p.mouse.click(b.x+b.width*.93,b.y+b.height*.94);
  await waitDone();
}
async function select(start,end,index=0){
  await p.locator("#canvas .rt-editing .rt-text").nth(index).evaluate((el,[a,b])=>{
    const node=el.firstChild;
    getSelection().setBaseAndExtent(node,a,node,b);
  },[start,end]);
  await p.waitForTimeout(45);
}
async function equation(type){
  await p.click(".rt-tools .rt-add-formula");
  await p.locator(".eq-editor").waitFor();
  if(type!=="linear")await p.click('.eq-editor [data-template="'+type+'"]');
}
async function commitEq(){
  await p.click(".eq-footer .primary");
  await p.locator(".eq-editor").waitFor({state:"detached"});
  await sleep(35);
}
const words=()=>p.locator(".rt-editing .rt-body").innerText();
async function basic(){
  const original=(await state()).deck;
  await enter("label");
  await kb.press("Control+a");await kb.insertText("2026/12 · m/s");
  await kb.press("Shift+Enter");await kb.insertText("软换行");
  await kb.press("Enter");await kb.insertText("新的一段");
  await kb.press("Control+Enter");await waitDone();
  let o=(await state()).deck.slides.p1.elements.label;
  assert.equal(o.text,"2026/12 · m/s\n软换行\n新的一段");
  assert.equal(o.type,"text");assert.equal(o.richText.paragraphs.length,2);
  assert.equal(o.richText.paragraphs[0].runs[1].kind,"break");ok("dates, units, soft break, new paragraph");
  await p.click("#undo");await sleep(240);assert.deepEqual((await state()).deck,original);
  await enter("label");await kb.press("Control+a");await kb.insertText("取消后消失");await kb.press("Escape");
  await waitDone();assert.deepEqual((await state()).deck,original);ok("local cancel and document undo");
  await enter("label");await select(1,3);
  const cdp=await p.context().newCDPSession(p);
  await cdp.send("Input.imeSetComposition",{text:"hua",selectionStart:3,selectionEnd:3});
  await cdp.send("Input.imeSetComposition",{text:"滑",selectionStart:1,selectionEnd:1});
  await cdp.send("Input.insertText",{text:"滑块"});
  assert.equal((await words()).trim(),"甲滑块丁 Alpha");
  await kb.press("Control+z");assert.equal((await words()).trim(),"甲乙丙丁 Alpha");
  await kb.press("Control+y");assert.equal((await words()).trim(),"甲滑块丁 Alpha");ok("IME composition and local undo/redo");
  await select(1,3);
  await p.selectOption('.rt-tools select[aria-label=字体]',"宋体");
  await p.click('[data-style=bold]');await p.click('[data-style=italic]');await p.click('[data-style=underline]');
  const pt=p.locator('.rt-tools input[aria-label=字号]');
  await pt.fill("34");await pt.press("Enter");
  await p.locator('.rt-tools input[type=color]').fill("#b51842");
  await p.click('[data-style=sup]');
  await p.selectOption('.rt-tools [aria-label=段落对齐]',"center");
  await p.selectOption('.rt-tools [aria-label=行距]',"1.5");
  await shot('format');
  await p.click(".rt-done .primary");await waitDone();
  o=(await state()).deck.slides.p1.elements.label;
  const row=o.richText.paragraphs[0],part=row.runs.find(n=>n.text==="滑块");
  assert(part.bold&&part.italic&&part.underline&&part.shift>0);
  assert.equal(part.font,"宋体");assert.equal(part.color.toLowerCase(),"#b51842");assert.equal(part.size,34);
  assert.equal(row.align,"center");assert.equal(row.line,1.5);assert(!row.runs[0].bold);assert(!row.runs.at(-1).italic);
  ok("selection-only font, size, color, weight, slant, underline, scripts, spacing, alignment");
  await enter("label");
  await kb.press("Control+a");await kb.insertText("A B");await select(1,1);
  await equation("fraction");await field("分子").fill("12");await field("分母").fill("");
  await p.click(".eq-footer .primary");await p.locator(".eq-error").getByText(/分母/).waitFor();
  await field("分母").fill("3");await commitEq();
  assert.equal(await p.locator(".rt-editing mfrac").count(),1);
  await kb.insertText(" 且");await kb.press("End");await kb.insertText("C");
  await shot("inline");await leave();
  o=(await state()).deck.slides.p1.elements.label;
  assert.equal(o.type,"formula");assert.match(o.text,/^A\\frac\{12\}\{3\} 且 BC$/);
  ok("caret insertion, empty slot validation, text after formula");
  await enter("label",16,12);
  await p.click(".rt-editing .rt-math");await field("分子").fill("27");await commitEq();
  assert.equal(await p.locator(".rt-editing mfrac").textContent(),"273");
  await p.click("#undo");assert.equal(await p.locator(".rt-editing mfrac").textContent(),"123");
  await p.click("#redo");assert.equal(await p.locator(".rt-editing mfrac").textContent(),"273");
  await kb.press("Control+End");await kb.press("Shift+Enter");
  await equation("root");await field("根指数").fill("3");await field("被开方数").fill("8");await commitEq();
  assert.equal(await p.locator(".rt-editing mroot").count(),1);
  for(const [key,tag] of [["sub","msub"],["sup","msup"],["both","msubsup"],["integral","munderover"],["matrix","mtable"]]){
    await equation(key);
    if(key==="matrix"){
      await field("行").selectOption("3");await field("列").selectOption("3");
      await field("第 2 行 3 列").fill("7");
    }
    await commitEq();assert.equal(await p.locator(".rt-editing "+tag).count(),1);
  }
  await equation("fraction");await field("分母").focus();await p.locator(".eq-options input[type=checkbox]").check();
  await p.click('.eq-editor [data-template=root]');await field("被开方数").fill("y");await commitEq();
  assert.equal(await p.locator(".rt-editing mfrac msqrt").count(),1);
  await shot("templates");await kb.press("Control+s");await waitDone();await sleep(240);
  const written=await state();assert.equal(written.unsaved,false);await p.reload();
  await box("label").locator("mtable").waitFor();
  assert.deepEqual((await state()).deck,written.deck);ok("structured templates, nested radical, undo buttons and Ctrl+S");
  await p.click("#textTool");await p.locator(".insert-choice").filter({hasText:"公式"}).click();
  await p.locator(".eq-form input").fill("(a+b)/c");await commitEq();await sleep(225);
  const s=(await state()).deck.slides.p1;assert.equal(s.order.length,2);
  const single=s.order[1];assert(s.elements[single].omml.includes("<m:f>"));
  await box(single).dblclick({position:{x:8,y:8}});await field("分子").waitFor();
  await field("分母").fill("d");await commitEq();await sleep(240);
  assert((await state()).deck.slides.p1.elements[single].omml.includes(">d<"));
  ok("standalone structured equation and in-place edit");
}
async function wps(){
  const original=await state(),o=original.deck.slides.p1.elements;
  assert.equal(Object.keys(o).length,3);
  const reference=o["s1-2"],rs=reference.richText.paragraphs[0].runs;
  assert.equal(o["s1-3"].richText.paragraphs.length,2);
  assert.equal(o["s1-3"].richText.paragraphs[0].runs[1].kind,"break");
  await enter("s1-2",10,9);await select(0,5);await kb.insertText("Delta");
  await p.click(".rt-editing .rt-math");await field("分子").fill("142");await commitEq();
  await leave();const after=(await state()).deck.slides.p1.elements["s1-2"],next=after.richText.paragraphs[0].runs;
  assert.equal(rs.length,next.length);
  assert.equal(next[0].text,"Delta");assert.equal(next[0].bold,rs[0].bold);
  assert.deepEqual(rs.at(-1),next.at(-1));assert.equal(next.at(-1).color,rs.at(-1).color);
  assert.match(after.text,/142\}\{3\}/);await shot("wps");
  ok("WPS inline change and preserved orange neighbor");
  await enter("s1-2",10,9);await select(1,4);await equation("sup");await commitEq();await leave();
  assert.equal(await box("s1-2").locator(".rt-math").count(),2);
  const changed=(await state()).deck.slides.p1.elements["s1-2"];
  assert.equal(changed.richText.paragraphs[0].runs.at(-1).text,rs.at(-1).text);
  assert(changed.text.startsWith("Delt^{2}a"));ok("selection replaced with inline formula");
  await box("s1-4").dblclick();await p.locator(".eq-editor").waitFor();
  await p.keyboard.press("Escape");await p.locator(".eq-editor").waitFor({state:"detached"});
  assert.deepEqual((await state()).deck.slides.p1.elements["s1-4"],o["s1-4"]);ok("standalone WPS math Esc preserves XML");
}
async function legacy(){
  const before=await state(),obj=before.deck.slides.p1.elements["s1-6"];assert(obj.richText.recovered);
  await enter("s1-6",18,9);await leave();assert.deepEqual((await state()).deck,before.deck);
  await enter("s1-6",18,9);await select(2,3,1);await kb.insertText("滑");await leave();
  const next=(await state()).deck.slides.p1.elements["s1-6"];
  assert.equal(next.text,obj.text.replace("物","滑"));assert.equal(next.richText.paragraphs.length,2);
  assert.equal(await box("s1-6").locator("mfrac").count(),1);await shot("recovery");ok("legacy composite, no PPTX available");
}
async function table(){
  const before=(await state()).deck.slides.p14.elements["s14-5"];
  await enter("s14-5",100,16);assert.equal(await p.locator(".rt-editing .rt-cell").count(),14);
  await select(0,2);await kb.insertText("边界");await shot("table");
  await leave();
  const obj=(await state()).deck.slides.p14.elements["s14-5"];
  assert.equal(obj.richText.paragraphs[0].runs[0].text,"边界状态");
  assert.deepEqual(obj.richText.paragraphs.slice(1),before.richText.paragraphs.slice(1));
  assert.equal(await box("s14-5").locator(".rt-cell").count(),14);
  assert.equal(await box("s14-5").locator(".rt-math").count(),2);ok("table 14 cells and 2 inline expressions preserved");
}
(async()=>{
  let browser;
  try{
    if(process.env.STUDIO_CDP){
      for(let i=0;!browser&&i<65;i++){
        try{browser=await chromium.connectOverCDP(process.env.STUDIO_CDP,{timeout:800});}catch{await sleep(150);}
      }
      const context=browser.contexts()[0];p=context.pages()[0]||await context.waitForEvent("page");
    }else{
      browser=await chromium.launch({channel:"msedge",headless:true});
      p=await browser.newPage({viewport:{width:1450,height:920}});
    }
    p.setDefaultTimeout(5500);kb=p.keyboard;
    p.on("pageerror",e=>{report.errors.push(e.message);console.error(e.stack.slice(0,350));});
    if(!process.env.STUDIO_CDP){
     const url=new URL(JSON.parse(fs.readFileSync(path.join(home,"session.json"))).url);
     if (scenario==="basic" && !url.searchParams.has("deck")) {
     const headers={Authorization:"Bearer "+new URLSearchParams(url.hash.slice(1)).get("access"),"Content-Type":"application/json"};
     const send=async (route,body)=>{const res=await fetch(url.origin+route,{method:"POST",headers,body:JSON.stringify(body)});assert.ok(res.ok);return res.json()};
     const {id}=await send("/api/create",{title:"课件中的文字与公式"});
     const label={type:"text",name:"文字",x:40,y:80,w:850,h:300,text:"甲乙丙丁 Alpha",size:28,color:"#172d49",fill:"transparent",rotation:0,align:"left",bold:false,font:"system-ui"};
     await send("/api/edit/"+id,{op:"edit",request:crypto.randomUUID(),base:0,edits:[{path:["slides","p1","elements","label"],value:label},{path:["slides","p1","order"],value:["label"]}]});
     url.searchParams.set("deck",id);
     }
     await p.goto(url.href);
    }
    await p.locator("#canvas .layer").first().waitFor({timeout:16000});
    if(scenario==="basic"){
      const results=await p.evaluate(async()=>{
        const sample={type:"text",x:0,y:0,w:770,h:58,size:30,color:"#172d49",fill:"transparent",
          rotation:0,align:"left",bold:false,font:"Microsoft YaHei",name:"核对"};
        const frame=document.createElement("div");
        frame.style.cssText="position:fixed;left:-3000px;top:0;visibility:hidden";
        document.body.append(frame);
        try{
          const texts=["核对：内角70°与外角110°互补；三角形内角和为180°，答案正确。",
            "第一行\n第二行\n完整的第三行","短标题"];
          const items=texts.map(text=>({...sample,text}));
          const boxes=items.map(item=>Classpage.renderObject(item));
          frame.append(...boxes);
          frame.style.width="960px";frame.style.height="540px";
          boxes.forEach((box,i)=>box.dataset.object="item"+i);
          const slide={elements:Object.fromEntries(items.map((item,i)=>["item"+i,item])),
            steps:[{target:"item1",trigger:"click",effect:"in-Fade",delay:0,duration:.2}]};
          Classpage.animate(frame,slide,0,true);
          await document.fonts.ready;await new Promise(r=>requestAnimationFrame(r));
          Classpage.animate(frame,slide,1,true);
          Classpage.animate(frame,slide,0,true);
          Classpage.animate(frame,slide,1,true);
          return boxes.map((box,i)=>{
            const face=box.querySelector(".visual");
            return {dx:face.scrollWidth-face.clientWidth,dy:face.scrollHeight-face.clientHeight,
              value:parseFloat(face.style.fontSize),original:items[i].size,text:face.textContent===texts[i]};
          });
        }finally{frame.remove()}
      });
      assert(results.every(r=>r.text && r.original===30 && r.dx<=0 && r.dy<=0));
      assert(results[1].value<30 && results[2].value===30);
      ok("普通文本自动换行和手动换行不裁切，短标签和文稿字号保持不变");
      await basic();
    }
    else if(scenario==="both")await wps();
    else if(scenario==="old-frame16")await legacy();
    else if(scenario.includes("table."))await table();
    else throw Error("Unsupported test case");
    if(process.env.STUDIO_CDP){
      await p.click("#save");
      await p.waitForFunction(()=>document.querySelector("#saved").textContent.includes("已保存"));
    }
    assert.deepEqual(report.errors,[]);
    report.pass=true;
  }catch(e){
    console.error(e.stack.slice(0,540));if(p)await shot("failure").catch(()=>{});report.failure=String(e).slice(0,540);process.exitCode=1;
  }finally{
    fs.writeFileSync(dest("results.json"),JSON.stringify(report,null,2));
    await browser?.close();
  }
})();
