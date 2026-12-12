// Original small propeller plane for the in-app GLB viewer. No remote asset.
const path=require("node:path"),fs=require("node:fs"),{pathToFileURL}=require('node:url');
globalThis.FileReader=class { readAsArrayBuffer(blob){blob.arrayBuffer().then(buf=>{this.result=buf;this.onloadend?.()})} };
(async()=>{
 const libs=path.resolve(process.argv[2]||__dirname,'node_modules/three');
 const load=f=>import(pathToFileURL(path.join(libs,f)).href);
 const T=await load("build/three.module.js"),{GLTFExporter}=await load("examples/jsm/exporters/GLTFExporter.js");
 const aircraft=new T.Group();aircraft.name="Skylark";
 const paint=new Map(),red=0xe74325,blue=0x153151,warm=0xffe4a5,white=0xfff4de,gold=0xffb128,teal=0x1397b7;
 function add(parent,geometry,color,x,y,z){
   if(!paint.has(color))paint.set(color,new T.MeshStandardMaterial({color,roughness:.61,flatShading:true}));
   const m=new T.Mesh(geometry,paint.get(color));m.position.set(x,y,z);parent.add(m);return m;
 }
 function oval(parent,c,x,y,z,w,h,d){
   const m=add(parent,new T.SphereGeometry(1,18,12),c,x,y,z);m.scale.set(w,h,d);return m;
 }
 function axis(c,x,y,z,a,b,h){
   const m=add(aircraft,new T.CylinderGeometry(a,b,h,28),c,x,y,z);m.rotation.z=Math.PI/2;return m;
 }
 const box=(c,x,y,z,w,h,d)=>add(aircraft,new T.BoxGeometry(w,h,d),c,x,y,z);
 const length=2.13;
 axis(red,-.81,0,0,.65,.65,1.18);
 axis(white,-.176,0,0,.65,.63,.091);
 axis(red,1.105,.049,0,.63,.115,2.47).rotation.z-=.04;
 axis(blue,-1.505,0,0,.54,.65,.21);
 axis(warm,-1.659,0,0,.49,.54,.1);
 axis(red,-1.805,0,0,.37,.49,.19);
 oval(aircraft,red,2.33,.10,0,.22,.11,.11);
 oval(aircraft,blue,-.584,.488,0,.795,.445,.49);
 oval(aircraft,teal,-.575,.52,0,.704,.429,.454);
 for(let i of [-1,1]){
   const mid=box(gold,-.435,.016,i*1.72,1.13,.13,2.72);mid.rotation.x=-i*.039;
   oval(aircraft,gold,-.43,.07,i*3.04,.56,.066,.21);
   const stripe=box(white,-.435,.116,i*2.70,1.125,.05,.146);
   box(red,-.435,.125,i*2.55,1.126,.047,.12);
   const strut=box(blue,-.81,-.61,i*.54,.11,.8,.082);strut.rotation.x=-i*.44;
   const wheel=add(aircraft,new T.CylinderGeometry(.25,.25,.16,18),blue,-.81,-1,i*.69);wheel.rotation.x=Math.PI/2;
   oval(aircraft,warm,-.81,-1,i*.779,.123,.121,.04);
   oval(aircraft,red,1.99,.175,i*.592,.432,.063,.741);
   for(let j=0;j<2;j++)oval(aircraft,blue,.273+j*.394,.185,(.539-j*.078)*i,.125,.132,.05);
 }
 const fin=oval(aircraft,red,1.926,.509,0,.332,.723,.064);fin.rotation.z=-.42;
 const edge=box(white,2.058,.798,0,.543,.126,.133);edge.rotation.z=.077;
 oval(aircraft,blue,1.83,-.286,0,.12,.12,.09);
 const prop=new T.Group();prop.name="Propeller";prop.position.x=-2.014;aircraft.add(prop);
 for(const j of [-1,1]){oval(prop,blue,0,j*.574,0,.078,.6,.117);oval(prop,gold,0,j*1.084,0,.066,.147,.081)}
 oval(prop,gold,-.026,0,0,.238,.213,.213);
 const scene=new T.Scene();scene.add(aircraft);
 const data=await new GLTFExporter().parseAsync(scene,{binary:true,onlyVisible:true});
 const out=path.resolve(process.argv[3]||path.resolve(__dirname,'../../ui/resource-previews/plane.glb'));
 fs.writeFileSync(out,Buffer.from(data));console.log(out,data.byteLength);
})();
