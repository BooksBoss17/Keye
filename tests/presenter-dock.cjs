"use strict";
// Start the player in an isolated library in each supported host.
const {chromium}=require(process.env.STUDIO_PLAYWRIGHT || "playwright-core");
const fs=require("node:fs"), path=require("node:path"), assert=require("node:assert/strict");
const [home,out]=process.argv.slice(2);
const url=new URL(JSON.parse(fs.readFileSync(path.join(home,"session.json"))).url);
const headers={Authorization:"Bearer "+new URLSearchParams(url.hash.slice(1)).get("access"),"Content-Type":"application/json"};
async function api(route,body){
  const res=await fetch(url.origin+"/api/"+route,{headers,method:body?"POST":"GET",body:body&&JSON.stringify(body)});
  assert.ok(res.ok,route);
  return res.json();
}
(async()=>{
  const id=(await api("create",{title:"放映控制验收"})).id;
  const state=await api("state/"+id), b=await chromium.launch({channel:process.env.STUDIO_CHANNEL||"msedge"});
  const ctx=await b.newContext({viewport:{width:1200,height:760},hasTouch:true});
  const p=await ctx.newPage(),errors=[],checks=[],samples=[];
  p.setDefaultTimeout(6000);
  p.on("pageerror",e=>errors.push(e.message));
  const bar=p.locator("#controls"),toggle=bar.locator(".controls-toggle");
  const snap=name=>p.screenshot({path:path.join(out,name+".png"),animations:"disabled"});
  async function expect(collapsed){
    await toggle.waitFor();
    assert.equal(await toggle.getAttribute("aria-expanded"),String(!collapsed));
    assert.equal(await p.locator(".controls-grip,.controls-right,.dock-preview,.controls-dragging").count(),0);
    const r=await bar.boundingBox(),{width,height}=p.viewportSize();
    assert(r && Math.abs(r.x+r.width/2-width/2)<1 && height-r.y-r.height<12);
    assert.equal(await bar.locator("[data-icon=prev],[data-icon=next]").count(),0);
    assert.equal(await bar.locator(".show-progress:visible,.board-count:visible").count(),Number(!collapsed));
  }
  let dark=false;
  async function layout(label){
    const test=await p.evaluate(async black=>{
      const color = black ? "rgba(0, 0, 0, 0.5)" : "rgba(255, 255, 255, 0.5)";
      const ink = black ? "rgb(255, 255, 255)" : "rgb(19, 43, 73)";
      await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
      const bar=document.querySelector("#controls");
      await Promise.all(bar.getAnimations({subtree:true}).filter(a=>a.animationName==="show-flyout").map(a=>a.finished));
      const buttons=[...document.querySelectorAll("#controls button,#controls > span,.board-tab,.board-rail,.speaker-notes,.step-pair button,.lens-sizes")].filter(n=>n.offsetWidth&&getComputedStyle(n).visibility==="visible");
      const failures=[];
      for(const [i,el] of buttons.entries()){
        const a=el.getBoundingClientRect(), name=el.ariaLabel||el.className;
        if(a.x<-.5||a.y<-.5||a.right>innerWidth+.5||a.bottom>innerHeight+.5)failures.push([name,"offscreen"]);
        for(const other of buttons.slice(i+1)){
          const b=other.getBoundingClientRect();
          if(Math.min(a.right,b.right)-Math.max(a.x,b.x)>.5 &&
             Math.min(a.bottom,b.bottom)-Math.max(a.y,b.y)>.5)failures.push([name,other.ariaLabel||other.className,"overlap"]);
        }
      }
      const sides=document.querySelectorAll(".show-side");
      if(sides.length!==2)failures.push("missing controls");
      if(!document.querySelector(".board-active")){
        for(const [i,n] of sides.entries()){
          const r=n.getBoundingClientRect(), [prev,next,board]=[...n.querySelectorAll("button")];
          if((i===0?r.left!==0:r.right!==innerWidth)||!prev||!next||!board||
             prev.ariaLabel!=="上一步"||next.ariaLabel!=="下一步"||board.ariaLabel!=="打开黑板"||
             board.getBoundingClientRect().top-next.getBoundingClientRect().bottom<9)failures.push("edge placement");
        }
      }
      if(document.querySelector(".board-active")){
        const [l,r]=document.querySelectorAll(".board-side");
        if(!l||!r||l.getBoundingClientRect().left!==0||r.getBoundingClientRect().right!==innerWidth)failures.push("board placement");
        for(const n of [l,r]){
          const b=n.querySelector(".board-back").getBoundingClientRect();
          if(b.top-n.querySelector(".board-rail").getBoundingClientRect().bottom<9)failures.push("board spacing");
        }
      }
      for(const el of [bar,...document.querySelectorAll(".board-tab,.step-pair,.board-rail,.ink-settings,.lens-sizes")]){
        if(getComputedStyle(el).backgroundColor!==color||getComputedStyle(el).color!==ink||getComputedStyle(el).opacity!=="1")failures.push([el.className,getComputedStyle(el).backgroundColor,getComputedStyle(el).opacity]);
      }
      return {width:innerWidth,height:innerHeight,color,count:buttons.length,failures};
    },dark);
    samples.push({label,...test});
    assert.deepEqual(test.failures,[],JSON.stringify(samples.at(-1)));
  }
  async function drag(target,touch){
    const from=await target.boundingBox(),x=from.x+from.width/2,y=from.y+from.height/2;
    if(touch){
      const cdp=await ctx.newCDPSession(p);
      for(const type of ["touchStart","touchMove","touchEnd"]){
        const points=type==="touchEnd"?[]:[type==="touchStart"?{x,y,id:1}:{x:1190,y:345,id:1}];
        await cdp.send("Input.dispatchTouchEvent",{type,touchPoints:points});
      }
      await cdp.detach();
    }else{
      await p.mouse.move(x,y);await p.mouse.down();await p.mouse.move(1190,345,{steps:8});
      assert.equal(await p.locator(".dock-preview").count(),0);await p.mouse.up();
    }
  }
  try{
    assert(!("toolbarRight" in await api("workspace-options")));
    await p.goto(url.href);await p.click("#homeSettings");
    assert.equal(await p.locator("#prefToolbarDock").count(),0);
    await p.click("#librarySettings-tab-animation");
    const choice=p.locator("#prefToolbarColor");
    async function colorIs(v) {
      await p.waitForSelector("#prefToolbarColor:enabled");
      assert.equal(await choice.inputValue(),v);
      assert.equal((await api("workspace-options")).darkToolbar,v==="black");
    }
    await colorIs("white");
    await choice.selectOption("black");await colorIs("black");dark=true;
    await snap("settings-home");
    await p.keyboard.press("Escape");
    await p.evaluate(async id=>playFromHome({id}),id);
    await p.locator("#homeControls .controls-toggle").click();
    assert.equal(await p.locator("#homeControls").evaluate(b=>getComputedStyle(b).backgroundColor),"rgba(0, 0, 0, 0.5)");
    await p.keyboard.press("Escape");
    await p.locator("#homePlayer").waitFor({state:"hidden"});
    await p.click("#homeSettings");await p.click("#librarySettings-tab-animation");
    await colorIs("black");
    await p.keyboard.press("Escape");
    url.searchParams.set("deck",id);
    await p.goto(url.href);await p.waitForFunction(()=>typeof S!=="undefined"&&S?.deck);
    await p.click("#settings");await p.click("#editorSettings-tab-animation");
    assert.equal(await p.locator("#prefToolbarDock").count(),0);
    await p.locator("#prefLive").waitFor();await colorIs("black");await snap("settings-editor");
    await p.keyboard.press("Escape");
    await p.click("#present");await expect(true);await layout("collapsed");
    const canvas=p.locator("#stage > .slide-canvas"),box=await canvas.boundingBox();
    await drag(toggle,true);await expect(true);await toggle.click();await expect(false);
    await drag(bar.locator(".show-progress"),false);await expect(false);
    assert.deepEqual(await canvas.boundingBox(),box);
    assert.equal(await bar.locator("[title]").count(),0);
    assert(await bar.locator("button:visible").evaluateAll(bs=>bs.every(v=>v.ariaLabel&&!v.innerText.trim())));
    const stepButton = p.locator(".show-side-right [data-icon=prev]");
    await stepButton.hover();
    assert.deepEqual(await stepButton.evaluate(n=>[getComputedStyle(n).color,getComputedStyle(n).backgroundColor]),
      ["rgb(255, 255, 255)","rgba(0, 0, 0, 0.2)"]);
    await p.mouse.move(540,200);await snap("expanded");
    checks.push("settings removed, no touch/mouse docking, canvas unchanged");
    await bar.locator('[data-icon=note]').click();await bar.locator(".lens-toggle").click();
    const lens=p.locator(".slide-lens"), sizes=lens.locator(".lens-sizes");
    async function checkLens(){
      const l=await lens.boundingBox(), k=await sizes.boundingBox(), t=await bar.boundingBox();
      assert(k.x>=l.x+l.width+5 && k.y>=0 && k.y+k.height<=p.viewportSize().height);
      assert(k.x+k.width<=p.viewportSize().width);
      assert(k.x+k.width<=t.x || k.y+k.height<=t.y || k.x>=t.x+t.width);
      return l;
    }
    assert.equal((await checkLens()).width,200);
    await sizes.locator("[data-icon=larger]").click();assert.equal((await checkLens()).width,320);
    await layout("lens and notes");await toggle.click();
    const l=await lens.boundingBox();
    await p.mouse.move(l.x+50,l.y+50);await p.mouse.down();await p.mouse.move(1199,759,{steps:10});await p.mouse.up();
    await checkLens();await sizes.locator("[data-icon=smaller]").click();assert.equal((await checkLens()).width,200);
    await toggle.click();await checkLens();await bar.locator(".lens-toggle").click();await bar.locator('[data-icon=note]').click();
    checks.push("lens controls attached during resize and collapse");
    for(const [width,height] of [[3840,2160],[1920,1080],[1280,720],[1024,576],[900,521],[740,500],[640,360],[480,320],[375,640],[320,480],[360,260],[320,260],[360,410],[640,425],[768,520],[800,301],[960,450]]){
      await p.setViewportSize({width,height});await layout("bottom");await expect(false);
      await bar.locator(".lens-toggle").click();
      const small=await checkLens();await sizes.locator("[data-icon=larger]").click();
      assert((await checkLens()).width>small.width);await sizes.locator("[data-icon=smaller]").click();await lens.locator(".lens-close").click();
      for(const tool of ["画笔","橡皮擦"]){
        const caret=bar.locator('[aria-label="'+tool+'设置"]');
        const direction=()=>caret.evaluate(n=>Math.round(new DOMMatrixReadOnly(getComputedStyle(n,"::before").transform).d));
        assert.equal(await direction(),-1);await caret.click();assert.equal(await direction(),1);
        assert.equal(await bar.locator(".ink-panel-head strong").textContent(),tool);
        await layout(tool);await caret.click();
      }
    }
    await p.setViewportSize({width:1100,height:680});
    for(const side of ["left","right"]){
      const enter=p.locator(".show-side-"+side+" .board-enter");
      await enter.tap();await expect(false);await p.waitForTimeout(320);
      assert.equal(await p.locator(".step-pair:visible").count(),0);
      assert(await p.locator(".board-side-"+side+" .board-back").evaluate(n=>n===document.activeElement));
      await layout("board");await snap("board");await bar.locator('[aria-label="画笔设置"]').click();
      await layout("board palette");await bar.locator('[aria-label="画笔设置"]').click();
      await toggle.click();await expect(true);await layout("collapsed board");
      const opposite=side==="left"?"right":"left";
      assert.equal(await p.locator(".board-back:visible").count(),2);
      await p.locator(".board-side-"+opposite+" .board-back").click();await expect(false);
      assert(await p.locator(".show-side-"+opposite+" .board-enter").evaluate(n=>n===document.activeElement));await p.waitForTimeout(320);
    }
    checks.push("sizes, flyouts, both blackboard entries and focus restoration");
    await p.keyboard.press("Escape");await bar.waitFor({state:"hidden"});
    await p.click("#settings");await p.click("#editorSettings-tab-animation");await colorIs("black");
    await choice.selectOption("white");await colorIs("white");dark=false;
    await p.keyboard.press("Escape");
    await p.click("#present");await expect(true);await layout("reopened");
    await toggle.click();await layout("white");await snap("white");
    await p.keyboard.press("Escape");await bar.waitFor({state:"hidden"});
    await api("workspace-options",{darkToolbar:true});dark=true;
    await p.addInitScript(()=>{if(location.pathname==="/show.html")window.chrome.webview={addEventListener(){},postMessage(){}};});
    await p.goto(url.origin+"/show.html?editor&deck="+id);
    await expect(true);await toggle.click();await expect(false);await layout("desktop");
    assert.equal((await api("state/"+id)).revision,state.revision);
    const html=await (await fetch(url.origin+"/api/export/"+id,{headers})).text();
    assert.equal((await api("workspace-options")).darkToolbar,true);
    checks.push("home and editor share black and white across presentations, desktop reads latest preference");
    dark=false;
    await p.goto("about:blank");await p.setContent(html);await expect(true);await layout("offline");
    await toggle.click();await expect(false);await layout("offline open");
    assert.equal(await bar.locator("[aria-label=全屏],.lens-sizes").count(),0);
    checks.push("desktop show with simulated WebView bridge, offline export, reopen");
    assert.deepEqual(errors,[]);
    fs.writeFileSync(path.join(out,"report.json"),JSON.stringify({pass:true,checks,sizes:samples,errors},null,2));
    console.log("PASS",checks);
  }catch(error){await snap("failure");console.error(error.stack.slice(-670),errors.slice(-2));process.exitCode=1;}
  finally{await b.close();}
})();
