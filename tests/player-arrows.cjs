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
    await page.keyboard.press(key);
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
  assert.deepEqual(errors,[]);
  return {steps:true,pages:true,targetStepZero:true,firstAndLastPage:true,collapsedAndExpanded:true,
    interactiveComponent:true,webSlide:true,rangeAndHandledKeys:true,menu:true,lastStatus:await status.textContent()};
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
