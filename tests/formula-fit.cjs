// Run with an isolated, empty library. Check both the editor and its offline export.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require(process.env.STUDIO_PLAYWRIGHT || "playwright-core");
const [home, out, channel = "msedge"] = process.argv.slice(2);
const url = new URL(JSON.parse(fs.readFileSync(path.join(home, "session.json"))).url);
assert.equal(url.hostname, "127.0.0.1");
const headers = {
  Authorization: "Bearer " + new URLSearchParams(url.hash.slice(1)).get("access"),
  "Content-Type": "application/json"
};
async function api(route, body) {
  const response = await fetch(url.origin + route, {
    headers, method: body ? "POST" : "GET", body: body && JSON.stringify(body)
  });
  assert(response.ok, route);
  return response.json();
}
function formula(name, y, text, extra = {}) {
  return {type:"formula", name, x:140, y, w:680, h:68, rotation:0, size:36,
    fill:"transparent", color:"#173152", align:"center", font:"Cambria Math",
    bold:false, text, ...extra};
}
const fraction = '<m:f><m:num><m:r><m:t>1.5</m:t></m:r></m:num><m:den><m:r><m:t>2</m:t></m:r></m:den></m:f>';
const omml = '<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">'+
  fraction+'<m:r><m:t>=</m:t></m:r>'+fraction.replace("1.5","h").replace(">2<",">30<")+'</m:oMath>';
const elements = {
  ratio: formula("比例式", 40, "1.5/2=h/30", {omml}),
  root: formula("根式", 139, "<math><msqrt><mfrac><mn>40</mn><mn>10</mn></mfrac></msqrt></math>"),
  compact: formula("短公式保留字号", 248, "<math><mi>x</mi><mo>=</mo><mn>3</mn></math>"),
  width: formula("长表达式", 342, "<math><mtext>12345678901234567890</mtext></math>", {x:405,w:150}),
  fallback: formula("简单等式", 441, "v = 4")
};
const slide = {title:"比例与根号", notes:"", reference:"", backdrop:"", transition:"fade",
  order:Object.keys(elements), background:"#ffffff", elements,
  steps:[{trigger:"click",target:"ratio",effect:"in-Fade",duration:.2,delay:0}]};
const report = {channel, observations:[], errors:[], pass:false};
async function measure(p, selector, phase) {
  await p.waitForFunction(s => document.querySelectorAll(s+" .layer[data-object]").length===5, selector,{timeout:6400});
  await p.evaluate(() => document.fonts.ready);
  await p.waitForTimeout(310);
  const metrics = await p.evaluate(s => {
    const rows = {};
    for(const box of document.querySelectorAll(s+" .layer[data-object]")){
      const face=box.querySelector(".visual"), math=face.querySelector("math");
      const edge=face.getBoundingClientRect(), rect=math?.getBoundingClientRect();
      const inside=!rect || (rect.left>=edge.left-1 && rect.right<=edge.right+1 &&
        rect.top>=edge.top-1 && rect.bottom<=edge.bottom+1);
      rows[box.dataset.object]={math:!!math,px:parseFloat(face.style.fontSize),inside,
        topGap:rect ? (rect.top-edge.top)*face.clientHeight/edge.height : null,
        height:face.clientHeight, width:face.clientWidth,
        scroll:[face.scrollWidth,face.scrollHeight],visible:getComputedStyle(box).visibility};
    }
    return rows;
  },selector);
  report.observations.push({phase,metrics});
  assert.equal(metrics.ratio.visible,"visible");
  for(const k of Object.keys(elements)){
    const m=metrics[k];assert(m && m.math && m.inside && m.scroll[0]<=m.width && m.scroll[1]<=m.height, phase+" "+k+" "+JSON.stringify(m));
    assert(m.px>0 && m.px<=elements[k].size);
  }
  assert.equal(metrics.compact.px,36);assert.equal(metrics.fallback.px,36);
  assert(metrics.ratio.topGap >= 1 && metrics.root.topGap >= 1);
  assert(metrics.ratio.px<36 && metrics.root.px<36);
}
(async()=>{
  const b=await chromium.launch({channel});
  try{
    const {id}=await api("/api/create",{title:"独立公式回归"});
    const initial=await api("/api/state/"+id);
    await api("/api/edit/"+id,{op:"edit",actor:"teacher",base:initial.revision,
      request:crypto.randomUUID(),edits:[{path:["slides","p1"],value:slide}]});
    const saved=(await api("/api/state/"+id)).deck;
    url.searchParams.set("deck",id);
    const editor=await b.newPage({viewport:{width:1366,height:768}});
    editor.on("pageerror",e=>report.errors.push(e.message));
    await editor.goto(url.href);
    await measure(editor,"#canvas","editor");
    assert.deepEqual((await api("/api/state/"+id)).deck,saved);
    const response=await fetch(url.origin+"/api/export/"+id+"?format=html",{headers});
    assert(response.ok);const file=path.join(out,"math.html");
    fs.writeFileSync(file,Buffer.from(await response.arrayBuffer()));
    const p=await b.newPage({offline:true,viewport:{width:1024,height:768},deviceScaleFactor:1.25});
    p.on("pageerror",e=>report.errors.push(e.message));
    await p.goto(pathToFileURL(file).href);await p.locator("#stage .layer").first().waitFor({state:"attached"});
    await p.keyboard.press("ArrowRight");await measure(p,"#stage","forward");
    await p.keyboard.press("ArrowLeft");await p.waitForTimeout(320);await p.keyboard.press("ArrowRight");
    await measure(p,"#stage","replay");
    assert.deepEqual(await p.evaluate(()=>JSON.parse(document.querySelector("#classpage-data").textContent).deck),saved);
    assert.deepEqual(report.errors,[]);report.pass=true;
  }finally{
    await b.close();fs.writeFileSync(path.join(out,"measure.json"),JSON.stringify(report,null,2));
  }
})().catch(e=>{console.error(e.message.slice(0,300));process.exitCode=1});
