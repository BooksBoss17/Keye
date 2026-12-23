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
 const observe=r=>{if(r.url().includes('/api/component-resources'))calls.push({type:r.method(),path:new URL(r.url()).pathname})};
 p.on("request",observe);
 await p.click(home?"#homeSettings":"#settings");
 await p.click(id+'-tab-resources');
 const modal=p.locator(id),root=modal.locator('.resource-browser');
 const snap=name=>modal.screenshot({path:path.join(dir,label+'-'+name+'.png'),scale:'css'});
 const loaded=async()=>{
   await root.locator(".resource-tile").last().waitFor();
   await p.waitForFunction(()=>[...document.querySelectorAll('.resource-tile img')].every(i=>i.naturalWidth>0));
   assert.deepEqual(await root.locator(".resource-tile strong").allTextContents(),["三维场景","旋转观察","模型动画","交互图表","关系网络","碰撞模拟"]);
   assert.equal(await root.locator("iframe,select,textarea,input").count(),0);
   assert(!/\.js|D3|three|GLTF|echarts|orbit|编译|勾选/i.test(await root.innerText()));
 };
 const layout=async(w,h,d)=>{
   await win(w,h,d);
   const stats=await modal.evaluate(node=>{
     const host=node.querySelector(".prefs-main"),area=node.querySelector(".resource-browser");
     const gaps=[...area.querySelectorAll('.resource-tile,.resource-nav button')].map(n=>n.getBoundingClientRect());
     const pairs=gaps.flatMap((box,i)=>gaps.slice(i+1).map(b=>Math.max(box.left-b.right,b.left-box.right,box.top-b.bottom,b.top-box.bottom)));
     return {width:area.clientWidth,overflow:Math.max(...[area,host,node].map(q=>q.scrollWidth-q.clientWidth)),
       minGap:Math.min(...pairs),height:area.clientHeight,verticalScroll:host.scrollHeight-host.clientHeight,
       outside:node.scrollHeight-node.clientHeight};
   });
   result.gaps.push({label,w,h,d,...stats});
   assert(stats.minGap>=6.9 && stats.overflow<=2 && stats.outside<=2,JSON.stringify(stats));
   if(w>=900&&h>=600)assert(stats.verticalScroll<=1,JSON.stringify(stats));
 };
 await loaded();
 assert(!calls.some(v=>v.path.includes("/demo/")));
 await snap("grid");
 if(!home){
   for(const [w,h,d] of [[980,610,1.25],[700,440,1],[420,590,1.5],[480,320,1.25]]){
     await layout(w,h,d);await snap("grid-"+w);
   }
   await layout(1440,900,1.5);
 }
 ok(label+" six previews, no technical choices, no preloading of runtimes");
 await root.locator(".resource-tile").first().click();
 for(let index=0;index<6;index++){
   const el=root.locator(".resource-stage iframe");
   const frame=await (await el.elementHandle()).contentFrame();
   await frame.waitForFunction(()=>document.body?.dataset.ready==="true");
   await wait(index===3?870:180);
   assert.equal(await root.locator('iframe').count(),1);
   assert.equal(await el.getAttribute("sandbox"),"allow-scripts");
   const title=await root.locator('h3').innerText();
   assert.equal(title,await el.getAttribute('title'));
   const box=await el.boundingBox();
   let x=box.x+box.width*.45,y=box.y+box.height*.49;
   if(index===4){
     const hub=await frame.locator(".bubble circle").first().boundingBox();
     x=hub.x+hub.width/2;y=hub.y+hub.height/2;
   }
   if([2,5].includes(index))await p.mouse.click(x,y);
   else if(index===3)await p.mouse.move(x,y);
   else {
     await p.mouse.move(x,y);await p.mouse.down();
     await p.mouse.move(x+79,y+36,{steps:12});await p.mouse.up();
   }
   await frame.waitForFunction(()=>document.body.dataset.moved==="yes");
   await wait(280);
   if(index===3)assert((await frame.locator('body').innerText()).includes('单'));
   await snap("preview-"+index);
   if(index===1)await p.mouse.dblclick(x,y);
   if(!home&&index===3){
     await layout(420,590,1.5);await snap("detail-420");
     await layout(480,320,1);await snap("detail-480");
     await layout(1440,900,1.5);
   }
   if(index<5)await root.locator('[aria-label="下一个预览"]').click();
   else await root.locator(".resource-return").click();
   await wait(100);assert(frame.isDetached());
   ok(label+" "+title+" interactive, detached on exit");
 }
 await loaded();
 await root.locator(".resource-tile").last().click();
 await root.locator('[aria-label="上一个预览"]').click();
 await root.locator('[aria-label="下一个预览"]').click();
 await modal.locator(".prefs-tab").first().click();
 await wait(420);assert.equal(await root.locator("iframe").count(),0);
 await p.click(id+'-tab-resources');await loaded();
 await root.locator('.resource-tile').nth(1).click();
 await modal.locator('.prefs-close').click();await wait(480);
 assert.equal(await root.locator("iframe").count(),0);
 p.off("request",observe);
 assert(calls.every(v=>v.type==="GET"));
 result[label+"Calls"]=calls;
 ok(label+" fast next/previous + switch category + close; no orphan frames");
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
     await p.click('#settings');
     await p.click('#editorSettings-tab-resources');
     await p.locator(".resource-tile").first().click();
     for(let i=0;i<3;i++){
       const poster=p.locator(".resource-stage img");
       await poster.waitFor();
       await p.waitForFunction(()=>document.querySelector(".resource-stage img")?.naturalWidth>0);
       assert.equal(await p.locator(".resource-stage iframe").count(),0);
       assert.match(await p.locator(".resource-help").innerText(),/示例画面/);
       await p.locator("#editorSettings").screenshot({path:path.join(dir,"fallback-"+i+".png"),scale:"css"});
       await p.locator('[aria-label="下一个预览"]').click();
     }
     const frame=await (await p.locator(".resource-stage iframe").elementHandle()).contentFrame();
     await frame.waitForFunction(()=>document.body.dataset.ready==="true");
     await p.click("#editorSettings .prefs-close");
     assert.deepEqual(result.errors,[]);assert.deepEqual(result.blocked,[]);
     ok("all three 3D previews replace themselves with a cover without WebGL; chart still interactive");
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
     const before=await p.evaluate(()=>({revision:S.revision,status:document.getElementById("saved").innerText,doc:docId}));
     await gallery();
     const after=await p.evaluate(()=>({revision:S.revision,status:document.getElementById("saved").innerText,doc:docId}));
     assert.deepEqual(before,after);assert(original.equals(fs.readFileSync(doc)));
     assert.equal(await p.evaluate(()=>typeof window.THREE),'undefined');
     ok("gallery leaves the file, revision, save status and host window unchanged");
     await p.click("button[data-inspector=layers]");await p.click("#panelbody [data-object-id=scene]");
     await p.locator("#designBody #componentOptions").waitFor();
     assert.equal(await p.locator(".library-choose").count(),0);
     assert(!/选用资源|资源库|Three\.js|OrbitControls/i.test(await p.locator("#designBody").innerText()));
     const oldNotes=pack().deck.slides.p1.notes;
     await p.locator("#canvas").click({position:{x:1,y:1}});
     const heading=p.getByLabel('页标题',{exact:true});
     const text=await heading.inputValue()+" · 资源预览保存验收";
     await heading.fill(text);await heading.blur();await wait(450);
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
