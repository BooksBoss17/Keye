const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {pathToFileURL} = require("node:url");
const {chromium} = require(process.env.STUDIO_PLAYWRIGHT || "playwright-core");
const [file, result] = process.argv.slice(2);

async function check(page) {
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const status = page.locator("#controls > span");
  async function at(slide, step) {
    await page.waitForFunction(([p,s]) =>
      document.querySelector("#controls > span")?.textContent === p+" / 3　·　步骤 "+s, [slide,step]);
  }
  async function press(key, slide, step) {
    let timer;
    try {
      await Promise.race([page.keyboard.press(key),new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(Error("Key dispatch stalled: "+key+" to "+slide+"/"+step)),4000);
      })]);
    }finally{clearTimeout(timer);}
    await at(slide,step);
  }
  const toggle = page.locator(".controls-toggle");
  await at(1,0);
  assert.equal(await toggle.getAttribute("aria-expanded"),"false");
  await press("ArrowLeft",1,0);
  await press("ArrowRight",1,1);
  await press("ArrowUp",1,1);
  await press("ArrowRight",1,2);
  await press("ArrowLeft",1,1);
  await press("ArrowDown",2,0);
  await press("ArrowLeft",1,2);
  await press("ArrowRight",2,0);

  const component = page.frameLocator("iframe.component-frame");
  await component.locator("#range").focus();
  await press("ArrowRight",2,0);
  assert.equal(await component.locator("#range").inputValue(),"51");
  await component.locator("#custom").focus();
  await press("ArrowDown",2,0);
  assert.equal(await component.locator("#custom").innerText(),"已处理");
  await component.locator("#focus").focus();
  await press("ArrowRight",2,1);
  await press("ArrowDown",3,0);

  const web = page.frameLocator("iframe.web-page-frame");
  await web.locator("#focus").focus();
  await press("ArrowRight",3,1);
  await press("ArrowDown",3,1);
  await press("ArrowUp",2,0);
  await toggle.click();
  await press("ArrowRight",2,1);
  await press("ArrowUp",1,0);
  await toggle.click({button:"right"});
  await page.getByRole("menu").waitFor();
  await press("ArrowDown",1,0);
  await page.keyboard.press("Escape");
  await page.getByRole("menu").waitFor({state:"hidden"});
  await press("ArrowDown",2,0);
  // Test receivers that emulate navigation keys even when a nested document
  // owns the focus. Verify the resulting page, not just the key event.
  async function stays(slide,step) {
    await page.waitForTimeout(120);
    assert.equal(await status.innerText(),slide+" / 3　·　步骤 "+step);
  }
  // A scaled iframe in WebView2 has its own layout viewport. Send a real
  // pointer click to the control's projected centre in the top-level view.
  async function clickInFrame(locator) {
    const point=await locator.evaluate(el=>{
      const r=el.getBoundingClientRect();
      return [(r.left+r.width/2)/innerWidth,(r.top+r.height/2)/innerHeight];
    });
    const rect=await page.locator("#stage iframe").boundingBox();
    await page.mouse.click(rect.x+point[0]*rect.width,rect.y+point[1]*rect.height);
    assert.ok(await locator.evaluate(el=>document.activeElement===el));
  }
  await toggle.focus();
  await press("PageUp",1,2);
  await press("PageUp",1,1);
  await press("PageUp",1,0);
  await press("PageUp",1,0);
  await page.keyboard.down("PageDown");
  await at(1,1);
  await page.keyboard.down("PageDown");
  await page.keyboard.up("PageDown");
  await stays(1,1);
  await press("PageDown",1,2);
  await press("PageDown",2,0);
  await component.locator("#range").focus();
  await page.keyboard.press("PageUp");
  await stays(2,0);
  await clickInFrame(component.locator("#range"));
  const sliderValue=await component.locator("#range").inputValue();
  await press("PageDown",2,1);
  assert.equal(await component.locator("#range").inputValue(),sliderValue);
  await press("ArrowRight",2,2);
  assert.equal(await component.locator("#range").inputValue(),sliderValue);
  await toggle.focus();
  await press("ArrowUp",1,0);
  await press("ArrowDown",2,0);
  await component.locator("#focus").evaluate(el=>{
    const input=document.createElement("textarea");
    el.after(input);input.focus();
  });
  await page.keyboard.press("PageDown");
  await stays(2,0);
  await component.locator("#custom").evaluate(el=>{
    el.addEventListener("keydown",e=>e.preventDefault(),{once:true});
    el.focus();
  });
  await page.keyboard.press("PageDown");
  await stays(2,0);
  // A mouse click in the demo should not steal the next presenter command.
  const play=component.locator("#focus");
  await play.evaluate(b=>{
    b.dataset.clicks=0;
    b.addEventListener("click",()=>{b.dataset.clicks=Number(b.dataset.clicks)+1;});
  });
  await clickInFrame(play);
  await press("PageDown",2,1);
  await press("ArrowRight",2,2);
  assert.equal(await play.getAttribute("data-clicks"),"1");
  await press("PageDown",3,0);
  const webFocus=web.locator("#focus");
  await clickInFrame(webFocus);
  await press("PageDown",3,1);
  await press("PageUp",3,0);
  await clickInFrame(webFocus);
  await press("PageUp",2,2);
  await clickInFrame(component.locator("#focus"));
  await press("PageUp",2,1);
  await toggle.focus();
  await page.evaluate(()=>{
    for(const extra of [{ctrlKey:true},{altKey:true},{shiftKey:true},{metaKey:true},{isComposing:true},{repeat:true}]){
      document.dispatchEvent(new KeyboardEvent("keydown",{key:"PageDown",bubbles:true,cancelable:true,...extra}));
    }
  });
  await stays(2,1);
  await toggle.click({button:"right"});
  await page.getByRole("menu").waitFor();
  await page.keyboard.press("PageUp");
  await stays(2,1);
  await page.keyboard.press("Escape");
  await page.getByRole("menu").waitFor({state:"hidden"});
  for(const [key,step] of [["MediaTrackNext",2],["MediaTrackPrevious",1]]) {
    await page.evaluate(key=>document.dispatchEvent(new KeyboardEvent("keydown",{key,bubbles:true,cancelable:true})),key);
    await at(2,step);
  }
  await press("PageDown",2,2);
  await press("PageDown",3,0);
  await press("PageDown",3,1);
  await press("PageDown",3,2);
  await press("PageDown",3,2);
  await stays(3,2);
  await press("ArrowUp",2,0);
  for(let pass=0;pass<4;pass++){
    await component.locator("#focus").focus();
    await press("PageDown",2,1);
    await press("PageDown",2,2);
    await press("PageDown",3,0);
    await webFocus.focus();
    await press("PageUp",2,2);
    await component.locator("#focus").focus();
    await press("PageUp",2,1);
    await component.locator("#focus").focus();
    await press("PageUp",2,0);
  }
  assert.deepEqual(errors,[]);
  return {steps:true,pages:true,targetStepZero:true,firstAndLastPage:true,collapsedAndExpanded:true,
    interactiveComponent:true,webSlide:true,rangeAndHandledKeys:true,menu:true,
    pageKeysInFrames:true,modifiers:true,keyRepeat:true,mouseClicksIndependent:true,
    simulatedMediaKeys:true,textareaProtected:true,pointerRangeProtected:true,frameCycles:4,
    lastStatus:await status.textContent()};
}

(async()=>{
  let browser;
  const desktop=Boolean(process.env.STUDIO_CDP);
  if(desktop) {
    for(let i=0;!browser&&i<60;i++) {
      try {browser=await chromium.connectOverCDP(process.env.STUDIO_CDP,{timeout:1000});}
      catch {await new Promise(r=>setTimeout(r,200));}
    }
    assert.ok(browser);
  } else browser=await chromium.launch({channel:"msedge",headless:true});
  try {
    let page;
    if(desktop){
      const ctx=browser.contexts()[0], editor=ctx.pages()[0] || await ctx.waitForEvent("page");
      await editor.locator("#thumbs .thumb").nth(2).waitFor();
      [page]=await Promise.all([ctx.waitForEvent("page"),editor.locator("#present").click()]);
    } else {
      const ctx=await browser.newContext({offline:true,viewport:{width:900,height:600}});
      page=await ctx.newPage();await page.goto(pathToFileURL(path.resolve(file)).href);
    }
    page.setDefaultTimeout(6000);
    const outcome=await check(page);
    fs.writeFileSync(result,JSON.stringify({mode:desktop?"desktop":"offline",...outcome},null,2));
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
