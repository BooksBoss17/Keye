const assert=require("node:assert/strict"),{chromium}=require(process.env.STUDIO_PLAYWRIGHT||"playwright-core");
const {pathToFileURL}=require("url"),path=require("path"),fs=require("fs");
const [file,out]=process.argv.slice(2), steps=[],errors=[];
(async()=>{
 const b=await chromium.launch({channel:process.env.STUDIO_CHANNEL||"msedge",headless:true});
 try {
  const page=await b.newPage({offline:true});
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if(/^https?:/.test(r.url()))errors.push(r.url())});
  page.setDefaultTimeout(4200);
  await page.goto(pathToFileURL(path.resolve(file)).href);
  const frame=id=>page.frameLocator('[data-object="'+id+'"] iframe');
  const iframe=id=>page.locator('[data-object="'+id+'"] iframe');
  const output=id=>frame(id).locator('output');
  const act=id=>frame(id).locator('button').click();
  const tag=i=>page.locator('[data-object="'+i+'"] .visual');
  const text=async(id,s)=>{await output(id).waitFor({state:'attached'});assert.equal(await output(id).textContent(),s)};
  const key=async(k,n,j)=>{await page.locator('#stage').evaluate(n=>{n.tabIndex=-1;n.focus()});await page.keyboard.press(k);await at(n,j)};
  async function at(n,j){
   const status=await page.locator('#controls>span').textContent();
   await page.waitForFunction(([i,j])=>document.querySelector('#controls>span').textContent===i+' / 3　·　步骤 '+j,[n,j]);
   if (n!==steps.at(-1)?.[0])
     await page.evaluate(()=>Promise.all(document.getAnimations().filter(a=>a.effect?.target?.classList.contains("slide-canvas")).map(a=>a.finished.catch(()=>{}))));
   await page.waitForTimeout(100);
   steps.push([n,j]);
  }
  await at(1,0);await text('a','start');
  assert(!(await tag(0).isVisible()));
  for(const id of ['t','a'])assert(await iframe(id).evaluate(el=>el.inert&&getComputedStyle(el).pointerEvents==='none'));
  await act('i');await text('i','1');
  await frame('i').locator('button').press('PageDown');await at(1,1);
  assert(await tag(0).isVisible());await text('i','1');
  await frame('h').locator('button').hover();await key('ArrowRight',1,2);await text('h','start');
  await act('h');await text('h','1');
  await key('ArrowRight',1,2);await text('h','1');assert(await tag(1).isVisible());
  await key('ArrowRight',1,3);await text('t','start');assert(await tag(2).isVisible());
  await key('ArrowLeft',1,2);await text('t','0');await text('a','start');await text('h','1');await text('i','1');
  assert(!(await tag(2).isVisible()));
  await key('ArrowLeft',1,1);assert(!(await tag(1).isVisible()));await text('h','1');
  await key('ArrowRight',1,2);await key('ArrowRight',1,3);
  await key('ArrowRight',2,0);
  await act('h');await act('h');await act('i');await page.waitForTimeout(1650);await text('h','2');
  await key('ArrowRight',3,0);
  await act('legacy');await key('ArrowRight',3,1);await text('legacy','start');
  await key('ArrowRight',3,2);await text('legacy','again');
  await key('ArrowLeft',3,1);await text('legacy','start');
  await key('ArrowUp',2,0);await text('i','0');await text('h','0');
  await key('ArrowUp',1,0);await text('i','1');await text('h','0');
  await output('i').evaluate(o=>{window.studioSaveState(null)});
  await page.waitForTimeout(80);await key('ArrowDown',2,0);await key('ArrowUp',1,0);await text('i','0');
  const bb=await iframe('a').boundingBox();
  await page.mouse.click(bb.x+22,bb.y+23);await at(1,1);
  await key('ArrowRight',1,2);await text('h','start');
  await key('ArrowRight',1,3);await text('h','next');
  await key('ArrowRight',1,4);await text('h','again');assert(await tag(1).isVisible());
  await key('ArrowDown',2,0);
  // Zoom belongs to the hybrid scene, and a pending delayed action may not regain control.
  await output('h').evaluate(()=>addEventListener('wheel',event=>{
    event.preventDefault();document.querySelector('output').textContent='zoom';
  },{passive:false}));
  const box=await iframe('h').boundingBox();
  await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
  await page.mouse.wheel(0,-110);await page.waitForTimeout(200);
  await text('h','zoom');await key('ArrowRight',3,0);
  await key('ArrowUp',2,0);await key('ArrowUp',1,0);
  // Synchronously queued receiver presses must not cancel zero-delay state changes.
  await page.evaluate(()=>{for(let i=0;i<4;i++)
    document.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}))});
  await at(1,4);
  assert.deepEqual(await output('h').evaluate(()=>window.commands),['start','next','again']);
  assert.equal(await output('i').evaluate(()=>window.studioSaveState('x'.repeat(17000))),false);
  assert.equal(await output('h').evaluate(()=>window.studioSaveState({x:1})),false);
  assert.deepEqual(errors,[]);
  console.log(steps.length,'playback states verified');
 }finally{if(out)fs.writeFileSync(out,JSON.stringify({steps,errors},null,2));await b.close()}
})().catch(e=>{console.error(e.stack,steps.at(-1));process.exitCode=1});
