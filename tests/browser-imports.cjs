// Isolated browser-only integration. The profile, samples and disposable payload are supplied by the runner.
const path = require("node:path"), fs = require("node:fs"), assert = require("node:assert/strict");
const {spawn} = require("node:child_process"), readline = require("node:readline"), {once} = require("node:events");
const {chromium} = require(process.env.KEYE_BROWSER_TOOLS || "playwright-core");
const [stage, work, fixtures] = process.argv.slice(2).map(f=>path.resolve(f));
// A local, non-sensitive slow fixture lets fast PCs exercise cancellation.
const sample = name => name === "海岛 演练.PpTx" && process.env.KEYE_IMPORT_STRESS_SAMPLE
  ? path.resolve(process.env.KEYE_IMPORT_STRESS_SAMPLE) : path.join(fixtures,name);
assert(stage.includes("staging") && !fs.existsSync(work));
fs.mkdirSync(work,{recursive:true});
const proc = spawn(path.join(stage,"runtime/python.exe"),
  ["-B","-X","utf8",path.join(stage,"app/studio.py"),"--desktop","--port","0","--home",work,"serve"],
  {cwd:stage,windowsHide:true,env:{...process.env,LOCALAPPDATA:work,CLASSPAGE_STUDIO_HOME:work,CODEX_HOME:path.join(work,"codex")}});
const stopped = once(proc,"exit"), report = {steps:[],errors:[],pass:false};
let b,p;
const ok = text => {report.steps.push(text);console.log("PASS",text)};
async function select(button,names) {
  const [picker] = await Promise.all([p.waitForEvent("filechooser"),p.click(button)]);
  assert(picker.isMultiple());
  await picker.setFiles(names.map(sample));
}
const waitDone = count => p.waitForFunction(n=>document.querySelectorAll("#importList li[data-state=done]").length===n,
  count,{timeout:120000});
const waitHome = () => p.waitForFunction(()=>!!document.querySelector("#convertPpt")?.onclick);
(async()=>{
  try {
    const [line]=await once(readline.createInterface({input:proc.stdout}),"line");
    b=await chromium.launch({channel:"msedge",headless:true});
    p=await b.newPage({viewport:{width:1040,height:680}});
    p.setDefaultTimeout(15000);
    p.on("pageerror",e=>report.errors.push(e.message.slice(0,240)));
    await p.goto(JSON.parse(line).url);
    await waitHome();
    assert(!await p.locator("#conversionSettings").isVisible());
    const origin=new URL(p.url()).origin;
    const anonymous=await fetch(origin+"/api/imports");
    assert.equal(anonymous.status,401);
    const forged=await p.evaluate(async path=>{
      const manifest=JSON.stringify({files:[{path,name:"早期演示.PPT",grant:"forged"}],mode:"open"})+"\n";
      return (await fetch("/api/imports",{method:"POST",body:manifest})).status;
    },sample("早期演示.PPT"));
    assert.equal(forged,400);
    ok("Import history requires authentication and arbitrary paths are rejected");
    const [ppt,pptx,large]=["早期演示.PPT","图形 演示.PpTx","海岛 演练.PpTx"];
    await p.click("#convertPpt");
    // Keep the first job active long enough to exercise backgrounding and reload.
    await select("#batchImport",[large,ppt]);
    await p.locator("#importList [data-state=running]").first().waitFor();
    await p.click("#backgroundImports");
    await p.reload();
    await waitHome();
    await p.click("#convertPpt");
    await waitDone(2);
    const records=await p.evaluate(()=>api("/api/imports"));
    assert(records.every(j=>j.result.deck&&!j.result.file));
    assert.equal(records.length,2);
    await p.locator("#importList button").first().click();
    await p.locator("#thumbs .thumb").first().waitFor();
    assert.deepEqual(await p.evaluate(()=>[S.deck.pptEngine,S.deck.pptImportVersion]),["native",3]);
    await p.click("#returnHome");
    await waitHome();
    ok("Picker uploads two presentations once, browser reload preserves jobs and editor opens on demand");
    await p.click("#convertPpt");
    await p.click("#clearImports");
    await p.locator("#importList li").first().waitFor({state:"detached"});
    await select("#convertOnly",[pptx,"逐字播放.pptx"]);
    await waitDone(2);
    await p.screenshot({path:path.join(work,"downloads.png")});
    const downloads=[];
    for(const link of await p.locator("#importList a").all()) {
      const [file]=await Promise.all([p.waitForEvent("download"),link.click()]);
      const target=path.join(work,file.suggestedFilename());
      await file.saveAs(target);
      assert(fs.readFileSync(target,"utf8").includes("id='classpage-data'"));
      downloads.push(file.suggestedFilename());
    }
    assert.deepEqual(downloads.sort(),["图形 演示.htmlppt","逐字播放.htmlppt"].sort());
    p.once("dialog",d=>d.accept());
    await p.click("#clearImports");
    await p.locator("#importList li").first().waitFor({state:"detached"});
    ok("Two independent HTMLPPT downloads and clear with confirmation");
    await p.click("#backgroundImports");
    const dev=await p.context().newCDPSession(p);
    // A second drop of the identical file and name hits the working copy.
    // Give the cancellation exercise its own source identity.
    const fresh=path.join(work,"fresh-source.pptx");
    fs.copyFileSync(sample(large),fresh,fs.constants.COPYFILE_EXCL);
    const data={items:[],dragOperationsMask:1,files:[fresh,sample("网页测试.HTML")]};
    for(const type of ["dragEnter","dragOver","drop"])await dev.send("Input.dispatchDragEvent",{type,x:120,y:110,data});
    await p.locator("#importList li[data-state=running]").waitFor();
    report.beforeCancel=await p.evaluate(async()=>(await api("/api/imports")).map(j=>[j.state,j.progress]));
    await p.click("#cancelImports");
    report.afterCancel=await p.evaluate(async()=>(await api("/api/imports")).map(j=>[j.state,j.progress]));
    await p.waitForFunction(()=>document.querySelectorAll("#importList li[data-state=cancelled]").length===2);
    assert.deepEqual(report.errors,[]);
    ok("Drop mixed files and cancel all in the browser");
    report.pass=true;
  } catch(e) {
    report.error=e.stack.slice(0,1100);console.error(report.error);process.exitCode=1;
    if(p){
      report.finalJobs=await p.evaluate(async()=>(await api("/api/imports")).map(j=>[j.state,j.progress])).catch(()=>[]);
      await p.screenshot({path:path.join(work,"failed.png")}).catch(()=>{});
    }
  } finally {
    await b?.close();
    proc.stdin.end();
    report.exit=(await stopped)[0];
    fs.writeFileSync(path.join(work,"result.json"),JSON.stringify(report,null,2));
    if(report.exit!==0)process.exitCode=1;
  }
})();
