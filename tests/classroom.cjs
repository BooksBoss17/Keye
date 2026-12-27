// Run against an isolated local editor. Only synthetic in-memory slides and files.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require(process.env.STUDIO_PLAYWRIGHT || "playwright-core");
const [home, out, channel = "msedge", scale = "1"] = process.argv.slice(2);
const url = new URL(JSON.parse(fs.readFileSync(path.join(home,"session.json"))).url);
const headers = {Authorization:"Bearer "+new URLSearchParams(url.hash.slice(1)).get("access"),"Content-Type":"application/json"};
const checks = {};
(async () => {
  const r = await fetch(url.origin+"/api/create",{headers, method:"POST",body:JSON.stringify({title:"课堂交互"})});
  const {id} = await r.json();
  assert.ok(id);
  url.searchParams.set("deck",id);
  const b = await chromium.launch({channel});
  try {
    const p = await b.newPage({viewport:{width:1360,height:840},hasTouch:true,deviceScaleFactor:Number(scale)});
    p.setDefaultTimeout(5500);
    const errors = [];
    p.on("pageerror",e=>errors.push(e.message));
    await p.goto(url.href);
    await p.locator("#canvas").waitFor();
    for(const [i,w,h] of [[0,640,320],[1,120,400]]){
      const buffer=Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==","base64");
      buffer.writeUInt16LE(w,6);buffer.writeUInt16LE(h,8);
      await p.locator("#asset").setInputFiles({name:"sample"+i+".gif",mimeType:"image/gif",buffer});
      await p.waitForFunction(n=>document.querySelectorAll("#canvas .layer img").length===n,i+1);
      const ratio=await p.locator("#canvas .layer img").nth(i).evaluate(img=>{
        const box=img.closest(".layer");
        return parseFloat(box.style.width)/parseFloat(box.style.height);
      });
      checks["gif"+i]=Math.abs(ratio-w/h)<.001;
    }
    async function show(mode){
      await p.evaluate(mode=>{
        window.endTest?.();
        const deck=structuredClone(S.deck), first=deck.slides.p1;
        const box={x:180,y:100,w:480,h:280,rotation:0,size:18,fill:"#3288aa",text:"",font:"system-ui"};
        const html='<style>body{margin:0}#inner{width:140px;height:100px;overflow:auto}</style><button id="focus">互动</button><div id="inner"><div style="height:500px">局部滚动</div></div>';
        const fixture=mode==="media" ? {movie:{...box,type:"video",asset:"movie"},cover:{...box,type:"rect"}} :
          mode==="component" ? {comp:{...box,type:"component",html,playbackMode:"interactive"}} : {};
        const step=effect=>({target:"cover",effect,trigger:"click",delay:0,duration:0});
        const page={...first,elements:fixture,order:Object.keys(fixture),steps:mode==="media"?[step("appear"),step("exit")]:[]};
        if(mode==="web")page.webPage="web";
        deck.slides={p1:page,p2:{...first,elements:{},order:[],steps:[]}};
        deck.order=["p1","p2"];
        const wrap=document.querySelector("#presentation");
        wrap.hidden=false;
        const src=URL.createObjectURL(new Blob([html],{type:"text/html"}));
        let stop;
        window.endTest=()=>{stop();URL.revokeObjectURL(src);wrap.hidden=true;window.endTest=null;};
        stop=Classpage.play(deck,id=>id==="web"?src:"data:video/mp4;base64,",document.querySelector("#stage"),document.querySelector("#controls"),{close:window.endTest});
      },mode);
    }
    await show("media");
    const movie=p.locator("#stage video");
    await movie.waitFor();
    const hit=()=>movie.evaluate(v=>{
      const r=v.getBoundingClientRect();
      return document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)?.closest(".layer")?.dataset.object;
    });
    checks.before=(await hit())==="movie";
    for(const [key,name,target] of [["ArrowRight","entered","cover"],["ArrowRight","exited","movie"],["ArrowLeft","back","cover"],["ArrowLeft","start","movie"]]){
      await p.getByRole("button",{name:key==="ArrowRight"?"下一步":"上一步",exact:true}).first().click();await p.waitForTimeout(210);
      checks[name]=(await hit())===target;
    }
    for(const mode of ["component","web"]){
      await show(mode);
      const f=p.frameLocator("#stage iframe");
      await f.locator("#focus").click();
      const here=()=>p.locator("#controls > span").innerText();
      if(mode==="web"){
        const step=await here();
        const wheel=async target=>{await target.hover();await p.mouse.wheel(0,150);await p.waitForTimeout(350);};
        await wheel(f.locator("#inner"));
        checks.scroll=(await here())===step && await f.locator("#inner").evaluate(n=>n.scrollTop>0);
        await f.locator("body").evaluate(()=>window.addEventListener("wheel",e=>e.preventDefault(),{once:true,passive:false}));
        await wheel(f.locator("#focus"));
        checks.claimed=(await here())===step;
        await wheel(f.locator("#focus"));
        checks.step=(await here())!==step;
        await show(mode);await f.locator("#focus").click();
      }
      await f.locator("body").evaluate(()=>window.addEventListener("keydown",e=>e.preventDefault(),{once:true}));
      await p.keyboard.press("Escape");await p.waitForTimeout(180);
      checks[mode+"Claimed"]=await p.locator("#presentation").isVisible();
      if(checks[mode+"Claimed"]){
        await p.keyboard.press("Escape");await p.waitForTimeout(220);
        checks[mode+"Exit"]=!await p.locator("#presentation").isVisible();
      }
    }
    await show("media");
    for(const pointerType of ["pen","touch","mouse"]){
      checks[pointerType]=await p.evaluate(pointerType=>{
        const n=document.querySelector("#stage"),start={isPrimary:true,pointerType,pointerId:1,clientX:15,clientY:10,bubbles:true,cancelable:true};
        n.dispatchEvent(new PointerEvent("pointerdown",start));
        n.dispatchEvent(new PointerEvent("pointerup",start));
        let bubbled=false;
        const seen=()=>bubbled=true;
        n.addEventListener("contextmenu",seen);
        n.dispatchEvent(new PointerEvent("contextmenu",{...start,pointerType:"mouse",button:2}));
        n.removeEventListener("contextmenu",seen);
        return bubbled===(pointerType==="mouse");
      },pointerType);
    }
    console.log(JSON.stringify({checks,errors}));
    fs.writeFileSync(path.join(out,"checks.json"),JSON.stringify({checks,errors}));
    assert.deepEqual(errors,[]);
    assert.ok(Object.values(checks).every(Boolean),Object.keys(checks).filter(k=>!checks[k]).join(","));
  } finally {await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
