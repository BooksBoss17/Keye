// Browser acceptance for a self-contained deck containing every registered library.
const {chromium}=require(process.env.KEYE_BROWSER_TOOLS||"playwright-core");
const {pathToFileURL}=require("node:url"),path=require("node:path"),fs=require("node:fs"),assert=require("node:assert/strict");
const [file,target]=process.argv.slice(2), dir=path.resolve(target);
fs.mkdirSync(dir,{recursive:true});
const report={file,pass:false,results:[],errors:[],network:[],warnings:[]};
(async()=>{
 report.channel=process.env.KEYE_TEST_BROWSER||"msedge";
 const b=await chromium.launch({channel:report.channel,headless:true});
 report.version=b.version();
 const p=await b.newPage({viewport:{width:1280,height:720},offline:true});
 try{
   p.on("request",r=>{if(/^https?:/.test(r.url()))report.network.push(r.url().slice(0,100))});
   p.on("console",m=>{if(m.type()==="error")report.errors.push(m.text().slice(0,175));if(m.type()==="warning")report.warnings.push(m.text().slice(0,160))});
   p.on("pageerror",e=>report.errors.push(e.message.slice(0,170)));
   p.setDefaultTimeout(4600);
   await p.goto(pathToFileURL(path.resolve(file)).href);
   const step=async(key,ms=540)=>{await p.keyboard.press(key,{delay:28});await p.waitForTimeout(ms)};
   async function ready(expected,save=''){
     const e=await p.locator("#stage iframe.component-frame").elementHandle();
     const f=await e.contentFrame();
     await f.waitForFunction(x=>document.querySelector("output")?.value.startsWith(x),expected);
     assert.equal(await e.getAttribute("sandbox"),"allow-scripts");
     const data=await f.evaluate(()=>({out:document.querySelector('output').value,three:typeof THREE,d3:typeof d3,charts:typeof echarts,matter:typeof Matter}));
     report.results.push(data);
     if(save) await p.screenshot({path:path.join(dir,save+'.png')});
     assert(await p.evaluate(()=>[typeof THREE,typeof d3,typeof echarts,typeof Matter].every(x=>x==='undefined')));
     return f;
   }
   await p.waitForTimeout(670);
   let f=await ready("orbit 160","01-orbit");
   await p.mouse.move(499,303);await p.mouse.down();await p.mouse.move(295,332,{steps:18});await p.mouse.up();
   await p.waitForTimeout(280);
   assert.notEqual(await f.locator('output').textContent(),report.results[0].out);
   await step("ArrowDown");await ready("gltf 3");
   await step("ArrowDown");await ready("echarts 120","03-echarts");
   await step("ArrowDown");await ready("gravity ok");
   await step("ArrowDown");await ready("D3 16");
   await step("ArrowDown",28);await step("ArrowRight",620);await ready("0.20.0 advance 6");
   await step("ArrowLeft");await ready("ready");
   await step("ArrowRight");await ready("0.20.0 advance 6");
   await step("ArrowRight");await ready("svg only");
   await step("ArrowUp");await ready("ready");
   assert.deepEqual(report.network,[]);assert.deepEqual(report.errors,[]);
   report.pass=true;
 }catch(e){
   report.error=e.stack.slice(0,440);process.exitCode=1;
   await p.screenshot({path:path.join(dir,'failure.png')}).catch(()=>{});
 }finally{
   await b.close();
   console.log(report.pass,report.results.map(r=>r.out),report.errors,report.error);
   fs.writeFileSync(path.join(dir,'result.json'),JSON.stringify(report,null,2));
 }
})();
