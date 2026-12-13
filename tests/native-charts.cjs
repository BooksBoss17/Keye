// Run after test_ppt_native_charts.generate has created the isolated output directory.
const path=require("path"),fs=require("fs"),assert=require("node:assert/strict");
const {chromium}=require(process.env.KEYE_BROWSER_TOOLS || "playwright-core");
const dest=process.argv[2];
const doc=fs.readFileSync(path.join(dest,"charts.htmlppt"),"utf8");
(async()=>{
 const browser=await chromium.launch({channel:'msedge',headless:true,args:['--mute-audio','--disable-extensions','--disable-background-networking']});
 const errors=[],stats=[];
 try{
   const p=await browser.newPage({viewport:{width:1440,height:810}});
   await p.route('**/*',req=>{errors.push("unexpected external URL");req.abort()});
   p.on("pageerror",e=>errors.push(e.message));
   await p.setContent(doc);
   await p.locator("#stage .slide-canvas").waitFor();
   for(let i=0;i<8;i++){
     if(i)await p.keyboard.press("ArrowDown");
     await p.waitForFunction(n=>document.querySelector("#controls").textContent.includes((n+1)+" / "),i);
     const result=await p.evaluate(()=>{
       const svg=document.querySelector("#stage > .slide-canvas .ppt-chart");
       if(!svg)throw Error("missing chart");
       const root=svg.getBoundingClientRect(),text=[...svg.querySelectorAll("text")].map(t=>{
         const {left,top,right,bottom}=t.getBoundingClientRect();return {left,top,right,bottom,label:t.firstChild?.textContent};
       });
       const clipped=text.filter(t=>t.left<root.left-2||t.right>root.right+2||t.top<root.top-2||t.bottom>root.bottom+2);
       const overlap=[];
       for(let a=0;a<text.length;a++)for(let b=0;b<a;b++){
         const p=text[a],q=text[b];
         const dx=Math.min(p.right,q.right)-Math.max(p.left,q.left),dy=Math.min(p.bottom,q.bottom)-Math.max(p.top,q.top);
         if(dx>3&&dy>3)overlap.push([p.label,q.label]);
       }
       const nodes=[...svg.querySelectorAll("rect,circle,path")].filter(e=>e.firstElementChild?.tagName==="title");
       const neg=nodes.find(n=>n.textContent.endsWith(" -8"));
       const axis=svg.querySelector('line[stroke="#758498"]');
       const shapes=nodes.map(v=>v.tagName);
       const data=nodes.map(t=>t.textContent);
       const bars=nodes.filter(n=>n.tagName==="rect").map(v=>[v.getAttribute("x"),v.getAttribute("y"),v.getAttribute("width"),v.getAttribute("height")].map(Number));
       return {clipped,overlap,shapes,data,bars,negative:!!neg,zeroAxis:!!axis,fault:/Infinity|NaN/.test(svg.outerHTML),text:text.map(t=>t.label)};
     });
     stats.push(result);
     await p.screenshot({path:path.join(dest,"sample-"+(i+1)+".png")});
     if(![3,5].includes(i))assert(result.zeroAxis);
     assert(!result.fault);assert(result.shapes.length>0);
     if(![3,5].includes(i))assert(result.negative);
     assert.equal(result.data.length,[3,5].includes(i)?4:7);
     if(!i){
       assert(result.bars[1][1]>result.bars[0][1]);
       assert.equal(result.bars[3][3],0);
     }
     console.log(i+1,"clipped",result.clipped.map(x=>x.label),"overlap",result.overlap,"zero",result.zeroAxis);
   }
   const edit=await p.evaluate(()=>{
     const pack=JSON.parse(document.querySelector("#classpage-data").textContent);
     const o=pack.deck.slides.p1.elements["s1-2"];
     o.text="甲\t9\t-1\n乙\t4\t1";
     const fresh=Classpage.renderObject(o,()=>null);
     const nodes=[...fresh.querySelectorAll('rect title')];
     return nodes.map(n=>n.textContent);
   });
   assert.equal(edit.length,4);assert(edit[0].endsWith(" 9"));
   assert.deepEqual(errors,[]);
   if(stats.some(x=>x.overlap.length||x.clipped.length))process.exitCode=1;
 }finally{
  fs.writeFileSync(path.join(dest,"check.json"),JSON.stringify({stats,errors},null,2));await browser.close();
 }
})().catch(e=>{console.log(String(e.stack).slice(0,560));process.exitCode=1})
