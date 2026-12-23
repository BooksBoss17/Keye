// Desktop/WebView2 regression for a disposable library only.
const {chromium}=require(process.env.KEYE_BROWSER_TOOLS||"playwright-core");
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const dir=path.resolve(process.argv[2]);
const report={pass:false,errors:[],rows:[],wheel:[],actions:[]};
let browser,p,dev;
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const sizes=[[1072,734,1.5],[1440,900,1],[850,560,1.25],[620,460,1.5],[410,615,2],[480,320,1],[360,270,1.5]];
const click=s=>p.click(s,{timeout:4500});
const snap=name=>p.screenshot({path:path.join(dir,name+".png"),scale:"css",timeout:4500});
const persist=()=>fs.writeFileSync(path.join(dir,"result.json"),JSON.stringify(report,null,2));
async function viewport([width,height,deviceScaleFactor]) {
  await dev.send("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor,mobile:false});
  await p.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
}
async function check(label,root="#dialog",body="#dialogbody",keys="#dismiss",oneSize=null) {
  const modal=p.locator(root);
  await modal.waitFor();
  await wait(90);
  for(const size of oneSize?[oneSize]:sizes) {
    await viewport(size);
    const sample=async pos=>modal.evaluate(async(n,{body,keys,pos})=>{
      const content=n.querySelector(body);
      const max=content.scrollHeight-content.clientHeight;
      if(pos!==null)content.scrollTop=pos*max;
      await new Promise(resolve=>requestAnimationFrame(resolve));
      const pane=content.getBoundingClientRect(),r=n.getBoundingClientRect();
      const controls=[...n.querySelectorAll(keys)].map(el=>{
        const b=el.getBoundingClientRect();
        const x=b.left+b.width/2,y=b.top+b.height/2;
        const hit=(x,y)=>el.contains(document.elementFromPoint(x,y));
        return {name:el.id||el.textContent, top:b.top-r.top, left:b.left-r.left,
          visible:b.bottom<=r.bottom+1&&b.top>=r.top-1&&b.left>=r.left-1&&b.right<=r.right+1,
          clear:Math.max(pane.top-b.bottom,b.top-pane.bottom),hit:hit(x,y)&&hit(b.right-4,y)&&hit(x,b.bottom-4)};
      });
      return {controls,outer:n.scrollHeight-n.clientHeight,xOverflow:content.scrollWidth-content.clientWidth,
        max,offset:content.scrollTop,height:content.clientHeight,within:r.top>=-1&&r.bottom<=innerHeight+1&&r.width<=innerWidth+1};
    },{body,keys,pos});
    const start=await sample(0);
    const row={label,size,start};report.rows.push(row);
    const validate=s=>{
      const context=JSON.stringify({label,size,s});
      assert(s.within && s.outer<=1 && s.xOverflow<=1 && s.height>25 && s.controls.length,context);
      for(const [i,c] of s.controls.entries()){
        assert(c.visible && c.hit && c.clear>=-1,context);
        assert(Math.abs(c.top-start.controls[i].top)<1,context);
      }
    };
    validate(start);
    if(size[0]===360)await snap(label+"-360");
    if(start.max>1) {
      if(size[0]===480 && ["library","find","agent","formula","edit-animation","agent-expanded"].includes(label)){
        const box=await modal.locator(body).boundingBox();
        await p.mouse.move(box.x+6,box.y+box.height*.45);
        await p.mouse.wheel(0,950);await wait(240);
        row.wheel=await sample(null);validate(row.wheel);
        assert(row.wheel.offset>1,label+" wheel");
        report.wheel.push(label);
        await snap(label+"-wheel");
      }
      row.middle=await sample(.5);
      row.end=await sample(1);
      validate(row.middle);validate(row.end);
      assert(Math.abs(row.end.max-row.end.offset)<1.2,label+" content end not accessible");
    }
  }
  console.log("PASS",label);persist();
}
async function dismiss(selector="#dismiss",root="#dialog") {
  await click(selector);
  await p.locator(root).waitFor({state:"hidden"});
  await viewport(sizes[0]);
}
async function test() {
  await p.waitForFunction(()=>!!document.querySelector("#convertPpt")?.onclick);
  await p.locator("#items .card").first().waitFor();
  assert.equal(await p.evaluate(async()=> (await api("/api/home")).length),1);
  for(const size of [sizes[6],sizes[5],sizes[0]]) {
    await viewport(size);
    await click("#newDeck");
    await check("home-create","#create",".create-fields",".dialog-actions button",size);
    await p.selectOption("#creationConnection [name=connection]","api");
    await check("home-create-api","#create",".create-fields",".dialog-actions button",size);
    await dismiss("#cancelNew","#create");
  }
  await p.evaluate(async()=>{for(let i=0;i<16;i++)await api("/api/create",{title:"临时布局验证 "+i})});
  await p.reload();await p.waitForFunction(()=>!!document.querySelector("#convertPpt")?.onclick);
  await p.locator("#items .card").filter({hasText:"可页上手指南"}).first().click();
  await p.locator("#thumbs .thumb").first().waitFor();
  await click("#open");await p.locator(".importlist .deck-row").first().waitFor();
  await check("library");await dismiss();
  await click("#open");await p.getByRole("button",{name:"＋ 新建",exact:true}).click();
  await p.selectOption("#dialogbody [name=connection]","api");
  await check("editor-create","#dialog","#dialogbody","#dismiss,#dialogActions button");await dismiss();
  await click("#search");await check("find");await dismiss();
  // The shape gallery is anchored to the button. All choices must remain reachable.
  for (const size of sizes) {
    await viewport(size);
    await click("#shapeTool");
    const panel=p.locator("#shapeMenu:popover-open");
    await panel.waitFor();
    assert.equal(await p.locator("dialog[open]").count(),0);
    const r=await panel.boundingBox(),t=await p.locator("#shapeTool").boundingBox();
    assert(r.x>=0 && r.x+r.width<=size[0] && r.y>=t.y+t.height && r.y+r.height<=size[1]);
    assert.equal(await panel.getByRole("menuitem").count(),12);
    await p.keyboard.press("End");
    assert.equal(await p.locator(":focus").getAttribute("aria-label"),"对话气泡");
    await p.keyboard.press("Escape");await panel.waitFor({state:"hidden"});
  }
  await viewport(sizes[0]);
  await click("#textTool");await p.locator("#textMenu:popover-open .insert-choice").filter({hasText:"公式"}).click();
  await check("formula",".eq-editor",".eq-content",".eq-head button,.eq-footer button");
  await p.click(".eq-footer .primary");await p.locator(".eq-error").getByText(/填写/).waitFor();
  await check("formula-error",".eq-editor",".eq-content",".eq-head button,.eq-footer button",sizes[6]);
  await dismiss(".eq-head button",".eq-editor");
  await click("#connectAgent");await p.locator("#sessionSheet").waitFor();
  await check("agent");await dismiss();
  // Create a pending ticket only in the disposable test library. No client setup or clipboard writes.
  await p.evaluate(async()=>{
    await api("/api/session/issue",{deck:docId,room:SessionDock.room});
    await SessionDock.refresh();
  });
  await p.waitForFunction(()=>SessionDock.pending);
  await click("#connectAgent");
  await p.locator("#sessionSheet summary").filter({hasText:"连接遇到问题？"}).click();
  await p.locator("#sessionSheet details[open] p").waitFor();
  await check("agent-expanded");
  await p.getByRole("button",{name:"取消配对",exact:true}).click();
  await p.waitForFunction(()=>!SessionDock.pending);
  await dismiss();
  await click("#connectAgent");await click("#dialog [data-tab=api]");await check("api");await dismiss();
  await click("#export");await check("export","#dialog",".export-options","#dismiss,.export-actions button");
  await dismiss(".export-actions [type=button]");
  await p.locator("#thumbs .thumb").nth(1).click();
  await click('[data-inspector="time"]');await p.locator(".step-options").first().click();
  await check("edit-animation","#dialog","#dialogbody","#dismiss,#dialogActions button");await dismiss();
  await click("#shapeTool");assert(await p.locator("#shapeMenu:popover-open").isVisible());
  await p.keyboard.press("Escape");await p.locator("#shapeMenu").waitFor({state:"hidden"});
  await click("#returnHome");await p.locator("#newDeck").waitFor();
  await viewport(sizes[6]);await click("#newDeck");await p.fill("#newName","仅测试窗口");
  await click("#createForm [type=submit]");await p.locator("#thumbs .thumb").first().waitFor();
  assert.equal(await p.evaluate(()=>S.deck.title),"仅测试窗口");
  report.actions.push("created in isolated library at 360x270","dialog reuse","escape");
  assert.deepEqual(report.errors,[]);
  assert.deepEqual(report.wheel.sort(),["agent","agent-expanded","edit-animation","find","formula","library"]);
  report.pass=true;
}
(async()=>{
 try {
   assert(path.resolve(process.env.CLASSPAGE_STUDIO_HOME).startsWith(path.dirname(dir)+path.sep));
   assert(process.env.STUDIO_CDP.startsWith("http://127.0.0.1:"));
   for(let i=0;i<70&&!browser;i++){
     try{browser=await chromium.connectOverCDP(process.env.STUDIO_CDP,{timeout:750})}catch{await wait(180)}
   }
   assert(browser);
   const ctx=browser.contexts()[0];p=ctx.pages()[0]||await ctx.waitForEvent("page");
   p.setDefaultTimeout(6500);
   dev=await ctx.newCDPSession(p);p.on("pageerror",e=>report.errors.push(e.message.slice(0,240)));
   await test();
 }catch(e) {
   report.error=e.stack.slice(0,1500);console.error(report.error);process.exitCode=1;
   if(p&&!p.isClosed()){await snap("failed").catch(()=>{});await p.keyboard.press("Escape").catch(()=>{})}
 }finally {persist();await browser?.close()}
})();
