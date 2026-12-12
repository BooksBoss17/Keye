"use strict";
const {chromium}=require(process.env.KEYE_BROWSER_TOOLS||'playwright-core');
const {pathToFileURL}=require("node:url");
const {join}=require("node:path");
const [dir,...keys]=process.argv.slice(2);
(async()=>{
  const browser=await chromium.launch({channel:"msedge",headless:true});
  try {
    for (const key of keys) {
      const p=await browser.newPage({viewport:{width:676,height:260},deviceScaleFactor:1,offline:true});
      const faults=[];
      p.on("pageerror",e=>faults.push(e.message));
      p.on("request",r=>{if(/^https?:/i.test(r.url()))faults.push(r.url())});
      await p.goto(pathToFileURL(join(dir,key+".html")).href);
      const f=await (await p.locator("iframe").elementHandle()).contentFrame();
      await f.waitForFunction(()=>document.body?.dataset.ready||document.body?.dataset.failed,null,{timeout:8000})
        .catch(error=>faults.push(error.message));
      if(!await f.evaluate(()=>document.body?.dataset.ready))faults.push("Check this preview and WebGL support.");
      if(faults.length)throw Error(key+": "+faults.join(", "));
      await f.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
      await p.screenshot({path:join(dir,key+".png")});
      console.log(key+" OK");await p.close();
    }
  } finally {await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
