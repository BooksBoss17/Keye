// Windows WebView2 regression, invoked with an isolated profile and its loopback CDP port.
const {chromium} = require(process.env.KEYE_BROWSER_TOOLS || "playwright-core");
const assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path");
const dir = process.argv[2], baseline = process.env.KEYE_CLOSE_MODE === "before";
const sizes = [[1072,734,1.5],[1440,900,1],[850,560,1.25],[621,460,1.5],[540,420,1],[410,615,2],[360,270,1.5]];
const result = {baseline,pass:false,errors:[],measurements:[]};
const delay = ms=>new Promise(resolve=>setTimeout(resolve,ms));
let browser, p, dev;
async function layout(dialog,position) {
  return dialog.evaluate(async (node,where)=>{
    const pane = node.querySelector(".prefs-main"), button = node.querySelector(".prefs-close");
    const room = pane.scrollHeight - pane.clientHeight;
    pane.scrollTop = where * room;
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const box=pane.getBoundingClientRect(), b=button.getBoundingClientRect();
    const visible = node.querySelector("[role=tabpanel]:not([hidden])");
    const heading=visible.querySelector(".prefs-page-heading");
    const sidebar=node.querySelector(".prefs-sidebar").getBoundingClientRect();
    const overlaps=r=>r.left<b.right && r.right>b.left && r.top<b.bottom && r.bottom>b.top;
    const center=document.elementFromPoint(b.x+b.width/2,b.y+b.height/2);
    return {
      category:visible.dataset.page,where,room,scroll:pane.scrollTop,bar:pane.offsetWidth-pane.clientWidth,
      gap:box.left+pane.clientLeft+pane.clientWidth-b.right,sidebarGap:b.left-sidebar.right,
      titleCollision:[...heading.querySelectorAll("h2,.prefs-scope")].some(n=>overlaps(n.getBoundingClientRect())),
      buttonWidth:b.width,buttonHeight:b.height,top:b.top-box.top,right:box.right-b.right,hit:button.contains(center),
      overflow:pane.scrollWidth-pane.clientWidth,
      gapClear:!button.contains(document.elementFromPoint(b.right+5,b.top+b.height/2))
    };
  },position);
}
async function exercise(id,trigger,key) {
  const modal = p.locator("#"+id);
  const close = modal.locator(".prefs-close");
  const target = p.locator("#"+id+"-tab-"+key);
  for (const [width,height,scale] of (baseline?sizes.slice(0,1):sizes)) {
    await dev.send("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:scale,mobile:false});
    await p.click(trigger);
    await modal.waitFor();
    await target.click();
    const tabs=baseline?[target]:await modal.getByRole("tab").all();
    for (const tab of tabs) {
      const name=await tab.getAttribute("id");
      await tab.click();
      if(name.endsWith("-resources"))
        await p.waitForFunction(()=>[...document.querySelectorAll(".resource-tile img")].filter(e=>e.clientWidth).filter(e=>e.naturalWidth).length===6);
      await close.hover();
      const first=await layout(modal,0);
      const rows=[first];
      if (width===1072 && first.category===key) {
        await modal.screenshot({path:path.join(dir,id+".png"),scale:"css"});
        assert(first.room>0,JSON.stringify(first));
      }
      if (first.room>1) rows.push(await layout(modal,.5),await layout(modal,1));
      result.measurements.push({id,width,height,scale,...first,samples:rows});
      if (baseline) continue;
      for(const r of rows) {
        assert(r.gap>=8 && r.gapClear && r.sidebarGap>0 && r.hit && !r.titleCollision,JSON.stringify({id,width,height,r}));
        assert(r.buttonWidth>=30 && r.buttonHeight>=30 && r.top>=4 && Math.abs(first.top-r.top)<1.1,JSON.stringify(r));
        assert(r.overflow<=1,JSON.stringify(r));
        assert(Math.abs(r.scroll-r.room*r.where)<=1.1,JSON.stringify(r));
      }
      if(first.category==="resources" && width>=900 && height>=600) assert(first.room<=1, JSON.stringify(first));
    }
    await target.click();
    await layout(modal,1);
    await close.click();
    assert.equal(await modal.isVisible(),false);
    if(!baseline) {
      await p.click(trigger);
      await target.click();
      await p.keyboard.press("Escape");
      assert.equal(await modal.isVisible(),false);
      if (width===1072) {
        await p.click(trigger);
        await close.focus();
        await p.keyboard.press("Enter");
        assert.equal(await modal.isVisible(),false);
      }
    }
  }
  await dev.send("Emulation.clearDeviceMetricsOverride");
}
(async()=>{
  try {
    assert(path.resolve(process.env.CLASSPAGE_STUDIO_HOME).startsWith(path.resolve(path.dirname(dir))+path.sep));
    assert(process.env.STUDIO_CDP.startsWith("http://127.0.0.1:"));
    for(let i=0;i<60&&!browser;i++){
      try{browser=await chromium.connectOverCDP(process.env.STUDIO_CDP,{timeout:750});}catch{await delay(200);}
    }
    assert(browser);
    const ctx=browser.contexts()[0];p=ctx.pages()[0]||await ctx.waitForEvent("page");
    p.on("pageerror",e=>result.errors.push(e.message.slice(0,220)));
    p.setDefaultTimeout(7000);
    dev=await ctx.newCDPSession(p);
    await p.locator("#items .card").first().waitFor();
    await exercise("librarySettings","#homeSettings","library");
    await p.locator("#items .card").first().click();
    await p.locator("#thumbs .thumb").first().waitFor();
    await exercise("editorSettings","#settings","keys");
    assert.deepEqual(result.errors,[]);
    result.gaps=result.measurements.map(m=>m.gap);
    if(baseline)assert(result.gaps.every(x=>x<0),JSON.stringify(result.gaps));
    else {
      const tabs={
        librarySettings:["about","agent","animation","cache","format","library","resources","versions"],
        editorSettings:["agent","animation","canvas","keys","resources","versions"],
      };
      for (const [width,height,scale] of sizes) for (const [id,expected] of Object.entries(tabs)) {
        const measured=result.measurements.filter(m=>m.id===id && m.width===width && m.height===height && m.scale===scale);
        assert.deepEqual(measured.map(m=>m.category).sort(),expected);
      }
      assert.equal(result.gaps.length,14*sizes.length);
    }
    console.log("Layouts",result.gaps.length,"gaps",Math.min(...result.gaps),Math.max(...result.gaps));
    result.pass=true;
  } catch(e) {
    result.error=e.stack.slice(0,1200);console.error(result.error);process.exitCode=1;
    if(p)await p.screenshot({path:path.join(dir,"failed.png"),scale:"css",timeout:2500}).catch(()=>{});
  } finally {
    fs.writeFileSync(path.join(dir,"result.json"),JSON.stringify(result,null,2));
    await browser?.close();
  }
})();
