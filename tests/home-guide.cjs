// Run with an isolated Keye profile via the native test harness.
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const {chromium}=require(process.env.KEYE_BROWSER_TOOLS||"playwright-core");
const [mode,folder]=process.argv.slice(2),guide="可页上手指南";
const record={mode,errors:[],checks:[],sizes:[],pass:false};
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const ok=name=>{record.checks.push(name);console.log('PASS',name)};
let b,p,dev;
async function screen(label,clip){
  const output={path:path.join(folder,label+'.png'),scale:"css"};
  if(clip)output.clip=clip;
  await p.screenshot(output);
}
async function viewport(width,height,deviceScaleFactor=1.5){
  await dev.send("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor,mobile:false});
  await pause(325);
}
const titles=()=>p.locator("#items .card-title").allTextContents();
const card=name=>p.locator("#items a.card").filter({has:p.locator('.card-title').filter({hasText:new RegExp("^"+name+"$")})}).first();
async function menu(name,key,keyboard=false){
  const node=card(name);
  if(keyboard){await node.focus();await p.keyboard.press("Shift+F10")}
  else await node.click({button:"right"});
  await p.locator('#deckMenu').waitFor({state:"visible"});
  const r=await p.locator('#deckMenu').boundingBox();
  const size=await p.evaluate(()=>[innerWidth,innerHeight]);
  assert(r.x>=-1&&r.y>=-1&&r.x+r.width<=size[0]+1&&r.y+r.height<=size[1]+1);
  const button=p.locator('#deckMenu button[data-action="'+key+'"]');
  await button.waitFor({state:"visible"});
  return button;
}
async function action(name,key,expected,shot,keyboard=false){
  const btn=await menu(name,key,keyboard);
  assert.equal(await btn.innerText(),expected);
  if(shot){await btn.hover();await pause(110);await screen(shot)}
  if(keyboard){
    assert.equal(key,'pin');
    await p.keyboard.press('ArrowDown');
    const play=p.locator('#deckMenu [data-action="play"]');
    assert.equal(await play.innerText(),'播放');
    assert(await play.evaluate(el=>document.activeElement===el));
    await p.keyboard.press('ArrowDown');
    assert(await btn.evaluate(el=>document.activeElement===el));await p.keyboard.press('Enter');
  }else await btn.click();
  await p.locator('#deckMenu').waitFor({state:'hidden'});
  await p.waitForFunction(()=>!document.getElementById('newDeck').disabled);
  await pause(215);
}
async function first(){
  await p.locator('#items .paper .slide-canvas img').first().waitFor();
  await p.waitForFunction(()=>[...document.querySelectorAll('#items .paper img')].every(q=>q.naturalWidth>0));
  assert.deepEqual(await titles(),[guide]);
  assert((await p.locator('#items .metadata').innerText()).includes('点击开始学习'));
  await screen("home");ok("one visible unread guide with poster");
  await card(guide).click();
  await p.locator('#canvas [data-object=head]').waitFor();
  assert.equal(await p.locator('#thumbs .thumb').count(),15);
  await p.click("#connectAgent");
  await p.locator('#sessionSheet').waitFor();
  const host=p.locator('#sessionSheet select[aria-label="Agent 软件"]');
  await host.selectOption({label:'DeepSeek Harness'});
  await pause(190);
  for(const [width,height,ratio] of [[1440,900,1.5],[980,650,1.25],[760,500,1],[560,356,1.5]]){
    await viewport(width,height,ratio);
    for (const type of ["agent","api"]){
      await p.click('[data-tab="'+type+'"]');
      const close=p.locator("#dismiss");await close.hover();await pause(155);
      const data=await p.evaluate(()=>{
        const a=document.getElementById('dismiss'),b=document.querySelector('.connection-tabs'),h=document.getElementById('dtitle');
        const ra=a.getBoundingClientRect(),rb=b.getBoundingClientRect(),rh=h.getBoundingClientRect(),d=document.querySelector('#dialog').getBoundingClientRect();
        const x=ra.left+ra.width/2, mid=document.elementFromPoint(x,(ra.bottom+rb.top)/2);
        return {gap:rb.top-ra.bottom,hovered:a.matches(':hover'),width:ra.width,height:ra.height,
          blocked:!!mid?.closest("button"),labelGap:ra.x-rh.right,
          hover:getComputedStyle(a).backgroundColor,clip:{x:d.left,y:d.top,width:d.width,height:d.height}};
      });
      record.sizes.push({width,height,ratio,type,...data});
      assert(data.hovered&&data.gap>=10&&data.width>=32&&data.height>=32&&!data.blocked&&data.labelGap>10);
      if(width===1440||width===760)await screen(type+'-'+width,data.clip);
    }
    await p.click('[data-tab=agent]');
  }
  await p.click("#dismiss");
  await p.locator("#dialog").waitFor({state:"hidden"});
  ok("both connection tabs, hover, clear gap, close control, four sizes");
  await viewport(1440,900);
  await p.click('#returnHome');await p.locator('#items .card').first().waitFor();
  assert(!(await p.locator('#items .metadata').innerText()).includes('点击开始学习'));
  ok("real timestamps after opening");
  await p.evaluate(async()=>{
   for(const title of ['年度报告','市场调研','客户访谈与年度预算安排调整方案－较长文稿名称演示']){
     const doc=await api('/api/create',{title});
     if(title==='年度报告')await api('/api/open/'+doc.id,{});
   }
   await loadHome();
  });
  assert.deepEqual(await titles(),['年度报告',guide]);
  await action(guide,"pin","置顶","pin-menu");
  assert.equal((await titles())[0],guide);
  assert.equal(await card(guide).locator('.pinned-mark').count(),1);
  await p.click('#all');await action('市场调研','pin','置顶',null,true);
  await p.click('#recent');assert.deepEqual(await titles(),['市场调研',guide,'年度报告']);
  await p.click('#all');await p.click('#listView');
  for(const sort of ['name','modified','created','opened']){
    await p.locator('#sort [data-sort='+sort+']').click();
    assert.deepEqual((await titles()).slice(0,2),['市场调研',guide]);
  }
  await p.mouse.move(5,5);await pause(320);await screen("pinned-list");
  await p.click('#gridView');await pause(360);await screen("pinned-grid");
  ok("mouse/keyboard pin, recent and all, four sort modes and two layouts");
  await p.locator('#query').fill("指南");assert.deepEqual(await titles(),[guide]);await p.fill('#query','');
  await action('市场调研','visibility','隐藏显示');
  assert(!(await titles()).includes('市场调研'));
  await p.click('#recent');assert(!(await titles()).includes('市场调研'));
  await p.click('#concealed');assert.deepEqual(await titles(),['市场调研']);
  await action('市场调研','visibility','恢复显示');await p.click('#all');
  assert.equal((await titles())[0],'市场调研');
  await p.click('#batch');await card(guide).click({button:"right"});
  assert(!await p.locator('#deckMenu').isVisible());await p.click("#batch");
  ok("search, hiding/restoring, batch mode");
  await viewport(724,446,1.25);
  const menuItem=await menu(guide,'pin');
  assert.equal(await menuItem.innerText(),'取消置顶');
  await p.keyboard.press("Escape");await p.locator('#deckMenu').waitFor({state:"hidden"});
  await p.click("#listView");
  assert(await p.locator('.pinned-mark').count()===2);
  await screen("narrow");
}
async function again(){
  assert.deepEqual(await titles(),['市场调研',guide,'年度报告']);
  assert.equal(await p.locator('.pinned-mark').count(),2);
  ok('order and pins persisted on restart');
  await action('市场调研','pin','取消置顶','unpin-menu');
  assert.deepEqual(await titles(),[guide,'年度报告']);
  await action(guide,'pin','取消置顶');
  assert.deepEqual(await titles(),['年度报告',guide]);
  await p.click('#all');
  await action(guide,'pin','置顶');
  await action(guide,'copy','复制副本');
  assert.equal(await p.locator('.pinned-mark').count(),1);
  assert((await titles()).includes(guide+' - 副本'));
  await action(guide,'delete','从库中移除');
  await p.click("#confirmManage");
  await p.waitForFunction(()=>!document.querySelector('#newDeck').disabled);
  assert(!(await titles()).includes(guide));
  assert.equal(await p.locator('.pinned-mark').count(),0);
  ok("unpin restores sorting, copy independent, delete clears pin");
}
(async()=>{
 try{
   assert(fs.existsSync(path.join(folder,'test-only.marker')),'isolated profile only');
   for(let i=0;i<95&&!b;i++){try{b=await chromium.connectOverCDP(process.env.STUDIO_CDP,{timeout:560})}catch{await pause(173)}}
   assert(b);
   const c=b.contexts()[0];p=c.pages()[0]||await c.waitForEvent('page');
   p.on("pageerror",e=>record.errors.push(e.message.slice(0,200)));p.setDefaultTimeout(8200);
   dev=await c.newCDPSession(p);
   await p.locator('#newDeck').waitFor({timeout:19000});
   await viewport(1440,900);await p.locator('#items .card').first().waitFor();
   if(mode==="first")await first();
   else if(mode==="again")await again();
   else {
     await p.click('#all');
     assert(!(await titles()).includes(guide));
     assert((await titles()).includes(guide+" - 副本"));
     ok("deleted guide stayed deleted after reinstall and restart");
   }
   assert.deepEqual(record.errors,[]);
   record.titles=await titles();record.pass=true;
 }catch(e){
   record.failure=e.stack.slice(0,750);console.error(record.failure);process.exitCode=1;
   await p?.screenshot({path:path.join(folder,"failed.png"),scale:"css",timeout:3200}).catch(()=>{});
 }finally{
   fs.writeFileSync(path.join(folder,'ui.json'),JSON.stringify(record,null,2));
   if(dev)await dev.send("Emulation.clearDeviceMetricsOverride").catch(()=>{});
   if(b)await b.close()
 }
})();
