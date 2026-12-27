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
const report = {errors:[],layouts:[],checks:[]};
(async()=>{

 const {id}=await api('/api/create',{title:'匀变速直线运动'});
 const state=()=>api('/api/state/'+id);
 const item={type:'text',name:'标题',text:'速度与时间的关系',x:60,y:56,w:720,h:88,rotation:0,size:43,color:'#133758',fill:'transparent',align:'left',font:'Microsoft YaHei',bold:true};
 const elements={title:item,lead:{...item,text:"观察小车的速度变化，描述图线的斜率。",name:"问题",y:167,size:29,bold:false},a:{...item,type:'rect',name:'滑块',text:'',x:81,y:320,w:168,h:86,fill:'#2767c6'},b:{...item,type:'arrow',text:'',x:255,y:335,w:430,h:56,fill:'#328b84'},c:{...item,type:'ellipse',text:'',x:720,y:307,w:110,h:110,fill:'#e99b4c'}};
 const deck={order:['p1','p2','p3'],slides:{}};
 for (let i=0;i<3;i++)deck.slides[deck.order[i]]={title:['运动的描述','速度随时间变化','课堂练习'][i],notes:'旧的备注',background:'#FFFFFF',transition:'fade',reference:'',backdrop:'',elements,order:Object.keys(elements),steps:[]};
 await api('/api/edit/'+id,{op:'edit',actor:'audit',request:crypto.randomUUID(),base:(await state()).revision,edits:[...deck.order.map(k=>({path:['slides',k],value:deck.slides[k]})),{path:['order'],value:deck.order}]});
 const browser=await chromium.launch({channel:'msedge'});
 const page=await browser.newPage({viewport:{width:1366,height:768}});
 page.setDefaultTimeout(4500);
 page.on('pageerror',e=>report.errors.push(String(e.stack||e).slice(0,650)));

  const check=name=>{report.checks.push(name); console.log('OK',name)};
  const loc=sel=>page.locator(sel);
  const obj=k=>loc('#canvas [data-object="'+k+'"]');
  const wait=fn=>page.waitForFunction(fn);
  const key=k=>page.keyboard.press(k);
  const blank=()=>loc('#canvas').click({position:{x:8,y:20}});
  const ready=async()=>{await page.evaluate(()=>writes);await wait(()=>!sending && !drag);};
  const act=async selector=>{await page.click(selector);await ready()};
  const shot=async name=>{await page.waitForTimeout(120);await page.screenshot({path:path.join(out,name+'.png')})};
  const model=()=>page.evaluate(()=>structuredClone(slide()));
  const stable=()=>page.evaluate(()=>['textTool','shapeTool','mediaTool','paintFormat','openReplace','focusEdit'].map(id=>{
    const r=document.getElementById(id).getBoundingClientRect();
    return [id,r.x,r.y,r.width,r.height];
  }));
  const lamp=async saved=>{
    await page.waitForFunction(expect=>document.querySelector('#save').dataset.state===expect,saved?'saved':'dirty');
    const details=await loc('#save').evaluate(b=>{
      const status=document.getElementById('saved');
      const s=getComputedStyle(b,'::after');
      return {title:b.title,label:status.textContent,aria:b.getAttribute('aria-describedby'),bg:s.backgroundColor,
        w:parseFloat(s.width),h:parseFloat(s.height),right:parseFloat(s.right),bottom:parseFloat(s.bottom)};
    });
    assert(details.title.startsWith((saved?'已保存':'有修改未保存')+' · '),JSON.stringify(details));
    assert(details.title.endsWith('保存到幻灯片库（Ctrl+S）'));
    assert(details.title.startsWith(details.label));assert.equal(details.aria,'saved');
    assert(details.w===details.h&&details.w>=7&&details.w<=12&&details.bottom>=0&&details.right>=0);
    assert.equal(details.bg,saved?'rgb(19, 162, 101)':'rgb(255, 205, 36)');
  };
  const save=async()=>{await page.click('#save');await wait(()=>!S.unsaved&&!sending);await lamp(true)};
  async function rotate(degrees,{snap=false,cancel=false,touch=false}={}) {
    const before=await page.evaluate(()=>S.revision);
    await loc('#rotateHandle').waitFor();
    const g=await page.evaluate(()=>{
      const rect=document.getElementById('rotateHandle').getBoundingClientRect();
      const objects=Array.from(document.querySelectorAll('#canvas > .layer.selected'),e=>e.getBoundingClientRect());
      const mid=(a,b)=>(Math.min(...objects.map(r=>r[a]))+Math.max(...objects.map(r=>r[b])))/2;
      return {x:rect.x+rect.width/2,y:rect.y+rect.height/2,cx:mid('left','right'),cy:mid('top','bottom'),w:rect.width,h:rect.height};
    });
    assert(g.w>=22&&g.w===g.h);assert.equal(g.x>0&&g.y>0,true);
    const dx=g.x-g.cx,dy=g.y-g.cy,theta=degrees*Math.PI/180;
    const end={x:g.cx+dx*Math.cos(theta)-dy*Math.sin(theta),y:g.cy+dx*Math.sin(theta)+dy*Math.cos(theta)};
    assert(Math.hypot(dx,dy)>18);
    if(touch){
      const cdp=await page.context().newCDPSession(page);
      const send=(type,pt)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:pt?[{x:pt.x,y:pt.y}]:[]});
      await send('touchStart',g);await send('touchMove',end);
      await wait(()=>drag?.kind==='rotate'&& !document.querySelector('#rotateAngle').hidden);
      await send(cancel?'touchCancel':'touchEnd');await cdp.detach();
    }else{
      await page.mouse.move(g.x,g.y);await page.mouse.down();
      if(snap)await page.keyboard.down('Shift');
      await page.mouse.move(end.x,end.y,{steps:7});
      await wait(()=>drag?.kind==='rotate'&&!document.querySelector('#rotateAngle').hidden);
      if(!report.preview){report.preview=true;await shot('03-angle');}
      assert.equal(await page.evaluate(()=>S.revision),before);
      if(cancel)await key('Escape');
      await page.mouse.up();
      if(snap)await page.keyboard.up('Shift');
    }
    await ready();assert.equal(await loc('#rotateAngle').isVisible(),false);
    assert.equal(await page.evaluate(()=>S.revision),before+(cancel?0:1));
  }
  const newMenu=async name=>{
    await page.click('#textTool');
    assert.deepEqual(await loc('#textMenu:popover-open .insert-choice').allTextContents(),['文本框','表格','公式']);
    await loc('#textMenu').getByRole('menuitem',{name,exact:true}).click();await ready();
  };
  const fonts=async selector=>{
    const dev=await page.context().newCDPSession(page);
    try {
      await dev.send('DOM.enable');await dev.send('CSS.enable');
      const {root}=await dev.send('DOM.getDocument');
      const {nodeId}=await dev.send('DOM.querySelector',{nodeId:root.nodeId,selector});assert(nodeId);
      const data=await dev.send('CSS.getPlatformFontsForNode',{nodeId});
      return data.fonts.filter(f=>f.glyphCount).map(f=>f.familyName);
    } finally {await dev.detach()}
  };
  const confirmFonts=names=>{
    assert(names.some(n=>/Times New Roman/i.test(n)),JSON.stringify(names));
    assert(names.some(n=>/YaHei|微软雅黑/i.test(n)),JSON.stringify(names));
  };
  try{
    session.searchParams.set('deck',id);
    await page.goto(session.href);
    await wait(()=>typeof S!=='undefined'&&S&&SessionDock.ready);
    assert.equal(await loc('#docname,#library,.appbar .brand,.cmd-tabs,#commandTray,#notesTab,#notesPane,#importDetails,.theme-actions').count(),0);
    assert.equal(await loc('.appbar button').first().getAttribute('id'),'returnHome');
    assert.equal(await loc('#designRibbon .ribbon-strip button').last().getAttribute('id'),'focusEdit');
    assert.equal(await loc('#chatPane #connectAgent').count(),1);
    const collapse=page.getByRole('button',{name:'收起右侧工具栏',exact:true});
    assert.equal(await collapse.getAttribute('title'),'收起右侧工具栏');
    assert.equal(await collapse.locator('use').getAttribute('href'),'#i-collapse-right');
    assert.equal(await loc('#i-collapse-right path').getAttribute('d'),'M9 6l6 6-6 6');
    assert.equal((await collapse.textContent()).trim(),'');
    const connect=loc('#chatPane #connectAgent');
    assert(await connect.isVisible());
    const palette=()=>connect.evaluate(button=>{
      const s=getComputedStyle(button),outer=getComputedStyle(button.parentElement);
      return [s.borderTopStyle,s.borderTopColor,s.backgroundColor,s.color,s.placeItems,outer.borderTopWidth];
    });
    await page.mouse.move(5,5);
    await wait(()=>getComputedStyle(document.getElementById('connectAgent')).backgroundColor==='rgb(246, 249, 253)');
    assert.deepEqual(await palette(),['dashed','rgb(170, 191, 220)','rgb(246, 249, 253)','rgb(52, 87, 130)','center','0px']);
    await connect.hover();
    await wait(()=>getComputedStyle(document.getElementById('connectAgent')).backgroundColor==='rgb(234, 243, 255)');
    assert.notEqual((await palette())[1],'rgb(170, 191, 220)');
    await page.mouse.move(5,5);
    await wait(()=>getComputedStyle(document.getElementById('connectAgent')).backgroundColor==='rgb(246, 249, 253)');
    check('未连接入口为单层居中虚线，悬停加深，移出恢复浅蓝底');
    assert.equal(await loc('.desk #dock,#dockGrip,#dockToggle').count(),0);
    assert.equal(await loc('#chatPane #dock').count(),1);
    const left=await stable();const base=(await model());
    assert.equal(base.elements.title.font,'Microsoft YaHei');
    await save();await shot('01-ready');
    check('首页入口、右侧模型连接、绿色保存灯和原字体');
    const cover = async (from,to,expect,options={})=>{
      const r=await loc('#canvas').boundingBox();
      const factor=await page.evaluate(()=>scale);
      const pt=([x,y])=>[r.x+x*factor,r.y+y*factor];
      const rev=await page.evaluate(()=>S.revision);
      await page.mouse.move(...pt(from));
      if(options.extend)await page.keyboard.down('Shift');
      await page.mouse.down();await page.mouse.move(...pt(to),{steps:9});
      await loc('#canvas .object-box').waitFor();
      if(options.snap)await shot(options.snap);
      if(options.cancel)await key('Escape');
      await page.mouse.up();if(options.extend)await page.keyboard.up('Shift');
      await ready();
      assert.deepEqual(await page.evaluate(()=>[selected,region,S.revision]),[expect,null,rev]);
      assert.equal(await loc('#canvas .marquee').count(),0);
    };
    await cover([50,290],[80,450],[]);
    await cover([50,290],[245,450],[]);
    await cover([50,290],[254,450],['a']);
    await cover([50,290],[560,450],['a'],{snap:'01-containment'});
    await cover([700,420],[44,285],['a','b']);
    await cover([690,286],[850,450],['a','b','c'],{extend:true});
    await cover([40,280],[200,450],['a','b','c'],{cancel:true});
    await blank();
    check('左键完整覆盖、部分排除、反向框选、加选和 Esc，不产生标记或改稿');
    const thumb=loc('#thumbs .thumb[data-slide=p2]');
    await thumb.click({button:'right'});
    await page.click('[data-page-action=rename]');
    const rename=loc('#renameSlide');
    assert.equal(await rename.inputValue(),'速度随时间变化');
    await rename.fill(' ');assert(await loc('#dialogActions .primary').isDisabled());
    await key('Escape');assert.equal((await model()).title,'速度随时间变化');
    await thumb.focus();await key('Shift+F10');await page.click('[data-page-action=rename]');
    await rename.fill('探究速度的变化');await key('Enter');await ready();
    assert.equal((await model()).title,'探究速度的变化');
    assert.equal((await state()).deck.slides.p1.title,base.title);
    assert((await thumb.innerText()).includes('探究速度的变化'));
    await lamp(false);await act('#undo');assert.equal((await model()).title,'速度随时间变化');
    await act('#redo');assert.equal((await model()).title,'探究速度的变化');
    const activeId=()=>page.evaluate(()=>pageId);
    const assertCurrent=async expected=>{
      assert.equal(await activeId(),expected);
      assert.equal(await loc('#thumbs .thumb[aria-current=page]').getAttribute('data-slide'),expected);
    };
    await act('#duppage');
    const copyId=await activeId();
    assert.notEqual(copyId,'p2');
    await act('#undo');await assertCurrent('p2');
    await act('#redo');await assertCurrent(copyId);
    await act('#delpage');await assertCurrent('p3');
    await act('#undo');await assertCurrent(copyId);
    await act('#undo');await assertCurrent('p2');
    await act('#thumbs .thumb[data-slide=p3]');
    await act('#addpage');const lastId=await activeId();
    await act('#delpage');await assertCurrent('p3');
    await act('#undo');await assertCurrent(lastId);
    await act('#redo');await assertCurrent('p3');
    await act('#thumbs .thumb[data-slide=p2]');
    check('复制页撤销回到源页、恢复副本、删除选邻页和末页回退');
    await lamp(false);
    await page.route('**/api/save-working',route=>route.fulfill({status:409,contentType:'application/json',body:'{"error":"模拟保存失败"}'}),{times:1});
    await page.click('#save');await wait(()=>document.getElementById('save').title.includes('保存失败'));await lamp(false);
    await save();await page.reload();await wait(()=>typeof S!=='undefined'&&S&&SessionDock.ready);
    assert.equal((await state()).deck.slides.p2.title,'探究速度的变化');
    await page.click('#thumbs .thumb[data-slide=p1]');await lamp(true);
    check('重命名的菜单、取消、空值、撤销、重做、模拟保存失败与重开');

    await obj('a').click();assert.deepEqual(await stable(),left);
    await shot('02-selected');
    await rotate(63,{snap:true});
    assert.equal((await model()).elements.a.rotation,60);
    assert.equal((await model()).elements.a.x,81);
    await lamp(false);await act('#undo');assert.deepEqual(await model(),base);
    await act('#redo');assert.equal((await model()).elements.a.rotation,60);
    await cover([44,302],[255,420],[]);
    await cover([45,260],[255,469],['a']);
    check('旋转对象需包住旋转后的上下边界');
    await rotate(37,{cancel:true});assert.equal((await model()).elements.a.rotation,60);
    await act('#undo');assert.deepEqual(await model(),base);
    await rotate(-44,{snap:true});assert.equal((await model()).elements.a.rotation,315);
    await act('#undo');
    await loc('#zoom').selectOption('75');
    await rotate(27.2);
    assert(Math.abs((await model()).elements.a.rotation-27.2)<1.5);
    await act('#undo');await loc('#zoom').selectOption('fit');
    await loc('#rotateHandle').focus();await key('ArrowRight');await ready();
    assert.equal((await model()).elements.a.rotation,1);
    await key('ArrowRight');await ready();
    assert.equal((await model()).elements.a.rotation,2);
    await act('#undo');await act('#undo');await rotate(50,{touch:true});
    assert(Math.abs((await model()).elements.a.rotation-50)<2);
    await act('#undo');await rotate(-48,{touch:true,cancel:true});
    assert.deepEqual(await model(),base);
    check('形状正反旋转、Shift 对齐、缩放、触控、键盘、取消及单次撤销');
    await obj('title').click();
    assert.deepEqual(await stable(),left);
    await rotate(17,{snap:true});assert.equal((await model()).elements.title.rotation,15);
    await act('#undo');
    assert.equal(await loc('#designBody [aria-label=Y]').count(),0);
    const titleBox=await obj('title').boundingBox(),board=await loc('#canvas').boundingBox();
    const cx=titleBox.x+titleBox.width/2;
    await page.mouse.move(cx,titleBox.y+titleBox.height/2);await page.mouse.down();
    await page.mouse.move(cx,board.y+titleBox.height/2,{steps:8});
    await page.mouse.up();await ready();
    assert.equal((await model()).elements.title.y,0);
    await rotate(-30,{snap:true});assert.equal((await model()).elements.title.rotation,330);
    await act('#undo');await act('#undo');assert.deepEqual(await model(),base);
    await obj('a').click();await obj('c').click({modifiers:['Shift']});await key('Control+g');await ready();
    const group=await model();
    assert(group.elements.a.group && group.elements.a.group===group.elements.c.group);
    await cover([40,280],[253,451],[]);
    await cover([40,280],[847,450],['a','b','c']);
    await obj('a').click({modifiers:['Shift']});await ready();
    await blank();await obj('a').click();await ready();
    assert.deepEqual(await page.evaluate(()=>[...selected].sort()),['a','c']);
    check('组合按整体判断，不能只框住一个成员');
    await rotate(30,{snap:true});
    const pair=(await model()).elements;
    assert.equal(pair.a.rotation,30);assert.equal(pair.c.rotation,30);
    const centres=(e)=>Math.hypot(e.a.x+e.a.w/2-e.c.x-e.c.w/2,e.a.y+e.a.h/2-e.c.y-e.c.h/2);
    assert(Math.abs(centres(pair)-centres(group.elements))<.001);
    await act('#undo');assert.deepEqual(await model(),group);await act('#undo');
    check('文本框、贴边与组合旋转，共同中心和对象间距不变');
    await blank();
    const pixel=await page.evaluate(()=>{
      const c=document.createElement('canvas');c.width=120;c.height=80;
      const g=c.getContext('2d');g.fillStyle='#3569b3';g.fillRect(0,0,120,80);g.fillStyle='white';g.fillRect(16,12,44,31);
      return c.toDataURL().split(',')[1];
    });
    await loc('#asset').setInputFiles({name:'图例.png',mimeType:'image/png',buffer:Buffer.from(pixel,'base64')});
    await wait(()=>selected.length===1&&obj(selected[0]).type==='image');await ready();
    const imageKey=(await model()).order.at(-1);
    assert.deepEqual(await stable(),left);
    assert.equal(await loc('#designBody [aria-label=字号],#designBody [aria-label=字体],#fontShortcuts').count(),0);
    await page.getByRole('button',{name:'左转 90°'}).click();await ready();
    assert.equal((await model()).elements[imageKey].rotation,270);
    await page.getByRole('button',{name:'右转 90°'}).click();await ready();
    assert.equal((await model()).elements[imageKey].rotation,0);
    await rotate(93,{snap:true});
    assert.equal((await model()).elements[imageKey].rotation,90);
    await shot('04-image');await act('#focusEdit');
    assert.equal(await loc('#designRibbon').isVisible(),false);assert(await loc('#connectAgent').isVisible());
    await rotate(-40,{snap:true});assert.equal((await model()).elements[imageKey].rotation,45);
    await key('Control+F1');await wait(()=>!document.getElementById('designRibbon').hidden);
    await save();await page.reload();await wait(()=>typeof S!=='undefined'&&S);
    assert.equal((await model()).elements[imageKey].rotation,45);
    await page.click('#present');await wait(()=>!!stopPlay);
    assert((await loc('#stage [data-object="'+imageKey+'"]').evaluate(n=>n.style.transform)).includes('45deg'));
    assert.equal(await loc('#stage #rotateHandle').count(),0);
    await key('Escape');await wait(()=>!stopPlay);
    check('图片、专注模式旋转，实际保存重开与放映');
    await newMenu('文本框');
    const label=(await model()).order.at(-1);
    assert.equal((await model()).elements[label].type,'text');
    await key('F2');await wait(()=>StudioTextEditor.active);await key('Control+a');
    await page.keyboard.insertText('初速度 v0 = 20 m/s');await lamp(false);await key('Control+Enter');await ready();
    await save();
    await obj(label).dblclick();await wait(()=>StudioTextEditor.active);
    await page.keyboard.insertText('新');await lamp(false);await key('Escape');await wait(()=>!StudioTextEditor.active);
    await lamp(true);
    report.textFonts=await fonts('#canvas [data-object="'+label+'"] .rt-text');confirmFonts(report.textFonts);
    await obj(label).dblclick();await wait(()=>StudioTextEditor.active);
    await key('End');await page.click('#textTool');
    await loc('.insert-choice').filter({hasText:'公式'}).click();
    await loc('.eq-form input').fill('(速度v+1)/t');await page.click('.eq-footer .primary');
    await loc('.rt-editing mfrac').waitFor();await key('Control+Enter');await ready();
    await wait(()=>!StudioTextEditor.active);
    await newMenu('表格');assert.equal((await model()).elements[(await model()).order.at(-1)].type,'table');
    await newMenu('公式');
    await loc('.eq-form input').fill('(速度v+1)/t');await page.click('.eq-footer .primary');
    await wait(()=>selected.length===1 && obj(selected[0]).type==='formula');await ready();
    const formula=(await model()).order.at(-1);
    const formulaEl='#canvas [data-object="'+formula+'"] mfrac';
    await loc(formulaEl).waitFor();
    const mathFonts=await loc(formulaEl+' mtext').evaluateAll(ns=>ns.map(n=>getComputedStyle(n).fontFamily));
    assert(mathFonts.length>1 && mathFonts.every(f=>f.includes('Times New Roman')&&f.includes('Microsoft YaHei')));
    report.mathFonts=await fonts(formulaEl+' mtext');confirmFonts(report.mathFonts);
    await save();await page.reload();await wait(()=>typeof S!=='undefined'&&S);await loc(formulaEl).waitFor();
    assert.equal((await model()).notes,'旧的备注');
    assert.equal((await model()).elements.title.font,'Microsoft YaHei');
    check('文本、表格、行内公式和独立公式，混合字体、手动取消和重开，保留旧备注');

    // The model label, effort and token usage below are a synthetic response.
    // Keep the editor on its own HTTP origin and don't configure a provider.
    const effort={levels:['low','medium','high','max'],labels:{low:'低',medium:'中',high:'高',max:'最高'},value:'max',
      revision:'layout-test',engine:'native',contextUsage:{used:6750,window:8192}};
    const modelName='DeepSeek · 编辑测试模型（带有较长的模型名称和思考强度）';
    await page.click('#thumbs .thumb[data-slide=p3]');
    await page.route('**/api/revision/**',async route=>{
      const response=await route.fetch(),data=await response.json();
      await route.fulfill({response,json:{...data,effort,apiModel:modelName}});
    });
    await wait(()=>!document.querySelector('#message').disabled&&!document.querySelector('#effortPicker').hidden);
    const draft='只检查输入和附件，不发给模型。';
    const msg=loc('#message');
    await msg.fill(draft);
    const sizes=()=>page.evaluate(()=>{
      const box=id=>document.getElementById(id).getBoundingClientRect();
      const t=document.getElementById('message'),s=getComputedStyle(document.getElementById('conversation'));
      return {top:box('conversation').top,bottom:box('conversation').bottom,last:box('feedbackLog').bottom,
        input:box('message').height,range:t.scrollHeight-t.clientHeight,round:parseInt(s.borderRadius),shadow:s.boxShadow,
        left:box('conversation').left-box('chatPane').left,right:box('chatPane').right-box('conversation').right,
        plus:box('addFeedbackFiles').left,send:box('sendFeedback').right,rail:box('sendFeedback').bottom};
    });
    assert.equal(await loc('#conversation > #connectAgent').count(),0);
    assert(await loc('.composer-model > #connectAgent').isVisible());
    assert.equal(await connect.textContent(),'API · '+modelName);
    assert.deepEqual(await loc('#conversation').evaluate(el=>{
      const s=getComputedStyle(el);return [s.backgroundColor,s.borderTopStyle];
    }),['rgb(255, 255, 255)','solid']);
    const small=await sizes();
    assert(small.round>=16 && small.shadow!=='none' && small.left>=6 && small.right>=6);
    assert(small.send>small.plus && small.rail<small.bottom && small.last<=small.top);
    const multiline=Array.from({length:9},(_,i)=>'第 '+(i+1)+' 行要求').join('\n');
    await msg.fill(multiline);
    await wait(()=>document.getElementById('message').clientHeight>90);
    const tall=await sizes();
    assert(tall.input>small.input+42 && tall.top<small.top && Math.abs(tall.bottom-small.bottom)<1);
    assert(tall.last<=tall.top);
    await msg.fill(multiline.repeat(30));
    const long=await sizes();
    assert(long.range>0 && long.input<=230 && long.last<=long.top && Math.abs(long.bottom-small.bottom)<1);
    await msg.fill(draft);
    const back=await sizes();
    assert(Math.abs(back.input-small.input)<1 && Math.abs(back.top-small.top)<1);
    report.growth={small,tall,long,back};
    check('输入区常驻、向上自适应增高、长文框内滚动，清空收回多余高度');
    page.once('dialog',d=>{assert.equal(d.type(),'confirm');assert.match(d.message(),/附件/);return d.accept()});
    await loc('#feedbackFiles').setInputFiles({name:'长文件名示例-运动的合成与分解-课堂任务.txt',mimeType:'text/plain',buffer:Buffer.from('test')});
    await wait(()=>document.querySelector('#apiFiles').childElementCount>0&&!attachingFiles.size);
    await page.getByRole('radio',{name:'全部幻灯片'}).click();
    await page.waitForTimeout(210);
    await shot('05-api');
    report.api=[];
    for (const [width,height,panel] of [[1440,900,460],[1366,768,300],[1290,845,275],[1024,680,252],[900,600,218],[821,493,200],[800,510,284],[390,675,280],[360,270,275]]){
      await page.setViewportSize({width,height});
      if(!await loc('#chatTab').isVisible())await page.click('#inspectorToggle');
      await page.evaluate(w=>document.querySelector('#workspace').style.setProperty('--panel-width',w+'px'),panel);
      await page.waitForTimeout(190);
      const row=await page.evaluate(()=>{
        const issues=[],el=id=>document.getElementById(id);
        const icon=el('inspectorClose').querySelector('svg');
        const glyph=icon.getBBox(),target=el('inspectorClose').getBoundingClientRect();
        if(icon.clientWidth!==16||icon.clientHeight!==16||glyph.width!==4||glyph.height!==8||target.width<24||target.height<24)
          issues.push(['收起图标','size',glyph.width,glyph.height,target.width,target.height]);
        for (const id of ['inspectorClose','connectAgent','contextMeter','authoringScope','feedbackContext','effortPicker','message','apiFiles','addFeedbackFiles','sendFeedback']){
          const n=el(id),b=n.getBoundingClientRect();
          if(!b.width||!b.height||b.x<0||b.right>innerWidth+1||b.top<0||b.bottom>innerHeight+1)issues.push([id,'bounds',b.x,b.y,b.width,b.height]);
          if(!n.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)))issues.push([id,'blocked']);
        }
        for(const sel of ['.feedback-scope','.composer','.composer-actions','#conversation','#dock','#authoringScope :checked ~ span','.effort-control','.effort-value > span']){
          const n=document.querySelector(sel);
          if(n.scrollWidth-n.clientWidth>1||n.scrollHeight-n.clientHeight>2)issues.push([sel,'overflow',n.scrollWidth-n.clientWidth,n.scrollHeight-n.clientHeight]);
        }
        return {width:innerWidth,panel:el('inspector').clientWidth,issues,
          measured:[...document.querySelectorAll("#effortPicker, #effortPicker *")].filter(a=>a.getBoundingClientRect().width)
           .map(a=>[a.tagName,a.className?.baseVal||a.className,Math.round(a.getBoundingClientRect().x),a.clientWidth,a.scrollWidth,getComputedStyle(a).minWidth]).filter(a=>a[3]!==a[4]||['effort-scale','effort-value','effort-control'].includes(a[1]))};
      });
      report.api.push(row);
      if(panel===200||width===360||row.issues.length)await shot('api-'+width);
      assert.equal(await page.inputValue('#message'),'只检查输入和附件，不发给模型。');
    }
    assert.deepEqual(report.api.filter(x=>x.issues.length),[]);
    await page.setViewportSize({width:1366,height:768});
    await collapse.focus();await key('Enter');
    assert(!await loc('#chatPane').isVisible());
    assert.equal(await page.evaluate(()=>document.activeElement.id),'chatTab');
    assert.equal(await loc('.panel-tabs [data-inspector]:visible').count(),3);
    await key('Enter');await loc('#message').waitFor();
    assert.equal(await msg.inputValue(),draft);
    assert(await loc('#apiFiles').isVisible());
    check('折角键收起工具栏，键盘焦点回到对话，展开后保留草稿与附件');
    await page.click('[data-inspector=layers]');assert(!await loc('#message').isVisible());
    await page.click('#chatTab');assert(await loc('#message').isVisible());
    assert.equal(await page.inputValue('#message'),'只检查输入和附件，不发给模型。');
    await page.click('#thumbs .thumb[data-slide=p2]');
    assert.equal(await page.inputValue('#message'),'只检查输入和附件，不发给模型。');
    assert(await page.getByRole('radio',{name:'自适应'}).isChecked());
    assert(await loc('#apiFiles').isVisible());
    check('模拟 API 长名称、思考强度、上下文、本地附件和切页，9 种尺寸');
    assert.deepEqual(report.errors,[]);report.pass=true;
  }catch(e){
    report.failure=e.stack;console.error(e,report.errors);
    await shot('failure').catch(()=>{});process.exitCode=1;
  }finally{fs.writeFileSync(path.join(out,'report.json'),JSON.stringify(report,null,2));await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
