// Run against an isolated library and its own offline export.
// On activation, both edges of the board must accept ink at the final coordinates.
const {chromium} = require(process.env.STUDIO_PLAYWRIGHT || "playwright-core");
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const {pathToFileURL} = require("node:url");
const [home,out,channel="msedge"] = process.argv.slice(2);
const url = new URL(JSON.parse(fs.readFileSync(path.join(home,"session.json"))).url);
assert.equal(url.hostname,"127.0.0.1");
const headers = {Authorization:"Bearer "+new URLSearchParams(url.hash.slice(1)).get("access"),
  "Content-Type":"application/json"};
const report={channel,results:[],errors:[]};
(async()=>{
  const reply=await fetch(url.origin+"/api/create",{headers,method:"POST",body:JSON.stringify({title:"快速板书"})});
  assert(reply.ok);
  const {id}=await reply.json();
  const raw=await fetch(url.origin+"/api/export/"+id+"?format=html",{headers});
  assert(raw.ok);
  const original=path.join(out,"source.html");
  fs.writeFileSync(original,Buffer.from(await raw.arrayBuffer()));
  const browser=await chromium.launch({channel});
  try {
    for(const [index,method] of ["click","tap"].entries()){
      const p=await browser.newPage({hasTouch:true,offline:true,viewport:{width:1366,height:768},deviceScaleFactor:1.25});
      p.setDefaultTimeout(6500);
      p.on("pageerror",err=>report.errors.push(err.message));
      const button=name=>p.getByRole("button",{name,exact:true}).first();
      await p.goto(pathToFileURL(original).href);
      await p.locator(".board-enter").nth(index).waitFor();
      await p.evaluate(()=>{
        window.targets=[];
        document.addEventListener("pointerdown",e=>{
          if(Math.abs(e.clientX-250)<2){
            const pane=document.querySelector(".board-pane");
            window.targets.push({onBoard:!!e.target.closest(".board-pane .presenter-ink"),
              left:pane.getBoundingClientRect().left,tool:e.target.dataset.tool});
          }
        },true);
      });
      await p.locator(".board-enter").nth(index)[method]();
      // No animation wait before the first down.
      await p.mouse.move(250,330);
      await p.mouse.down();
      await p.mouse.move(720,400,{steps:10});
      await p.mouse.up();
      const hit=await p.evaluate(()=>window.targets);
      assert.equal(hit.length,1);
      assert(hit[0].onBoard && Math.abs(hit[0].left)<.5,JSON.stringify(hit));
      await p.locator(".board-back").nth(1-index).click();
      await p.keyboard.press("Escape");
      const [download]=await Promise.all([p.waitForEvent("download"),button("是，保存").click()]);
      const file=path.join(out,method+".html");
      await download.saveAs(file);
      await p.goto(pathToFileURL(file).href);
      const count=await p.locator("#classpage-data").evaluate(el=>{
        const d=JSON.parse(el.textContent).deck;
        return d.boards.map(s=>Object.values(s.elements).filter(e=>e.type==="ink").length);
      });
      assert.deepEqual(count,[1]);
      report.results.push({method,hit,count});
      await p.close();
    }
    assert.deepEqual(report.errors,[]);
    report.pass=true;
  } finally {
    fs.writeFileSync(path.join(out,"board.json"),JSON.stringify(report,null,2));
    await browser.close();
  }
})().catch(e=>{console.error(e.message.slice(0,320));process.exitCode=1});
