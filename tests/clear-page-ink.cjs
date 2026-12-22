/* Run against the two-page fixture created by the clear-ink acceptance task. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {pathToFileURL} = require("node:url");
const {chromium} = require(process.env.STUDIO_PLAYWRIGHT || "playwright-core");
const [file,output] = process.argv.slice(2);

async function main() {
  const desktop=Boolean(process.env.STUDIO_CDP);
  let browser;
  if (desktop) {
    for (let i=0;!browser&&i<80;i++) {
      try {browser=await chromium.connectOverCDP(process.env.STUDIO_CDP,{timeout:1500});}
      catch {await new Promise(r=>setTimeout(r,200));}
    }
  } else browser=await chromium.launch({channel:"msedge",headless:true});
  assert.ok(browser);
  try {
    let p,editor,context;
    if (desktop) {
      context=browser.contexts()[0];
      editor=context.pages()[0] || await context.waitForEvent("page");
      await editor.waitForURL(url=>url.hostname==="127.0.0.1" && url.search.includes("desktop"));
      await editor.locator("#thumbs .thumb").nth(1).waitFor();
      [p]=await Promise.all([context.waitForEvent("page"),editor.locator("#present").click()]);
    } else {
      context=await browser.newContext({hasTouch:true,viewport:{width:960,height:540},offline:true,acceptDownloads:true});
      p=await context.newPage();await p.goto(pathToFileURL(path.resolve(file)).href);
    }
    const errors=[];
    p.on("pageerror",e=>errors.push(e.message));
    const button=name=>p.getByRole("button",{name,exact:true});
    const saved=p.locator('#stage > .slide-canvas .ink-object[data-object="saved"]');
    const ink=p.locator(".presenter-ink");
    const slider=p.getByRole("slider",{name:"向左滑到底清除本页笔迹"});
    const status=p.locator("#controls > span");
    async function sampleInk(){
      return ink.evaluate(c=>c.getContext("2d").getImageData(Math.floor(c.width*.58),Math.floor(c.height*.68),1,1).data[3]);
    }
    async function inkDot(){
      if(await button("画笔").getAttribute("aria-pressed")!=="true") await button("画笔").click();
      const rect=await ink.boundingBox();await p.mouse.click(rect.x+rect.width*.58,rect.y+rect.height*.68);
      assert.ok(await sampleInk()>0);
    }
    async function openEraser(){
      if(await button("橡皮擦设置").getAttribute("aria-expanded")!=="true")await button("橡皮擦设置").click();
      await slider.waitFor();
    }
    async function ends(){
      const b=await slider.boundingBox();
      return {start:b.x+b.width-b.height/2,end:b.x+b.height/2-1,mid:b.x+b.width/2,y:b.y+b.height/2};
    }
    await button("展开放映控制").click();
    await saved.waitFor();await inkDot();
    await button("下一步").last().click();assert.match(await status.textContent(),/2 \/ 2/);
    await inkDot();
    await button("上一步").first().click();assert.ok(await sampleInk()>0);await saved.waitFor();
    await openEraser();
    if (!desktop) await p.locator(".ink-settings").screenshot({path:path.join(output,"eraser-menu.png")});
    let {start,end,mid,y}=await ends();
    await p.mouse.click(end,y);
    assert.equal(await slider.inputValue(),"100");assert.ok(await saved.isVisible());
    await p.mouse.move(start,y);await p.mouse.down();await p.mouse.move(mid,y,{steps:8});
    assert.ok(Number(await slider.inputValue())>15 && Number(await slider.inputValue())<85);
    await p.mouse.up();assert.equal(await slider.inputValue(),"100");assert.ok(await sampleInk()>0);
    // A page change during the drag must disarm that gesture.
    await p.mouse.move(start,y);await p.mouse.down();await p.mouse.move(mid,y,{steps:6});
    await button("下一步").last().evaluate(b=>b.click());
    await p.mouse.move(end,y);await p.mouse.up();
    await saved.waitFor();assert.ok(await sampleInk()>0);
    await button("上一步").first().click();await openEraser();
    ({start,end,mid,y}=await ends());
    if(!desktop){
      const cdp=await context.newCDPSession(p);
      const touch=(type,points)=>cdp.send("Input.dispatchTouchEvent",{type,touchPoints:points});
      await touch("touchStart",[{x:start,y,id:1}]);await touch("touchMove",[{x:mid,y,id:1}]);
      await touch("touchCancel",[]);assert.equal(await slider.inputValue(),"100");
      assert.ok(await sampleInk()>0);
      await touch("touchStart",[{x:start,y,id:1}]);await touch("touchMove",[{x:end,y,id:1}]);
      assert.ok(await slider.isDisabled());await touch("touchEnd",[]);
    }else{
      await p.mouse.move(start,y);await p.mouse.down();await p.mouse.move(end,y,{steps:14});
      assert.ok(await slider.isDisabled());await p.mouse.up();
    }
    assert.equal(await sampleInk(),0);assert.equal(await saved.isVisible(),false);
    assert.ok(await p.locator('#stage > .slide-canvas [data-object="caption"]').isVisible());
    await button("下一步").last().click();await saved.waitFor();assert.ok(await sampleInk()>0);
    await button("上一步").first().click();assert.equal(await saved.isVisible(),false);assert.equal(await sampleInk(),0);
    const orig=JSON.parse(fs.readFileSync(file,"utf8").split("<script type='application/json' id='classpage-data'>")[1].split("</script>")[0]).deck;
    await button("退出").click();
    let slides;
    if(desktop){
      const closed=p.waitForEvent("close");
      await button("是，保存").click();await closed;
      const key=new URL(editor.url()).searchParams.get("deck");
      slides=await editor.evaluate(async id=>(await (await fetch("/api/state/"+id)).json()).deck.slides,key);
    } else {
      const [download]=await Promise.all([p.waitForEvent("download"),button("是，保存").click()]);
      const result=path.join(output,"cleared.html");await download.saveAs(result);
      const again=await context.newPage();await again.goto(pathToFileURL(result).href);
      slides=await again.evaluate(()=>JSON.parse(document.querySelector("#classpage-data").textContent).deck.slides);
      assert.equal(await again.locator('#stage .ink-object').count(),0);await again.close();
    }
    assert.deepEqual(slides.p1.order,["caption"]);assert.deepEqual(slides.p1.elements,{caption:orig.slides.p1.elements.caption});
    assert.deepEqual(slides.p1.steps,orig.slides.p1.steps.filter(s=>s.target==="caption"));
    assert.deepEqual(slides.p2.elements.saved,orig.slides.p2.elements.saved);
    assert.deepEqual(slides.p2.elements.caption,orig.slides.p2.elements.caption);
    assert.equal(Object.values(slides.p2.elements).filter(o=>o.type==="ink").length,2);
    assert.deepEqual(errors,[]);
    fs.writeFileSync(path.join(output,desktop?"desktop-verified.json":"offline-verified.json"),JSON.stringify({
      drawing_and_saved_ink_cleared:true,other_page_saved_and_new_ink_retained:true,caption_unchanged:true,
      removed_ink_animation_only:true,track_tap_ignored:true,partial_drag_reset:true,
      page_switch_cancels_drag:true,gesture:desktop?"mouse":"touch + touchcancel",persisted:true,errors
    },null,2));
  } finally {await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
