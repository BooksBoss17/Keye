"use strict";
// Run against an isolated studio server. Never read or write the normal workspace.
const {chromium} = require(process.env.STUDIO_PLAYWRIGHT || "playwright-core");
const fs=require("node:fs"), path=require("node:path"), assert=require("node:assert/strict");
const [home,out]=process.argv.slice(2);
const url=new URL(JSON.parse(fs.readFileSync(path.join(home,"session.json"))).url);
const headers={Authorization:"Bearer "+new URLSearchParams(url.hash.slice(1)).get("access"),"Content-Type":"application/json"};
async function api(route,body){
  const res=await fetch(url.origin+"/api/"+route,{headers,method:body?"POST":"GET",body:body&&JSON.stringify(body)});
  assert(res.ok,route);
  return res.json();
}
(async()=>{
  const id=(await api("create",{title:"工具栏位置验收"})).id;
  const state=await api("state/"+id), b=await chromium.launch({channel:process.env.STUDIO_CHANNEL||"msedge"});
  const ctx=await b.newContext({viewport:{width:1200,height:760},hasTouch:true});
  const p=await ctx.newPage(),errors=[],checks=[],samples=[];
  p.setDefaultTimeout(6000);
  p.on("pageerror",e=>errors.push(e.message));
  const bar=p.locator("#controls"),toggle=bar.locator(".controls-toggle"),grip=bar.locator(".controls-grip");
  async function snap(name){await p.screenshot({path:path.join(out,name+".png"),animations:"disabled"});}
  async function expect(right,collapsed){
    await p.waitForFunction(([r,c])=>{
      const n=document.querySelector("#controls"),box=n?.getBoundingClientRect();
      return box?.width>0 && n.classList.contains("controls-right")===r &&
        n.classList.contains("controls-collapsed")===c &&
        (r?innerWidth-box.right<12 && Math.abs(box.y+box.height/2-innerHeight/2)<1:
        innerHeight-box.bottom<12 && Math.abs(box.x+box.width/2-innerWidth/2)<1);
    },[right,collapsed]);
    assert.equal(await toggle.getAttribute("aria-expanded"),String(!collapsed));
  }
  async function drag(from,right,cancel=false){
    const start=await bar.boundingBox();
    const box=await from.boundingBox(),{width,height}=p.viewportSize();
    await p.mouse.move(box.x+box.width/2,box.y+box.height/2);
    await p.mouse.down();
    await p.mouse.move(right?width-4:width/2,right?height/2:height-4,{steps:9});
    const ghost=p.locator(".dock-preview");
    assert.equal(await ghost.count(),1);
    assert.equal(await ghost.evaluate(n=>n.classList.contains("controls-right")),right);
    assert(await ghost.evaluate(n=>n.inert && getComputedStyle(n,"::after").borderStyle==="dashed"));
    assert.deepEqual(await bar.boundingBox(),start);
    const destination=await ghost.boundingBox();
    if(!cancel && from===grip)await snap(right?"ghost-right":"ghost-bottom");
    if(cancel)await p.keyboard.press("Escape");
    await p.mouse.up();
    assert.equal(await p.locator(".dock-preview,.controls-dragging").count(),0);
    assert.deepEqual(await bar.boundingBox(),cancel?start:destination);
  }
  async function layout(label){
    const bounds=await p.evaluate(async()=>{
      await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
      const rect=n=>{const {x,y,right,bottom,width,height}=n.getBoundingClientRect();return {x,y,right,bottom,width,height};};
      const bar=document.querySelector("#controls");
      const list=[...document.querySelectorAll("#controls button,#controls > span,.board-tab,.board-rail,.speaker-notes")]
        .filter(n=>n.offsetWidth&&getComputedStyle(n).visibility==="visible")
        .map(n=>({name:n.title||n.getAttribute("aria-label")||n.innerText||n.className,...rect(n)}));
      const fails=[];
      if(bar.classList.contains("controls-right") && !bar.classList.contains("controls-collapsed")){
        if(rect(bar).width>50)fails.push(["rail too wide",rect(bar)]);
        for(const icon of bar.querySelectorAll(".ink-tools > [data-icon=pen],.ink-tools > [data-icon=erase]")){
          const a=rect(icon), b=rect(icon.nextElementSibling);
          if(b.y<a.bottom || Math.abs((a.x+a.width/2)-(b.x+b.width/2))>1)
            fails.push(["settings placement",a,b]);
        }
      }
      for(const [i,item]of list.entries()){
        if(item.x<-.5||item.right>innerWidth+.5||item.y<-.5||item.bottom>innerHeight+.5)fails.push(["outside",item]);
        for(const other of list.slice(i+1)){
          if(Math.min(item.right,other.right)-Math.max(item.x,other.x)>.5 &&
             Math.min(item.bottom,other.bottom)-Math.max(item.y,other.y)>.5)fails.push(["collision",item,other]);
        }
      }
      return {w:innerWidth,h:innerHeight,bar:rect(bar),count:list.length,fails};
    });
    samples.push({...bounds,label});console.log(label,bounds.w,bounds.h,bounds.count,bounds.bar.height);
    assert.deepEqual(bounds.fails,[],JSON.stringify(bounds.fails.slice(0,2)));
  }
  async function setting(homePage,initial,value){
    await p.click(homePage?"#homeSettings":"#settings");
    await p.click((homePage?"#librarySettings":"#editorSettings")+"-tab-animation");
    const pref=p.locator("#prefToolbarDock");
    await p.waitForSelector("#prefToolbarDock:enabled");
    assert.equal(await pref.inputValue(),initial);
    await pref.selectOption(value);
    await p.waitForSelector("#prefToolbarDock:enabled");
    assert.equal((await api("workspace-options")).toolbarRight,value==="right");
    await snap(homePage?"home-pref":"editor-pref");
    await p.keyboard.press("Escape");
  }
  try{
    assert.equal((await api("workspace-options")).toolbarRight,false);
    await p.goto(url.href);
    await setting(true,"bottom","right");
    url.searchParams.set("deck",id);
    await p.goto(url.href);await p.waitForFunction(()=>typeof S!=="undefined"&&S?.deck);
    await p.click("#present");await expect(true,true);
    await drag(toggle,false);await expect(false,true);
    await toggle.click();await expect(false,false);
    assert.equal(await bar.locator("[title]").count(),0);
    assert.equal(await bar.locator("button:visible").evaluateAll(bs=>bs.filter(b=>b.innerText.trim()||!b.ariaLabel).length),0);
    async function arrows(right){
      for(const name of ["画笔设置","橡皮擦设置"]){
        const caret=bar.getByRole("button",{name,exact:true});
        const vector=()=>caret.evaluate(b=>{
          const matrix=new DOMMatrixReadOnly(getComputedStyle(b,"::before").transform);
          return [Math.round(matrix.c)||0,Math.round(matrix.d)||0];
        });
        assert.deepEqual(await vector(),right?[-1,0]:[0,-1]);
        await caret.click();
        assert.deepEqual(await vector(),right?[1,0]:[0,1]);
        await caret.click();
        await bar.locator('[aria-pressed=true][data-icon="pen"],[aria-pressed=true][data-icon="erase"]').click();
      }
    }
    await arrows(false);
    await snap("bottom-icons");
    await bar.locator('[aria-label="画笔设置"]').click();
    await snap("bottom-pen");
    await bar.locator('[aria-label="关闭笔迹设置"]').click();
    await p.waitForSelector(".ink-settings",{state:"hidden"});
    const stage=p.locator(".show-stage .slide-canvas").first();
    await stage.evaluate(n=>Promise.all(n.getAnimations().map(a=>a.finished)));
    const box=await stage.boundingBox();
    await drag(grip,true,true);await expect(false,false);
    await drag(grip,true);await expect(true,false);
    assert.deepEqual(await stage.boundingBox(),box);
    await arrows(true);
    checks.push("four directions for both settings, one inert preview, exact release bounds");
    checks.push("default, collapsed drag, escape, expanded drag, canvas unchanged");
    await bar.getByRole("button",{name:"备注",exact:true}).click();
    await bar.locator(".lens-toggle").click();
    const lens=p.locator(".slide-lens"), sizes=lens.locator(".lens-sizes");
    assert.equal(await bar.locator(".lens-sizes,[aria-label=全屏]").count(),0);
    async function checkLens(){
      const l=await lens.boundingBox(), k=await sizes.boundingBox(), t=await bar.boundingBox();
      assert(k.x>=l.x+l.width+5 && k.y>=0 && k.y+k.height<=p.viewportSize().height);
      assert(k.x+k.width<=p.viewportSize().width);
      assert(k.x+k.width<=t.x || k.y+k.height<=t.y || k.x>=t.x+t.width);
      assert.equal(await sizes.locator("[title]").count(),0);
      return l;
    }
    assert.equal((await checkLens()).width,200);
    await sizes.locator("[data-icon=larger]").click();
    assert.equal((await checkLens()).width,320);
    await layout("lens and notes");await snap("side");
    await toggle.click();
    const l=await lens.boundingBox();
    await p.mouse.move(l.x+50,l.y+50);await p.mouse.down();await p.mouse.move(1199,759,{steps:10});await p.mouse.up();
    await checkLens();await snap("lens-edge");
    await sizes.locator("[data-icon=smaller]").click();assert.equal((await checkLens()).width,200);
    await toggle.click();await checkLens();
    await drag(grip,false);await checkLens();await drag(grip,true);await checkLens();
    checks.push("lens sizes attached, toggled while collapsed, clamped on drag and docking");
    await bar.locator(".lens-toggle").click();await bar.getByRole("button",{name:"备注",exact:true}).click();
    for(const size of [[1920,1080],[1280,720],[1024,576],[900,521],[740,500],[640,360],[480,320],[375,640],[320,480],[360,260],[320,260],[360,410],[640,425],[768,520],[800,301],[960,450]]){
      await p.setViewportSize({width:size[0],height:size[1]});
      await expect(true,false);
      await layout("side");
      await bar.locator(".lens-toggle").click();
      const small=await checkLens();
      await sizes.locator("[data-icon=larger]").click();
      assert((await checkLens()).width>small.width);
      await sizes.locator("[data-icon=smaller]").click();
      await lens.locator(".lens-close").click();
      await bar.locator('[aria-label="画笔设置"]').click();
      assert.equal(await bar.locator(".ink-panel-head strong").textContent(),"画笔");await layout("pen");if([1280,320].includes(size[0]))await snap("side-pen"+size.join("-"));await bar.locator('[aria-label="画笔设置"]').click();
      await bar.locator('[aria-label="橡皮擦设置"]').click();
      assert.equal(await bar.locator(".ink-panel-head strong").textContent(),"橡皮擦");await layout("erase");if(size[0]===1280)await snap("side-erase");await bar.locator('[aria-label="橡皮擦设置"]').click();
    }
    await p.setViewportSize({width:1100,height:680});
    await p.click(".board-enter");await expect(true,false);
    await p.locator(".board-pane").evaluate(n=>Promise.all(n.getAnimations().map(a=>a.finished)));
    assert.equal(await bar.locator("[aria-label=全屏]").count(),0);
    await layout("board");
    await bar.locator('[aria-label="画笔设置"]').click();
    await layout("board palette");await snap("board-menu");
    await bar.locator('[aria-label="画笔设置"]').click();await snap("board");
    await toggle.click();await expect(true,true);await layout("collapsed board");
    await drag(toggle,false);await expect(false,true);
    await p.click(".board-back");await expect(false,false);
    await p.locator(".board-pane").evaluate(n=>Promise.all(n.getAnimations().map(a=>a.finished)));
    await drag(grip,true);await expect(true,false);
    await drag(grip,false);await expect(false,false);await snap("bottom");
    const touch=await ctx.newCDPSession(p);
    async function swipe(stop){
      const g=await grip.boundingBox();
      for (const [type,x,y] of [["touchStart",g.x+g.width/2,g.y+g.height/2],["touchMove",1093,340],[stop]]){
        await touch.send("Input.dispatchTouchEvent",{type,touchPoints:x===undefined?[]:[{x,y,id:1}]});
      }
    }
    await swipe("touchCancel");await expect(false,false);
    await swipe("touchEnd");await expect(true,false);
    await drag(grip,false);await expect(false,false);
    checks.push("touch drag and cancel");
    await p.keyboard.press("Escape");await bar.waitFor({state:"hidden"});
    await p.click("#present");await expect(true,true);
    await p.keyboard.press("Escape");await bar.waitFor({state:"hidden"});
    await setting(false,"right","bottom");
    checks.push("ink settings, board, notes, lens, reopen, shared preference");
    await p.click("#present");await expect(false,true);
    await toggle.click();
    await p.setViewportSize({width:640,height:360});
    await layout("wrapped bottom");
    await bar.locator('[aria-label="橡皮擦设置"]').click();
    await layout("wrapped bottom erase");
    await p.setViewportSize({width:1100,height:680});
    await p.keyboard.press("Escape");await bar.waitFor({state:"hidden"});
    await api("workspace-options",{toolbarRight:true});
    await p.addInitScript(()=>{if(location.pathname==="/show.html")window.chrome.webview={addEventListener(){},postMessage(){}};});
    await p.goto(url.origin+"/show.html?editor&deck="+id);
    await expect(true,true);await toggle.click();await expect(true,false);await grip.click();await expect(false,false);
    assert((await api("workspace-options")).toolbarRight);
    assert.equal((await api("state/"+id)).revision,state.revision);
    const html=await (await fetch(url.origin+"/api/export/"+id,{headers})).text();
    await p.goto("about:blank");
    await p.setContent(html);await expect(false,true);
    await drag(toggle,true);await expect(true,true);
    await toggle.click();await expect(true,false);
    assert.equal(await bar.locator("[aria-label=全屏],.lens-sizes").count(),0);
    await grip.focus();await p.keyboard.press("Enter");await expect(false,false);
    checks.push("desktop show with simulated WebView bridge, offline export, keyboard");
    assert.deepEqual(errors,[]);
    fs.writeFileSync(path.join(out,"report.json"),JSON.stringify({pass:true,checks,sizes:samples,errors},null,2));
    console.log("PASS",checks);
  }catch(error){await snap("failure");console.error(error.message.slice(0,540),error.stack.split("\n").slice(-3),errors.slice(-2));process.exitCode=1;}
  finally{await b.close();}
})();
