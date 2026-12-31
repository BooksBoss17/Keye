"use strict";
const assert = require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const {chromium}=require(process.env.STUDIO_PLAYWRIGHT||"playwright-core");
const [home,out]=process.argv.slice(2);
const session=new URL(JSON.parse(fs.readFileSync(path.join(home,"session.json"))).url);
const headers={Authorization:"Bearer "+new URLSearchParams(session.hash.slice(1)).get("access"),"Content-Type":"application/json"};
async function api(route,body){
 const r=await fetch(session.origin+route,{method:body?"POST":"GET",headers,body:body&&JSON.stringify(body)});
 if(!r.ok)throw Error((await r.text()).slice(0,140));return r.json();
}
(async()=>{
 const {id}=await api('/api/create',{title:"物理实验讲解"});
 const state=()=>api('/api/state/'+id);
 const slide={title:"闭合电路",notes:"",background:"#ffffff",transition:"fade",reference:"",backdrop:"",elements:{},order:[],steps:[]};
 for(let i=0;i<16;i++){
  const k='term'+i,text=i===12?"先猜想，再验证。".repeat(60):"实验 "+(i+1)+"　总电阻 R+r=2.5Ω+0.5Ω=3Ω，代入 I=E/(R+r)=2A";
  slide.elements[k]={name:text.slice(0,18),type:"text",text,x:30,y:8+i*32,w:895,h:28,bold:false,size:16,rotation:0,color:"#133758",fill:"transparent",align:"left",font:"Microsoft YaHei"};
  slide.order.push(k);slide.steps.push({target:k,trigger:"click",effect:"in-Fade",duration:.27,delay:0});
 }
 await api('/api/edit/'+id,{op:'edit',actor:'audit',request:crypto.randomUUID(),base:(await state()).revision,edits:[{path:['slides','p1'],value:slide},{path:['order'],value:['p1']}]});
 const start=await state(),browser=await chromium.launch({channel:'msedge',headless:true});
 const results=[];const errors=[];
 try{
  for(const [width,height]of [[926,623],[1366,768],[1090,590]]){
   const page=await browser.newPage({viewport:{width,height}});
   page.on('pageerror',e=>errors.push(String(e).slice(0,120)));page.setDefaultTimeout(6000);
   session.searchParams.set('deck',id);await page.goto(session.href);
   await page.waitForFunction(()=>typeof S!=='undefined'&&S&&SessionDock.ready);
   assert.doesNotMatch(await page.locator("#feedbackContext").textContent(),/步骤\s*0/);
   await page.locator('[data-inspector=time]:visible').first().click();
   const steps=page.locator('#panelbody .step-pick');await steps.first().waitFor();
   await steps.first().click();
   const points=[];
   const actual=await steps.nth(0).locator('strong').innerText();
   const duplicated=actual.split("实验 1").length>2;
   assert(!duplicated,"repeated object name");
   async function check(i){
    const a=await page.evaluate(()=>{
     const b=document.querySelector('#panelbody'),node=b.querySelector('.step.current'),cap=node.querySelector('strong'),button=node.querySelector('.step-pick');
     const box=b.getBoundingClientRect(),r=button.getBoundingClientRect();
     return {index:+node.dataset.index,visible:r.top>=box.top-1&&r.bottom<=box.bottom+1,clip:cap.scrollHeight-cap.clientHeight,focused:document.activeElement===button,delta:b.scrollWidth-b.clientWidth,outer:document.scrollingElement.scrollTop};
    });
    assert.equal(a.index,i);points.push(a);
   }
   await check(0);
   for(let i=1;i<16;i++){await page.keyboard.press('ArrowDown');await check(i)}
   await page.screenshot({path:path.join(out,'end-'+width+'.png')});
   for(let i=14;i>=0;i--){await page.keyboard.press('ArrowUp');await check(i)}
   const saved=await state();assert.deepEqual(saved.deck,start.deck);assert.equal(saved.revision,start.revision);
   results.push({width,height,duplicated,firstMissing:points.find(p=>!p.visible)?.index,missed:points.filter(p=>!p.visible).length,clipped:points.filter(p=>p.index!==12&&p.clip>1).length,focusLost:points.filter(p=>!p.focused).length,sideways:Math.max(...points.map(p=>p.delta)),outerScroll:Math.max(...points.map(p=>p.outer))});
   await page.close();
  }
  fs.writeFileSync(path.join(out,'trace.json'),JSON.stringify({results,errors},null,2));
  console.log(JSON.stringify(results));assert.deepEqual(errors,[]);
  for(const a of results){assert.equal(a.missed,0);assert.equal(a.clipped,0);assert.equal(a.focusLost,0);assert.equal(a.sideways,0);assert.equal(a.outerScroll,0)}
 }finally{await browser.close()}
})().catch(e=>{console.error(e.stack);process.exitCode=1});
