"use strict";
// Run only against an isolated, disposable local editor. No external service is used.
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const {chromium} = require(process.env.STUDIO_PLAYWRIGHT || "playwright-core");
const [home,out] = process.argv.slice(2);
const session = new URL(JSON.parse(fs.readFileSync(path.join(home,"session.json"))).url);
const headers = {Authorization:"Bearer "+new URLSearchParams(session.hash.slice(1)).get("access"),"Content-Type":"application/json"};
async function api(route,body) {
  const r = await fetch(session.origin+route,{method:body?"POST":"GET",headers,body:body && JSON.stringify(body)});
  assert.ok(r.ok,await r.clone().text());
  return r.json();
}
const crypto=require("node:crypto");
async function save(id,format){
 const s=await api("/api/state/"+id);
 const req={id,revision:s.revision,working:true,format};
 const response=await fetch(session.origin+"/api/browser-copy",{method:"POST",headers,body:JSON.stringify(req)});
 assert.ok(response.ok, "browser-copy "+format);
 const file=format==="htmlppt"?Buffer.from(await response.arrayBuffer()):(await response.json()).html;
 if(format==="htmlppt") assert.deepEqual([...file.subarray(0,4)],[80,75,3,4]);
 else assert.match(file,/^<!doctype html>/i);
 const digest=crypto.createHash("sha256").update(file).digest("hex");
 await api("/api/browser-saved",{...req,digest,name:s.deck.title+"."+format});
 return file;
}
const report={errors:[],layouts:[],checks:[]};
(async()=>{
 const {id}=await api('/api/create',{title:'课堂复用'});
 const {id:src}=await api('/api/create',{title:'力学实验'});
 const source=()=>api('/api/state/'+src), state=()=>api('/api/state/'+id);
 const base=await source(),pid=base.deck.order[0],path0=['slides',pid];
 const demo={type:'component',name:'速度与时间',text:'',x:55,y:30,w:600,h:340,rotation:0,size:24,color:'#133758',fill:'transparent',align:'left',font:'Microsoft YaHei',bold:false,group:'sourceGroup',html:'<button onclick="this.textContent=42">单击</button><output></output><script>addEventListener("message",e=>{if(e.data.action==="advance")document.querySelector("output").textContent="step"})</script>',parameters:{speed:4},actions:['advance'],playbackMode:'hybrid'};
 const three={...demo,w:1480,h:830,rotation:14,html:'<p id="v">3D</p><script>document.querySelector("p").textContent=THREE.REVISION<\/script>',dependencies:['three'],name:'轨道模型',actions:[],playbackMode:'interactive'};
 const elements={demo,three,again:{...demo,name:'同一个演示',x:105}};
 const steps=['demo','again'].map(target=>({target,effect:'component',action:'advance',trigger:'click',duration:0,delay:0}));
 const change=async items=>api('/api/edit/'+src,{op:'edit',actor:'agent',request:crypto.randomUUID(),base:(await source()).revision,edits:items.map(([key,value])=>({path:[...path0,...key],value}))});
 await change([[['elements'],elements],[['order'],Object.keys(elements)],[['steps'],steps]]);
 const browser=await chromium.launch({channel:'msedge'});
 const page=await browser.newPage({hasTouch:true,viewport:{width:1315,height:828},deviceScaleFactor:1.25});
 const q=s=>page.locator(s),click=s=>q(s).click(),wait=ms=>page.waitForTimeout(ms);
 const shot=async n=>{await wait(160);await page.screenshot({path:path.join(out,n+'.png')})};
 const quiet=async()=>{await page.evaluate(()=>writes);await page.waitForFunction(()=>!sending)};
 const pop=async()=>{await click('#mediaTool');await q('#mediaMenu').waitFor();await page.waitForFunction(()=>!document.querySelector('#worksSearch').disabled)};
 const close=async()=>{
   await Promise.race([page.keyboard.press("Escape"),new Promise((_,reject)=>setTimeout(()=>reject(Error("Escape 未完成")),3500))]);
   await q("#mediaMenu").waitFor({state:"hidden"});
 };
 page.on('pageerror',e=>report.errors.push(e.message.slice(0,200)));
 page.setDefaultTimeout(6500);
 try{
   session.searchParams.set('deck',id);await page.goto(session.href);
   await page.waitForFunction(()=>typeof S!=='undefined'&&S&&SessionDock.ready);
   assert.equal(await q('[data-page="resources"]').count(),0);
   const original=await state();
   const checkDock=async()=>{
     const gap=await page.evaluate(()=>{
       const dock=document.querySelector("#inspector").getBoundingClientRect();
       const menu=document.querySelector("#mediaMenu").getBoundingClientRect();
       return (innerWidth>820 && dock.width ? dock.left : innerWidth)-menu.right;
     });
     assert(gap>=7.5, "素材面板超出可用区域，右侧间距 "+gap);
   };
   await page.setViewportSize({width:926,height:624});await wait(140);
   await pop();assert.equal(await q('.works-item').count(),0);await shot('empty');await checkDock();
   const chooser=page.waitForEvent('filechooser');await click('#worksUpload');assert.equal(await (await chooser).element().getAttribute("id"),"asset");await (await chooser).setFiles([]);
   await page.setViewportSize({width:1315,height:828});await wait(140);
   await save(src,'htmlppt');
   await change([[['elements','demo','name'],'未保存的修改']]);
   const only=await api('/api/saved-works');
   assert.equal(only.length,2);assert(!JSON.stringify(only).includes("html"));assert(!JSON.stringify(only).includes("未保存"));
   report.checks.push("未保存、去重、名称、媒体选择");
   await pop();
   assert.equal(await q('#worksStage iframe').count(),0);
   await q('.works-item').first().click();
   const frame=page.frameLocator('#worksStage iframe');
   const clickDemo=async()=>{
     const el=frame.locator('button');
     await el.waitFor();await wait(80);
     // Click the center in viewport coordinates, accounting for the preview's scale.
     const box=await q('#worksStage iframe').boundingBox();
     const [x,y]=await el.evaluate(btn=>{
       const r=btn.getBoundingClientRect();
       return [(r.left+r.width/2)/innerWidth,(r.top+r.height/2)/innerHeight];
     });
     await page.mouse.click(box.x+box.width*x,box.y+box.height*y);
     await frame.getByText('42').waitFor();
   };
   await clickDemo();
   await click('#worksStep');await frame.getByText('step').waitFor();
   await click('#worksReplay');await frame.getByText('单击').waitFor();
   await q('#worksSearch').fill('轨道');assert.equal(await q('.works-item').count(),1);
   assert.equal(await q('#worksStage iframe').count(),0);
   await q('.works-item').first().click();await frame.getByText('160').waitFor();
   assert.equal(await q('#worksStage iframe').getAttribute('sandbox'),'allow-scripts');
   assert.equal(await page.evaluate(()=>typeof window.THREE),'undefined');
   await shot('three');await close();
   await q('#mediaMenu').waitFor({state:'hidden'});assert.equal(await q('#worksStage iframe').count(),0);
   assert.equal((await state()).revision,original.revision);
   report.checks.push("交互、分步、重播、搜索、THREE 沙箱、关闭释放");
   for(const [width,height]of [[1600,960],[1280,720],[1024,768],[926,624],[900,540],[840,624],[720,480],[540,420],[410,615],[360,270]]){
    await page.setViewportSize({width,height});await wait(140);await pop();
    const layout=await q('#mediaMenu').evaluate(e=>{const r=e.getBoundingClientRect();return [r.x,r.y,r.right,r.bottom,e.scrollWidth-e.clientWidth]});
    await checkDock();
    report.layouts.push({width,height,layout});
    assert(layout[0]>=0&&layout[1]>=0&&layout[2]<=width+1&&layout[3]<=height+1&&layout[4]<=1,JSON.stringify(layout));
    await q('.works-item').first().click();await frame.getByText('单击').waitFor();
    const action=await q('#worksInsert').boundingBox();
    assert(action && action.y+action.height<=height && action.x+action.width<=width,JSON.stringify(action));
    await clickDemo();
    if(width===360) {await click('#worksBack');await q('.works-item').first().waitFor();}
    if(width===1280||width===410)await shot('menu-'+width);
    await close();
   }
   await page.setViewportSize({width:1350,height:800});await wait(200);
   await pop();await q('.works-filters button').last().click();assert.equal(await q('.works-item').count(),1);
   await q('.works-item').first().click();await frame.getByText('单击').waitFor();await click('#worksInsert');await q('#mediaMenu').waitFor({state:'hidden'});await quiet();
   let doc=await state(),s=doc.deck.slides[doc.deck.order[0]],node=s.elements[s.order.at(-1)];
   assert.equal(node.html,demo.html);assert(!node.group);
   assert.equal(s.steps.at(-1).target,s.order.at(-1));assert.equal(s.steps.at(-1).action,'advance');
   assert.equal(node.x,(doc.deck.width-node.w)/2);assert.equal(node.y,(doc.deck.height-node.h)/2);
   await click('#undo');await quiet();assert.deepEqual((await state()).deck,original.deck);
   await click('#redo');await quiet();assert.deepEqual((await state()).deck,doc.deck);
   report.checks.push("插入、居中、动作重映射、独立撤销与重做");
   await pop();await q('.works-filters button').nth(1).click();
   await q('.works-item').first().click();await frame.getByText('160').waitFor();await click('#worksInsert');await q('#mediaMenu').waitFor({state:'hidden'});await quiet();
   doc=await state();s=doc.deck.slides[doc.deck.order[0]];node=s.elements[s.order.at(-1)];
   assert.equal(node.name,three.name);assert(node.w<doc.deck.width);assert.equal(node.dependencies.length,1);
   await pop();await q('.works-item').first().click();await frame.getByText('单击').waitFor();
   await api('/api/home/delete',{id:src,base:(await source()).revision});
   await click('#worksInsert');await q('#worksStage').getByText('未插入作品').waitFor();
   assert.equal((await state()).revision,doc.revision);
   await click('#worksRefresh');await q('#worksStage').getByText('还没有保存的作品').waitFor();await close();
   const file=await save(id,'html');const target=path.join(out,'standalone.html');fs.writeFileSync(target,file);
   assert.equal((await api('/api/saved-works')).length,2);
   const offline=await browser.newContext({offline:true}),player=await offline.newPage();player.setDefaultTimeout(8000);
   await player.goto(require('node:url').pathToFileURL(target).href);
   await player.frameLocator('#stage iframe').last().getByText('160').waitFor();
   await offline.close();
   report.checks.push("删除源文件保护、刷新、跨文稿保存、离线重开放映");
   assert.deepEqual(report.errors,[]);report.pass=true;
   console.log('PASS',report.layouts.length,report.checks);
 }catch(e){report.failure=e.stack;console.error(e);process.exitCode=1;await shot('failure').catch(()=>{});}
 finally{fs.writeFileSync(path.join(out,"report.json"),JSON.stringify(report));await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
