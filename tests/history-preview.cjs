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
  const id=(await api("create",{title:"南极科考 · 年度报告"})).id;
  const state=()=>api("state/"+id);
  const history=(op,extra={})=>api("document-history",{key:id,op,...extra});
  async function edit(edits,save=true){
    const base=(await state()).revision;
    await api("edit/"+id,{op:"edit",actor:"协作窗口",base,request:crypto.randomUUID().replaceAll("-",""),edits});
    if(save)await api("save-working",{id,revision:base+1});
    return base+1;
  }
  const first=(await api("open/"+id,{})).deck.slides.p1;
  const title=value=>({path:["slides","p1","title"],value});
  await edit([title("草稿")],false);
  const saved=await edit([title("观测站分布"),{path:["slides","p1","background"],value:"#D9E9FF"},
    {path:["slides","p2"],value:{...first,title:"气候记录",background:"#173058"}},
    {path:["order"],value:["p1","p2"]},{path:["boards"],value:[{width:900,height:600,order:[],elements:{}}]}]);
  const original=await edit([title("新版观测站分布"),{path:["slides","p1","background"],value:"#FFFFFF"}]);
  const initial=await state();
  const b=await chromium.launch({channel:process.env.STUDIO_CHANNEL||"msedge"});
  const p=await b.newPage({viewport:{width:1280,height:800}});
  p.setDefaultTimeout(5500);
  const errors=[],checks=[],snap=label=>p.screenshot({path:path.join(out,label+".png")});
  p.on("pageerror",e=>errors.push(e.message));
  const panel=p.locator("#fileChanges"),save=panel.locator("[data-act=save]"),confirm=p.locator(".version-confirm");
  const pick=rev=>panel.locator('[data-revision="'+rev+'"]');
  async function choose(rev){
    await pick(rev).click();
    await p.waitForSelector("#fileChanges:not(.loading) [data-revision='"+rev+"'][aria-pressed=true]");
  }
  async function restore(rev){
    await choose(rev);
    if (rev===saved) await panel.locator("[data-act=next]").click();
    await save.click();
    await confirm.locator(".primary").click();
    await panel.waitFor({state:"hidden"});
  }
  try{
    await p.goto(url.href);
    await p.click("#homeSettings");
    await p.click("#librarySettings-tab-versions");
    await p.click("#libraryFileChanges");
    await p.locator("#historyPicker a").filter({hasText:"南极科考"}).click();
    await pick(original).waitFor();
    await panel.locator(".slide-canvas").waitFor();
    assert.equal(await panel.locator("li").count(),3);
    assert.equal(await save.isDisabled(),true);
    assert.doesNotMatch(await panel.innerText(),/文件变动|修订|保存文件|协作窗口|草稿|\.htmlppt/);
    checks.push("home, clean version list");
    await choose(saved);
    await panel.locator("[data-act=next]").click();
    assert.equal(await panel.locator("strong").first().innerText(),"气候记录");
    await snap("preview");
    await panel.locator("[data-act=boards]").click();
    assert.equal(await panel.locator("strong").first().innerText(),"黑板 1");
    await panel.locator("[data-act=boards]").click();
    await p.keyboard.press("Control+s");
    await confirm.waitFor();
    assert.match(await confirm.locator("p").innerText(),/2 页幻灯片、1 块黑板/);
    assert(Math.round(await panel.locator("input").evaluate(n=>n.offsetWidth))<=72);
    await snap("confirm");
    await confirm.locator(".outline").click();
    await panel.locator("[data-act=back]").click();
    assert.deepEqual(await state(),initial);
    checks.push("slide and board browsing, cancel confirmation and return");
    assert.equal(await p.evaluate(()=>pageId),"p1");
    await p.keyboard.press("Control+j");
    await restore(saved);
    assert.equal((await state()).deck.slides.p1.title,"观测站分布");
    assert.equal((await state()).unsaved,false);
    assert.equal(await p.evaluate(()=>pageId),"p2");
    checks.push("confirmed restore");
    await p.reload();
    await p.waitForFunction(()=>typeof S!=="undefined" && S?.deck);
    await p.click("#versionHistory");
    await pick(original).waitFor();
    assert.match(await pick(original).innerText(),/大版本/);
    assert.match(await pick(original).innerText(),/回档前/);
    await snap("saved");
    for(const [width,height] of [[950,550],[650,600],[420,660],[1350,820]]){
      await p.setViewportSize({width,height});
      await choose(original);
      await p.waitForFunction(()=>{
        const d=document.querySelector("#fileChanges"),c=d.querySelector(".slide-canvas")?.getBoundingClientRect();
        return c?.width>95 && c.height>50 && d.scrollHeight<=d.clientHeight+1 && d.scrollWidth<=d.clientWidth+1;
      });
      if(width===420)await snap("compact");
    }
    await restore(original);
    assert.deepEqual((await state()).deck,initial.deck);
    checks.push("reopen, resize, recover original");
    await p.click("#settings");
    await p.click("#editorSettings-tab-versions");
    await p.click("#prefHistory");
    await choose(0);
    await save.click();
    await edit([title("来自另一窗口")],false);
    await confirm.locator(".primary").click();
    await panel.locator("p").filter({hasText:"变化"}).waitFor();
    assert.equal((await state()).deck.slides.p1.title,"来自另一窗口");
    await p.keyboard.press("Escape");
    await p.reload();
    await p.waitForFunction(()=>typeof S!=="undefined" && S?.unsaved);
    await p.click("#versionHistory");
    await choose(0);
    assert.equal(await save.isDisabled(),true);
    await p.keyboard.press("Escape");
    await p.click("#save");
    await p.waitForFunction(()=>!S.unsaved);
    await p.click("#versionHistory");
    await restore(0);
    assert.equal((await state()).deck.order.length,1);
    assert.equal((await state()).unsaved,false);
    assert.equal((await history("timeline")).versions.filter(v=>v.beforeRestore).length,3);
    checks.push("concurrent changes blocked, dirty guard, restore initial");
    assert.deepEqual(errors,[]);
    fs.writeFileSync(path.join(out,"report.json"),JSON.stringify({pass:true,checks,errors}));
    console.log(checks.join(" / "));
  }catch(e){
    await snap("failure");
    console.error(errors,await panel.locator("p").allTextContents(),checks);
    throw e;
  }finally{await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
