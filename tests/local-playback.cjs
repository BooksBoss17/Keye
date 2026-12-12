const assert=require('node:assert/strict'),fs=require('fs'),path=require('path');
const {pathToFileURL}=require('url'),{chromium}=require(process.env.STUDIO_PLAYWRIGHT||'playwright-core');
const [file,out]=process.argv.slice(2);
const report={passed:[],errors:[],ok:false},ok=s=>report.passed.push(s);
(async()=>{
 const b=await chromium.launch({channel:process.env.STUDIO_CHANNEL||'msedge',headless:true});
 const p=await b.newPage({viewport:{width:1280,height:800},offline:true});
 p.on('pageerror',e=>report.errors.push(e.message));
 p.on('request',r=>{if(/^https?:/.test(r.url()))report.errors.push(r.url())});
 p.setDefaultTimeout(3800);
 const box=id=>p.locator('[data-object="'+id+'"]');
 const frame=id=>box(id).frameLocator('iframe');
 const read=(id,fn)=>frame(id).locator('body').evaluate(fn);
 const value=id=>frame(id).locator('output').textContent();
 // WebView2 CDP can return unscaled child coordinates for a transformed
 // iframe. Hit the visible control centre in the presentation viewport.
 async function pressInside(id,selector) {
   const r=await box(id).locator('iframe').boundingBox();
   const [x,y]=await frame(id).locator(selector).evaluate(n=>{
     const b=n.getBoundingClientRect();
     return [(b.x+b.width/2)/innerWidth,(b.y+b.height/2)/innerHeight];
   });
   await p.mouse.click(r.x+x*r.width,r.y+y*r.height);
   await p.waitForTimeout(70);
 }
 const click=(id,name)=>box(id).getByRole('button',{name,exact:true}).click();
 const wait=ms=>p.waitForTimeout(ms);
 async function at(n,j){
  await p.waitForFunction(([n,j])=>document.querySelector('#controls>span')?.textContent===n+' / 4　·　步骤 '+j,[n,j]);
  await wait(100);
 }
 const key=async(k,n,j)=>{await p.keyboard.press(k);await at(n,j)};
 const clock=()=>read('clock',()=>studioClock.now());
 const css=()=>read('css',()=>{const a=document.getAnimations()[0];return [a.playState,a.currentTime,a.playbackRate]});
 try {
  await p.goto(pathToFileURL(path.resolve(file)).href);await at(1,0);
  await box('css').getByText('暂停').waitFor();
  assert.equal(await box('none').locator('button').count(),0);
  assert.equal(await p.locator('.component-transport').count(),2);
  ok('no control for unsupported content');
  await p.screenshot({path:out+'.png'});
  await click('css','暂停');await at(1,0);
  const paused=await css();await wait(160);assert.deepEqual(await css(),paused);assert.equal(paused[0],'paused');
  ok('CSS pause is local');
  await click('css','1×');await at(1,0);assert.equal((await css())[2],1.5);
  await click('css','重播');await at(1,0);assert.equal((await css())[0],'running');
  assert((await css())[1]<900);ok('CSS speed and replay do not advance slide');
  const bb=await box('css').boundingBox();
  await p.mouse.click(bb.x+25,bb.y+30);await at(1,1);
  assert.deepEqual(await read('clock',()=>window.log),['一']);ok('background still advances');
  await click('clock','暂停');await at(1,1);const t=await clock();
  await wait(140);assert.equal(await clock(),t);assert((await css())[0]==='running');ok('clock pause does not stop CSS in another object');
  await click('clock','1×');await click('clock','继续');await wait(180);
  assert((await clock())>t+.18);assert.equal(await read('clock',()=>studioClock.rate),1.5);
  await click('clock','重播');await wait(100);assert((await clock())<0.7);
  assert.deepEqual(await read('clock',()=>window.log),['一']);ok('local replay uses clock, never re-sends step');
  await click('clock','暂停');await wait(120);const held=await clock();
  assert.match(await value('i'),/^示范/);await pressInside('i','button');
  await pressInside('h','button[data-studio-transport]');
  assert.equal(await read('h',()=>studioIntroSignal.aborted),false);
  await key('PageDown',1,2);
  assert.equal(await value('h'),'预设');assert.equal(await value('i'),'已选');assert.equal(await read('h',()=>aborts),1);
  ok('local pause does not take over hybrid, guided action cancels intro');
  await pressInside('h','#edit');
  await key('PageDown',1,2);
  assert(await box('note').locator('.visual').isVisible());
  assert.deepEqual(await read('h',()=>window.log),['预设']);assert.equal(await value('h'),'调查结果');
  ok('skip preset, keep grouped reveal');
  await key('PageUp',1,1);assert.equal(await value('i'),'已选');assert.equal(await value('h'),'调查结果');
  assert.equal(await clock(),held);assert.deepEqual(await read('clock',()=>window.log),['一']);
  ok('reverse caption keeps a paused segment and interactive answers');
  await key('PageDown',1,2);await key('PageDown',1,3);
  assert.deepEqual(await read('clock',()=>window.log),['一','二']);
  assert.equal(await clock(),0);ok('a new segment starts at zero under pause');
  await key('PageDown',2,0);
  await frame('example').locator('input').press('End');await wait(250);assert.equal(await value('example'),'100%');
  await p.keyboard.press('ArrowDown');await at(2,0);assert.equal(await value('example'),'99%');
  await p.keyboard.press('Tab');ok('keyboard-focused slider keeps arrow edits until focus leaves');
  await key('ArrowUp',1,0);assert.equal(await value('h'),'调查结果');assert.equal(await read('h',()=>framesRun),0);
  ok('return across slides restores result, skips intro');
  await p.reload();await at(1,0);
  assert.match(await value('h'),/^开场/);
  await pressInside('h','#edit');const count=await read('h',()=>framesRun);
  await wait(230);assert.equal(await read('h',()=>framesRun),count);
  assert.equal(await value('h'),'调查结果');assert.equal(await read('h',()=>aborts),1);
  ok('fresh show, manual takeover during running intro');
  await key('ArrowDown',2,0);
  await key('PageDown',2,1);assert.equal(await value('example'),'80%');
  await wait(150);assert.equal(await value('example'),'80%');ok('unattended authoring example uses presets');
  await key('ArrowUp',1,0);await key('ArrowDown',2,0);
  await pressInside('example','input');await wait(200);
  assert.equal(await read('example',()=>studioIntroSignal.aborted),true);
  await key('PageDown',3,0);ok('takeover skips empty click in authored example');
  await click('wait','暂停');await wait(1500);await at(3,0);
  await key('PageDown',4,0);ok('local pause cancels auto-advance but not navigation');
  assert.deepEqual(report.errors,[]);report.ok=true;
 }catch(e){report.error=e.stack;await p.screenshot({path:out+'-error.png'});throw e}
 finally{fs.writeFileSync(out,JSON.stringify(report,null,2));await b.close()}
 console.log(report.passed.length,'local playback checks passed');
})().catch(e=>{console.error(e.stack,report.passed.at(-1));process.exitCode=1})
