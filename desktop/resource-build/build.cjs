// Only needed when updating the checked-in browser resources. No npm runtime in Keye.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const dependencies = path.resolve(process.argv[2] || __dirname, 'node_modules');
const root = path.resolve(process.argv[3] || path.resolve(__dirname,'../..'));
const esbuild = require(path.join(dependencies, 'esbuild'));
const {gzipSync,gunzipSync} = require(path.join(dependencies,'fflate'));
const read = (file) => fs.readFileSync(path.join(dependencies, file),'utf8').replace(/\r\n?/g,'\n');
const meta = name => JSON.parse(read(name+'/package.json'));
const spec = require('./package.json').dependencies;
for(const [name,version] of Object.entries(spec)){
  if (meta(name).version !== version) throw Error('Unexpected build input: '+name);
}
const files = {};
function notice(packages) {
  const texts = new Map();
  for (const pkg of packages){
    const folder = path.join(dependencies,pkg);
    const names = fs.readdirSync(folder).filter(s=>/^(LICENSE|NOTICE|CopyrightNotice)(\.txt)?$/.test(s));
    if(pkg==='echarts') names.push('licenses/LICENSE-d3');
    if(!names.length) throw Error('Missing license: '+pkg);
    for(const f of names.sort()){
      const text = read(pkg+'/'+f).trim();
      if(!texts.has(text))texts.set(text,[]);
      texts.get(text).push(pkg+'@'+meta(pkg).version+' '+f);
    }
  }
  const body = [...texts].map(([t,labels])=>labels.join(', ')+'\n'+t).join('\n\n');
  return '/*!\n'+body.replaceAll('*/','* /')+'\n*/\n';
}
function emit(id, source, name, api, contents, licenses, needs=[]){
  const file=id+'-'+meta(source).version+'.min.js.gz';
  const code=notice(licenses)+contents.trim()+'\n';
  if(/<\/script[\s>]/i.test(code))throw Error('Unexpected script boundary: '+id);
  const raw=Buffer.from(code,'utf8'), bytes=gzipSync(raw,{level:9,mtime:0});
  if(!Buffer.from(gunzipSync(bytes)).equals(raw)) throw Error('Gzip roundtrip failed');
  fs.writeFileSync(path.join(root,'resources',file),bytes);
  files[id]={version:meta(source).version,name,api,needs:needs.map(k=>k+'@'+files[k].version),file,source,license:meta(source).license,
             encoding:'gzip',decodedBytes:raw.length,
             bytes:bytes.length,asset:crypto.createHash('sha256').update(bytes).digest('hex')};
}
async function bundle(code,plugins=[]){
  const result = await esbuild.build({absWorkingDir:path.dirname(dependencies),
    stdin:{contents:code,resolveDir:path.dirname(dependencies),loader:"js"},
    platform:"browser",target:"es2020",format:"iife",bundle:true,minify:true,write:false,legalComments:'inline',plugins});
  return result.outputFiles[0].text;
}
async function main(){
  fs.mkdirSync(path.join(root,'resources'),{recursive:true});
  fs.mkdirSync(path.join(root,'ui'),{recursive:true});
  const inflate=await esbuild.build({absWorkingDir:path.dirname(dependencies),platform:"browser",
    stdin:{contents:"export {gunzipSync as decode} from 'fflate';",resolveDir:path.dirname(dependencies)},
    bundle:true,minify:true,target:"es2020",format:"iife",globalName:"KeyeInflate",write:false});
  fs.writeFileSync(path.join(root,"ui/library-inflate.js"),notice(["fflate"])+inflate.outputFiles[0].text);
  const three=await bundle('import * as core from "three"; globalThis.THREE={...core};');
  emit('three','three','Three.js','THREE',three,['three']);
  const noSecondThree={name:'shared-three',setup(build){
    build.onResolve({filter:/^three$/},()=>({path:'core',namespace:'shared'}));
    build.onLoad({filter:/.*/,namespace:'shared'},()=>({contents:'module.exports=globalThis.THREE;',loader:'js'}));
  }};
  for(const [id,folder,name] of [['orbit-controls','controls','OrbitControls'],['gltf-loader','loaders','GLTFLoader']]){
    const code=await bundle('import {'+name+'} from "three/addons/'+folder+'/'+name+'.js";globalThis.THREE.'+name+'='+name+';',[noSecondThree]);
    emit(id,'three',name,'THREE.'+name,code,['three'],['three']);
  }
  emit('echarts','echarts','Apache ECharts','echarts',read('echarts/dist/echarts.min.js'),['echarts','zrender','tslib']);
  const d3=['d3',...Object.keys(meta('d3').dependencies).sort(),'delaunator','internmap','robust-predicates'];
  emit('d3','d3','D3.js','d3',read('d3/dist/d3.min.js'),d3);
  emit('matter-js','matter-js','Matter.js','Matter',read('matter-js/build/matter.min.js'),['matter-js']);
  fs.writeFileSync(path.join(root,'resources/THIRD_PARTY_NOTICES.txt'),
                   notice(['three','echarts','zrender','tslib','matter-js','fflate',...d3]));
  fs.writeFileSync(path.join(root,'resource_manifest.json'),JSON.stringify(files,null,2)+'\n','utf8');
  console.log(Object.entries(files).map(([id,x])=>id+'@'+x.version+' '+x.bytes).join('\n'));
}
main().catch(err=>{console.error(err);process.exitCode=1});
