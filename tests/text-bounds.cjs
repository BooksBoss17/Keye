// Run against a disposable editor library with Playwright. Verify actual glyph scale as well as authored size.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{chromium}=require(process.env.STUDIO_PLAYWRIGHT);
const [home,out]=process.argv.slice(2),url=new URL(JSON.parse(fs.readFileSync(path.join(home,'session.json'))).url);
async function api(route,data){
 const r=await fetch(url.origin+route,{method:data?'POST':'GET',headers:{Authorization:'Bearer '+new URLSearchParams(url.hash.slice(1)).get('access'),'Content-Type':'application/json'},body:data?JSON.stringify(data):undefined});
 if(!r.ok)throw Error(r.status+' '+(await r.text()).slice(0,200));return r.json();
}
(async()=>{
 const {id}=await api('/api/create',{title:'文本框验证'}),state=()=>api('/api/state/'+id),start=await state();
 const box={type:'text',name:'文本框',text:'测量速度和时间，求出水平位移',x:55,y:85,w:650,h:52,rotation:0,bold:false,align:'left',size:32,font:'Microsoft YaHei',fill:'transparent',color:'#173256'};
 const mixed={version:1,insets:[8,5,8,5],paragraphs:[{id:'para',runs:[
   {id:'han',kind:'text',text:'速度和时间',size:36},{id:'latin',kind:'text',text:' v = ',size:20},
   {id:'eq',kind:'math',size:26,omml:'<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:f><m:num><m:r><m:t>s</m:t></m:r></m:num><m:den><m:r><m:t>t</m:t></m:r></m:den></m:f></m:oMath>'}
 ]}]};
 const elements={label:box,rich:{...box,y:205,w:548,h:122,richText:mixed},old:{...box,x:690,y:245,w:185,h:52},
   turn:{...box,x:138,y:402,rotation:18,w:307,h:95,text:'转动'},
   inkLabel:{...box,x:658,y:138,w:260,h:78,text:'文字',pptText:{
     width:260,height:78,lengths:[2],original:{...box},lines:[{paragraph:0,top:0,height:40,
       runs:[{start:0,end:2,x:0,width:64,size:32,shift:0,font:box.font,color:box.color}]}]}},
   oldRich:{...box,x:505,y:386,w:128,h:78,richText:mixed},
   shape:{...box,type:'rect',x:685,y:390,w:145,h:75,text:'',fill:'#173256'}};
 await api('/api/edit/'+id,{op:'edit',base:start.revision,actor:'test',request:crypto.randomUUID(),edits:[{path:['slides','p1'],value:{...start.deck.slides.p1,elements,order:Object.keys(elements),steps:[]}}]});
 const browser=await chromium.launch({channel:process.argv[4]||'msedge',headless:true}),checks=[],errors=[];
 try{
   const p=await browser.newPage({viewport:{width:1520,height:970},deviceScaleFactor:1.25});
   p.setDefaultTimeout(5000);p.on('pageerror',e=>errors.push(e.message));
   url.searchParams.set('deck',id);await p.goto(url.href);
   const layer=k=>p.locator('#canvas .layer[data-object='+k+']');
   const settle=async()=>{await p.evaluate(async()=>{await writes;await document.fonts.ready});await p.waitForTimeout(100)};
   const model=async k=>(await state()).deck.slides.p1.elements[k];
   const info=async k=>layer(k).evaluate(n=>{
     const f=n.querySelector('.visual'),body=f.querySelector('.rt-body');
     return {w:parseFloat(n.style.width),h:parseFloat(n.style.height),font:parseFloat(getComputedStyle(f).fontSize),
       scale:Number(body?.dataset.scale||1),overflow:body?0:Math.max(f.scrollHeight-f.clientHeight,f.scrollWidth-f.clientWidth)};
   });
   const drag=async(k,edge,dx,dy,shift=false)=>{
     if(!await layer(k).locator('.scale-dot').count())await layer(k).click();
     const pt=await layer(k).locator('[data-edge='+edge+']').boundingBox(),o=await model(k);
     const x=pt.x+pt.width/2,y=pt.y+pt.height/2,zoom=await p.evaluate(()=>scale);
     const angle=o.rotation*Math.PI/180,c=Math.cos(angle),s=Math.sin(angle);
     await p.mouse.move(x,y);if(shift)await p.keyboard.down('Shift');await p.mouse.down();
     await p.mouse.move(x+(dx*c-dy*s)*zoom,y+(dy*c+dx*s)*zoom,{steps:6});
     await p.waitForTimeout(50);const preview=await info(k);
     await p.mouse.up();if(shift)await p.keyboard.up('Shift');await settle();
     const v=await model(k),shown=await info(k);
     checks.push({k,edge,w:v.w,h:v.h,preview,shown});
     for(const a of ['w','h'])assert(Math.abs(preview[a]-v[a])<.02 && Math.abs(shown[a]-v[a])<.02);
     assert.equal(v.size,o.size);assert.deepEqual(o.richText,v.richText);
     if(!['old','oldRich','shape'].includes(k)){
       assert.equal(shown.font,v.size);assert.equal(preview.font,v.size);
       assert.equal(shown.scale,1);assert.equal(preview.scale,1);assert.equal(shown.overflow,0);
     }
     return v;
   };
   const history=async button=>{await p.locator('#'+button).click();await settle()};
   await layer('label').waitFor();await settle();
   const tight=await drag('label','e',-465,0);assert(tight.w>400 && tight.w<540 && tight.h===52);
   const rev=(await state()).revision;
   await drag('label','e',-80,0);assert.equal(rev,(await state()).revision);
   await history('undo');assert.equal((await model('label')).w,650);
   await history('redo');assert.deepEqual(await model('label'),tight);
   const expanded=await drag('label','s',0,51);
   const wrap=await drag('label','w',330,0);assert(wrap.w<tight.w*.7 && wrap.w>180);
   assert.equal(wrap.x+wrap.w,expanded.x+expanded.w);
   const up=await drag('label','n',0,89);assert(up.h>65 && up.h<expanded.h);
   assert.equal(up.y+up.h,wrap.y+wrap.h);
   const large=await drag('label','ne',295,-30);assert(large.w>wrap.w+290);
   const ratio=await drag('label','se',-420,-72,true);assert(Math.abs(large.w/large.h-ratio.w/ratio.h)<.002);
   const rich=await drag('rich','sw',495,-109);assert(rich.w>55 && rich.h>=45 && rich.w<548);
   await drag('rich','e',190,0);
   const anchor=o=>{const rad=o.rotation*Math.PI/180;return [o.x+(o.w*(1+Math.cos(rad))-o.h*Math.sin(rad))/2,o.y+(o.h*(1+Math.cos(rad))+o.w*Math.sin(rad))/2]};
   const before=anchor(await model('turn')),turn=await drag('turn','nw',270,85);
   assert(turn.w>=32 && turn.w<60 && turn.h>=68);assert(anchor(turn).every((x,i)=>Math.abs(x-before[i])<.001));
   const shape=await drag('shape','se',-123,-65);assert(shape.w<28 && shape.h<15);
   const svg=layer('inkLabel').locator('.ppt-text text'),ink=await svg.boundingBox();
   const trim=await drag('inkLabel','e',-230,0);assert(trim.w>=60 && trim.w<120);
   await drag('inkLabel','e',209,0);
   assert(Math.abs(ink.width-(await svg.boundingBox()).width)<.1);
   const tiny=await info('oldRich');assert(tiny.scale<1);
   await drag('oldRich','w',-95,0);
   assert.equal((await info('oldRich')).scale,tiny.scale);
   const initial=await info('old');assert(initial.font<32);
   const old=await drag('old','w',-180,0);assert(old.w>350 && Math.abs((await info('old')).font-initial.font)<.01);
   await p.reload();await layer('label').waitFor();await settle();
   assert(Math.abs(initial.font-(await info('old')).font)<.01);
   assert.equal((await info('oldRich')).scale,tiny.scale);
   assert(Math.abs(ink.width-(await svg.boundingBox()).width)<.1);
   assert.deepEqual(await model('label'),ratio);assert.equal((await info('rich')).scale,1);
   // The implicit bottom-right grip is also used for multiple objects.
   await p.evaluate(()=>choose(['old','shape']));
   const area=await layer('old').boundingBox(),x=area.x+area.width-4,y=area.y+area.height-4;
   await p.mouse.move(x,y);await p.mouse.down();await p.mouse.move(x-165,y-25,{steps:5});await p.mouse.up();await settle();
   assert.equal((await info('old')).font,initial.font);assert.equal((await info('old')).overflow,0);
   assert((await model('shape')).w<shape.w);
   await history('undo');assert.deepEqual(await model('old'),old);assert.deepEqual(await model('shape'),shape);
   await p.evaluate(()=>choose(['old']));
   const size=p.locator('#designBody input[aria-label="字号"]');
   await size.fill('18');await size.press('Enter');await settle();
   assert.equal((await model('old')).size,18);assert.equal((await info('old')).font,18);
   assert.deepEqual(errors,[]);console.log('passed',checks.length);
 }finally{
   fs.writeFileSync(path.join(out,'checks.json'),JSON.stringify({checks,errors}));await browser.close();
 }
})().catch(e=>{console.error(e.stack);process.exitCode=1});
