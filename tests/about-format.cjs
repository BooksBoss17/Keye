// Only run against an isolated local home. No system clipboard or external site use.
"use strict";
const { chromium } = require(process.env.STUDIO_PLAYWRIGHT || "playwright-core");
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const [home, out] = process.argv.slice(2);
const desktop = Boolean(process.env.STUDIO_CDP);
const report = { desktop, errors: [], layouts: [] };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const read = file => fs.readFileSync(path.resolve(__dirname,"../desktop",file),"utf8");
const version = read("setup/studio.iss").match(/^AppVersion=([\d.]+)/m)[1];
assert(read("Program.cs").includes('AssemblyFileVersion("'+version+'.0")'));

async function check(p) {
  p.setDefaultTimeout(6500);
  p.on("pageerror", e => report.errors.push(e.message));
  await p.waitForSelector("#openStatement");
  assert.equal(await p.locator("#openStatement").innerText(), "关于可页");
  const dialog = p.locator("#librarySettings");
  const main = dialog.locator(".prefs-main");
  const kb = p.keyboard;
  const active = () => p.evaluate(() => document.activeElement.id);
  const snap = name => dialog.screenshot({path:path.join(out,name+".png")});
  const selected = async key => {
    await p.waitForSelector("#librarySettings-page-"+key+":visible");
    assert.equal(await dialog.locator('[role="tab"][aria-selected="true"]').getAttribute("id"),"librarySettings-tab-"+key);
  };
  const sizes = desktop ? [await p.evaluate(()=>[innerWidth,innerHeight])] :
      [[1366,820],[760,530],[621,460],[540,540],[412,740],[360,620],[360,270]];
  await p.fill("#query","保留检索条件");
  await p.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {configurable:true, value:{
      writeText:async text=>{ if(window.rejectCopy) throw Error("test deny"); window.copied=text; }
    }});
  });
  for(const [width,height] of sizes){
    if (!desktop) await p.setViewportSize({width,height});
    const full = width===1366 || desktop, pic = full || (width===360 && height===620);
    const measure = async key => {
      const m=await main.evaluate(n=>{
        const nav=document.querySelector(".prefs-sidebar");
        return { overflow:n.scrollWidth-n.clientWidth, sideOverflow:nav.scrollWidth-nav.clientWidth,
          vertical:n.scrollHeight-n.clientHeight, top:n.scrollTop };
      });
      report.layouts.push({width,height,key,...m});
      assert(m.overflow<2 && m.sideOverflow<2 && m.top===0, JSON.stringify(m));
    };
    await p.click("#openStatement"); await selected("about");
    if(pic) await snap("about-"+width);
    await measure("about");
    const pane=dialog.locator('[data-page=about]');
    assert.deepEqual(await pane.locator("h3").allTextContents(), [
      "使用内置 Agent 或连接外部客户端","与 Agent 协同创作","把静态内容变成可交互的演示","内置 Agent 的来源"
    ]);
    const about=await pane.innerText();
    assert(about.includes("可页内置 Agent 基于 DeepSeek 开源的 DeepSeek Harness（DSH）开发。"));
    const origin=pane.getByRole("heading",{name:"内置 Agent 的来源",exact:true});
    assert.equal(await origin.count(),1);
    assert(await origin.evaluate(h=>h.previousElementSibling?.id==="copyStatus" &&
      h.nextElementSibling?.textContent.includes("整理上下文") &&
      h.nextElementSibling?.textContent.includes("预览草稿") &&
      h.nextElementSibling?.nextElementSibling===h.parentElement.lastElementChild &&
      h.parentElement.lastElementChild.textContent.includes("框架已随可页安装")));
    await main.evaluate(n=>{n.scrollTop=n.scrollHeight;});
    await delay(90);
    const bottom=await main.evaluate(n=>{
      const box=n.getBoundingClientRect();
      const last=n.querySelector('[data-page="about"]').lastElementChild.getBoundingClientRect();
      return {visible:last.bottom<=box.bottom+1 && last.bottom>box.top,overflow:n.scrollWidth-n.clientWidth};
    });
    assert(bottom.visible && bottom.overflow<2,JSON.stringify(bottom));
    if(pic) await snap("origin-"+width);
    await main.evaluate(n=>{n.scrollTop=0;});
    await delay(90);
    assert(!/原生\s*Agent/i.test(about));
    for (const phrase of ["内置 Agent 的幻灯片创作与演示软件","生成整份幻灯片","同时编辑","当前页",
        "点选元素","框出区域","画笔","黑板","GitHub 账号"]) assert(about.includes(phrase), phrase);
    assert(!about.includes("只修改这一处"));
    const license=pane.locator(".about-license");
    assert.equal(await license.evaluate(n=>n.open),false);
    for(const keyword of [version,"Agent","HTMLPPT","Claude Code","Codex","DeepSeek Harness","WorkBuddy",
      "三维模型","图表","信任","AGPL-3.0-only","BooksBoss17"]) assert(about.includes(keyword),keyword);
    assert.equal(await p.locator("#sourceAddress").inputValue(),await p.locator("#githubProject").getAttribute("href"));
    if (full) {
      const buttons = await p.locator("#copySource").boundingBox(), box = await main.boundingBox();
      assert(buttons.y + buttons.height <= box.y + box.height);
    }
    await license.locator("summary").click();
    await license.locator("p").first().waitFor({state:"visible"});
    assert.match(await license.innerText(),/第三方组件和素材沿用各自的许可/);
    if (full) await snap("license-"+width);
    await license.locator("summary").click();
    await p.click("#trySales");
    await selected("format");
    assert.equal(await active(),"exampleUnits");
    const sample=dialog.locator("#exampleUnits");
    await sample.evaluate(n=>n.value=120);
    await kb.press("ArrowRight");
    assert.equal(await p.locator("#exampleSales").innerText(),"130 件 · 6,500 元");
    const visible=await sample.evaluate(n=>{
      const rect=n.getBoundingClientRect(), main=n.closest(".prefs-main").getBoundingClientRect();
      return rect.top>=main.top && rect.bottom<=main.bottom;
    });
    assert(visible,"sales slider in view");
    if(full) await snap("sales-"+width);
    await p.click("#librarySettings-tab-about");
    await selected("about");
    if (full) assert.equal(await main.evaluate(n=>n.scrollTop),0);
    await p.click("#copySource");
    assert.equal(await p.evaluate(()=>window.copied),"https://github.com/BooksBoss17/Keye");
    await p.evaluate(()=>window.rejectCopy=true);await p.click("#copySource");
    assert(await p.locator("#sourceAddress").evaluate(n=>n.selectionEnd-n.selectionStart===n.value.length));
    await p.evaluate(()=>window.rejectCopy=false);
    await kb.press("Escape");
    assert.equal(await active(),"openStatement");
    await p.click("#openFormat");await selected("format");
    if(pic)await snap("format-"+width);
    await measure("format");
    const format=await p.locator('[data-page=format]').innerText();
    for(const keyword of ["向上兼容 HTML","向下兼容 PPT","WPS","PPTX","黑板","浏览器","离线放映"]) assert(format.includes(keyword),keyword);
    const slider = p.locator("#exampleUnits");
    await slider.focus();await kb.press("End");
    assert.equal(await p.locator("#exampleSales").innerText(),"200 件 · 10,000 元");
    await kb.press("Home");assert.equal(await slider.getAttribute("aria-valuetext"),"0 件");
    const rect=await slider.boundingBox();
    await p.mouse.move(rect.x+8,rect.y+rect.height/2);
    await p.mouse.down(); await p.mouse.move(rect.x+rect.width*.74,rect.y+rect.height/2,{steps:10}); await p.mouse.up();
    assert(Number(await slider.inputValue())>=130);
    await p.click(".format-details summary");
    assert.match(await p.locator(".format-details p").innerText(), /FORMAT\.md/);
    await p.waitForFunction(() => {
      const info = document.querySelector(".format-details").getBoundingClientRect();
      const box = document.querySelector(".prefs-main").getBoundingClientRect();
      return info.bottom <= box.bottom+1 || info.height >= box.height-84;
    });
    if(pic) await snap("format-end-"+width);
    await p.click(".format-details summary");
    await p.click("#librarySettings-tab-format");
    await kb.press("ArrowUp");await selected("about");
    assert.equal(await main.evaluate(n=>n.scrollTop),0);
    await kb.press("ArrowDown");await selected("format");
    await p.click("#librarySettings .prefs-close");
    assert.equal(await active(),"openFormat");
    assert.equal(await p.inputValue("#query"),"保留检索条件");
  }
  await p.click("#homeSettings"); await selected("library");
  await p.click("#librarySettings-tab-agent");await p.waitForSelector("#prefHoldEnter:enabled");
  await p.click("#librarySettings-tab-format");await selected("format");
  await kb.press("Escape");
  assert.deepEqual(report.errors,[]);
  report.version = version;
  report.pass = true;
}
(async () => {
  let browser;
  fs.mkdirSync(out, {recursive:true});
  try {
    if (desktop) {
      for (let tries=0; !browser && tries<50; tries++) {
        try { browser = await chromium.connectOverCDP(process.env.STUDIO_CDP, {timeout:900}); }
        catch { await delay(200); }
      }
      const ctx = browser.contexts()[0];
      await check(ctx.pages()[0] || await ctx.waitForEvent("page"));
    } else {
      browser = await chromium.launch({channel:"msedge"});
      const context = await browser.newContext({viewport:{width:1366,height:820}});
      const page = await context.newPage();
      await page.goto(JSON.parse(fs.readFileSync(path.join(home,"session.json"))).url);
      await check(page);
    }
  } finally {
    await browser?.close();
    fs.writeFileSync(path.join(out,"about.json"),JSON.stringify(report,null,2));
    console.log(JSON.stringify(report));
  }
})().catch(e => { console.error(e); process.exitCode=1; });
