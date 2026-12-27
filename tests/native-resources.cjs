const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const {chromium}=require(process.env.KEYE_BROWSER_TOOLS||'playwright-core');
const [mode,dir]=process.argv.slice(2),doc=process.env.LIBRARY_TEST_DOC;
const wait=t=>new Promise(resolve=>setTimeout(resolve,t));
const result={mode,pass:false,checks:[],errors:[],blocked:[],gaps:[]};
const ok=msg=>{result.checks.push(msg);console.log('PASS',msg)};
let b,p,c,dev,show;
const capture=async(tab,n)=>tab.screenshot({path:path.join(dir,n+'.png'),scale:'css'});
function audit(page){
 page.setDefaultTimeout(8300);
 page.on("pageerror",e=>result.errors.push(e.message.slice(0,200)));
 page.on("request",r=>{if(/^https?:/.test(r.url())&&!r.url().startsWith("http://127.0.0.1:"))result.blocked.push(r.url().slice(0,63))});
}
const win=async(width,height,deviceScaleFactor)=>{
 await dev.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor,mobile:false});
 await wait(390);
};
async function scene(page,selector='#canvas iframe.component-frame'){
 const el=await page.locator(selector).last().elementHandle();
 const f=await el.contentFrame();
 await f.waitForFunction(()=>window.THREE?.REVISION==="160"&&document.querySelector("canvas.world"));
 const read=await f.evaluate(()=>({ready:!!document.querySelector('canvas').getContext('webgl2'),fallback:document.body.classList.contains('still'),hasControl:typeof THREE.OrbitControls==='function'}));
 assert(read.ready&&!read.fallback);
 return read;
}
function pack(){return JSON.parse(fs.readFileSync(doc,'utf8').split("id='classpage-data'>")[1].split("</script>")[0])}
async function gallery(home=false){
 const id=home?"#librarySettings":"#editorSettings",label=home?"home":"editor";
 const calls=[];
 const observe=r=>{if(r.url().includes('/api/component-resources'))calls.push(new URL(r.url()).pathname)};
 p.on('request',observe);
 await p.click(home?"#homeSettings":"#settings");
 await p.locator(id).waitFor();
 assert.equal(await p.locator(id+'-tab-resources').count(),0);
 assert.equal(await p.locator(id+' .resource-browser').count(),0);
 await p.click(id+" .prefs-close");
 if(!home){
   await p.click("#mediaTool");
   const works=p.locator("#mediaMenu");
   await works.waitFor();
   const choices=works.locator(".works-item");
   await choices.first().waitFor();
   assert.equal(await works.locator("iframe").count(),0);
   await choices.first().click();
   await scene(p,'#worksStage iframe');
   await p.keyboard.press('Escape');
   await works.waitFor({state:'hidden'});
   assert.equal(await works.locator("iframe").count(),0);
 }
 p.off('request',observe);
 assert.deepEqual(calls,[]);
 ok(label+" settings no longer loads resource demos");
}
(async()=>{
 try{
   assert(fs.existsSync(path.join(dir,'test-only.marker'))&&doc.includes("demo-"));
   for(let i=0;i<100&&!b;i++){
     try{b=await chromium.connectOverCDP(process.env.STUDIO_CDP,{timeout:780})}catch{await wait(180)}
   }
   assert(b);
   c=b.contexts()[0];p=c.pages()[0]||await c.waitForEvent('page');
   audit(p);dev=await c.newCDPSession(p);
   await p.locator('#canvas [data-object=scene]').waitFor({timeout:20000});
   await win(1440,900,1.5);
   assert.equal(await p.locator("#thumbs .thumb").count(),6);
   if(mode==="fallback"){
     await p.click('#mediaTool');
     await p.locator('#worksList .works-item').first().click();
     const el=await p.locator('#worksStage iframe').elementHandle();
     const inner=await el.contentFrame();
     await inner.waitForFunction(()=>document.body?.classList.contains('still'));
     await p.keyboard.press('Escape');
     await p.locator('#mediaMenu').waitFor({state:'hidden'});
     assert.deepEqual(result.errors,[]);assert.deepEqual(result.blocked,[]);
     ok("saved scene renders its fallback without WebGL");
     result.pass=true;
     return;
   }
   const initial=await scene(p);
   assert.equal(initial.hasControl,false);
   assert.equal(await p.evaluate(()=>typeof window.THREE),'undefined');
   ok("real editor loads three in the component sandbox");
   await capture(p,'editor');
   if(mode!=="reopen"){
     const original=fs.readFileSync(doc);
     const before=await p.evaluate(()=>({revision:S.revision,status:document.getElementById("save").dataset.state,doc:docId}));
     await gallery();
     const after=await p.evaluate(()=>({revision:S.revision,status:document.getElementById("save").dataset.state,doc:docId}));
     assert.deepEqual(before,after);assert(original.equals(fs.readFileSync(doc)));
     assert.equal(await p.evaluate(()=>typeof window.THREE),'undefined');
     ok("gallery leaves the file, revision, save status and host window unchanged");
     await p.click("button[data-inspector=layers]");await p.click("#panelbody [data-object-id=scene]");
     await p.locator("#designBody #componentOptions").waitFor();
     assert.equal(await p.locator(".library-choose").count(),0);
     assert(!/选用资源|资源库|Three\.js|OrbitControls/i.test(await p.locator("#designBody").innerText()));
     const oldNotes=pack().deck.slides.p1.notes;
     await p.locator('#thumbs .thumb').first().click({button:'right'});
     await p.click('[data-page-action=rename]');
     const heading=p.locator('#renameSlide');
     const text=await heading.inputValue()+" · 素材保存验收";
     await heading.fill(text);await heading.press('Enter');
     await p.waitForFunction(t=>S.deck.slides.p1.title===t && !sending,text);
     await p.click('#save');
     for(let i=0;i<45 && pack().deck.slides.p1.title!==text;i++)await wait(200);
     assert.equal(pack().deck.slides.p1.title,text);
     assert.equal(pack().deck.slides.p1.notes,oldNotes);
     assert.equal(Object.keys(pack().assets).length,8);
     assert.equal(pack().deck.slides.p1.elements.scene.dependencies.length,1);
     ok("native Save updates the same file, 7 images + 1 library");
   }
   await p.click('#thumbs .thumb[data-slide=p2]');await wait(950);
   assert(!(await scene(p)).hasControl);
   ok("other scene only receives core");
   await dev.send("Emulation.clearDeviceMetricsOverride").catch(()=>{});
   await p.click("#presentFromStart");
   for(let i=0;i<110&&!show;i++){
     show=b.contexts().flatMap(ctx=>ctx.pages()).find(x=>x.url().includes('/show.html'));if(!show)await wait(115)
   }
   assert(show);audit(show);
   assert(!(await scene(show,"#stage iframe.component-frame")).hasControl);
   await wait(650);await capture(show,'show');
   await show.keyboard.press("ArrowRight");await wait(790);
   assert(!(await scene(show,"#stage iframe.component-frame")).hasControl);
   await show.keyboard.press('ArrowRight');await wait(1900);
   const child=await (await show.locator('#stage iframe.component-frame').first().elementHandle()).contentFrame();
   assert((await child.locator('#diff').textContent()).includes('5 度'));
   ok("native player, page change, queued component step");
   await show.keyboard.press('Escape');await wait(800);
   assert(show.isClosed());
   if(mode!=="reopen"){
     await p.click("#returnHome");await p.locator("#homeSettings").waitFor();
     await win(1440,900,1.5);await gallery(true);
   }
   assert.deepEqual(result.errors,[]);assert.deepEqual(result.blocked,[]);
   result.pass=true;
 }catch(e){
   result.reason=e.stack.slice(0,745);process.exitCode=1;
   console.error(result.reason);await capture(show&&!show.isClosed()?show:p,'failed').catch(()=>{});
 }finally{
   if(show&&!show.isClosed())await show.keyboard.press("Escape").catch(()=>{});
   if(!result.pass&&p&&!p.isClosed()){
     await p.keyboard.press('Escape').catch(()=>{});
     await p.keyboard.press('Control+s').catch(()=>{});await wait(600);
   }
   fs.writeFileSync(path.join(dir,'result.json'),JSON.stringify(result,null,2));await b?.close();
 }
})();
