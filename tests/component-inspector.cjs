const {chromium}=require(process.env.STUDIO_PLAYWRIGHT||'playwright-core'),assert=require('node:assert/strict'),fs=require('fs'),path=require('path');
const [home,result]=process.argv.slice(2);
const url=new URL(JSON.parse(fs.readFileSync(path.join(home,'session.json'))).url);
const headers={'Authorization':'Bearer '+new URLSearchParams(url.hash.slice(1)).get('access'),'Content-Type':'application/json'};
async function req(route,body){const r=await fetch(url.origin+route,{headers,method:body?'POST':'GET',body:body?JSON.stringify(body):undefined});assert.ok(r.ok);return r.json()}
(async()=>{
 const {id}=await req('/api/create',{title:'模式选择验证'});
 const state=async()=>(await req('/api/state/'+id)).deck.slides.p1;
 const demo={type:'component',name:'场景',text:'',x:130,y:120,w:410,h:272,rotation:0,size:24,color:'#224466',fill:'transparent',align:'left',bold:false,font:'system-ui',actions:['go'],html:'<button>Try</button><input type=checkbox aria-label=Switch>'};
 await req('/api/edit/'+id,{op:'edit',base:0,request:crypto.randomUUID(),edits:[
  {path:['slides','p1','elements','demo'],value:demo},{path:['slides','p1','order'],value:['demo']},
  {path:['slides','p1','steps'],value:[{target:'demo',effect:'component',action:'go',delay:0,duration:0,trigger:'click'}]}
 ]});
 const b=await chromium.launch({channel:process.env.STUDIO_CHANNEL||'msedge'});
 const p=await b.newPage({viewport:{width:1440,height:920}});p.setDefaultTimeout(5200);const errors=[];p.on('pageerror',e=>errors.push(e.message));
 try{
  url.searchParams.set('deck',id);await p.goto(url.href);
  const choose=async()=>{await p.locator('[data-inspector=layers]').click();await p.locator('[data-object-id=demo]').click();await p.locator("#chatTab").click()};
  const mode=p.getByLabel("播放方式",{exact:true});
  await choose();
  assert(await p.locator("#designRibbon select[aria-label=播放方式]").isVisible());
  await p.click("#componentOptions");
  await p.locator(".details-sheet summary").click();
  assert(await p.getByLabel("HTML",{exact:true}).isVisible());
  await p.keyboard.press("Escape");
  assert.equal(await mode.inputValue(),'');
  async function change(label,value,field,expected){
    await p.getByLabel(label,{exact:true}).selectOption(value);
    for(let i=0;i<40;i++){
      if((await state()).elements.demo[field]===expected){await p.waitForTimeout(260);return}
      await p.waitForTimeout(80)
    }
    throw Error('Mode not saved: '+value)
  }
  for(let value of ['auto','interactive','hybrid','step','']){
   await change('播放方式',value,'playbackMode',value||undefined);
   if(value==='auto'){
    await change('进入时动作','go','entryAction','go');
    await change('局部播放','full','localPlayback','full');
   }
   if(value==='interactive'){
    assert.equal(await p.getByLabel("局部播放",{exact:true}).count(),0);
    await change('跨页返回','save','rememberState',true);
    await p.screenshot({path:path.join(result,'inspector.png')})
   }
   if(value==='step'){
    assert.equal(await p.getByLabel("局部播放",{exact:true}).inputValue(),'full');
    await change('局部播放','','localPlayback',undefined);
   }
   // A passive frame cannot post a selection. Hit the canvas with actual
   // pointer input, and verify that active controls still get their clicks.
   const layer=p.locator('#canvas .layer[data-object=demo]');
   const live=layer.locator('iframe.component-frame');
   await live.waitFor();
   const rev=await p.evaluate(()=>S.revision);
   await p.locator('#canvas').click({position:{x:15,y:15}});
   await p.waitForFunction(()=>selected.length===0);
   const passive=value==='step'||value==='auto';
   assert.equal(await live.evaluate(el=>el.inert),passive);
   if(passive){
    const r=await live.boundingBox();
    await p.mouse.click(r.x+r.width/2,r.y+r.height/2);
   }else{
    const control=p.frameLocator('#canvas .layer[data-object=demo] iframe.component-frame').getByRole('checkbox',{name:'Switch'});
    await control.click();
    assert(await control.isChecked());
   }
   await p.waitForFunction(()=>selected.length===1 && selected[0]==='demo' &&
     document.querySelector('#canvas .layer[data-object=demo].selected'));
   assert.equal(await p.evaluate(()=>S.revision),rev);
   assert.equal(await mode.inputValue(),value);
   await p.locator('[data-inspector=time]').click();
   const number=await p.locator('.step-number').first().textContent();
   assert.equal(number,['auto','interactive'].includes(value)?'跳过':'1');
   await p.locator("#chatTab").click()
  }
  const pg=await state();assert.equal(pg.steps.length,1);assert.equal(pg.elements.demo.playbackMode,undefined);
  assert.deepEqual(errors,[]);console.log('Inspector modes, timeline, persistence and original data passed')
 }catch(e){await p.screenshot({path:path.join(result,'inspector-error.png')});throw e}
 finally{await b.close()}
})().catch(e=>{console.error(e.message.split('\n').slice(0,4).join(' '));process.exitCode=1})
