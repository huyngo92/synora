'use strict';
const fs=require('node:fs'),path=require('node:path');
const MAX=64*1024*1024;
function safe(root,file,kind='file'){
  const p=path.resolve(root,file),base=path.resolve(root);
  if(p!==base&&!p.startsWith(base+path.sep))throw Error('Path outside project');
  const st=fs.lstatSync(p);
  if(fs.realpathSync(p)!==p||(kind==='file'?(!st.isFile()||st.nlink!==1||st.size>MAX):!st.isDirectory()))throw Error('Invalid project path');
  return p;
}
function read(root,name){return JSON.parse(fs.readFileSync(safe(root,name),'utf8'))}
function entries(root,dir){return fs.readdirSync(safe(root,dir,'dir'),{withFileTypes:true}).filter(e=>!e.name.startsWith('.')&&!e.isSymbolicLink()&&!['node_modules','test-results'].includes(e.name)&&!e.name.startsWith('-')).sort((a,b)=>a.name.localeCompare(b.name))}
function display(s,def='Unknown'){return typeof s==='string'&&s.length? s.replace(/[\x00-\x1f\x7f]/g,' ').slice(0,160):def}
// Bruno 3.x supports JSON, YAML and BRU environment files with --env-file.
 // Preserve established extension priority when a collection has multiple files for one name.
const ENV_EXTENSIONS=['.json','.yml','.yaml','.bru'];
function environmentFiles(root,dir){
  const found=new Map();
  const envDir=path.join(dir,'environments');
  let files=[];try{files=entries(root,envDir).filter(e=>e.isFile())}catch{return found}
  for(const ext of ENV_EXTENSIONS)for(const e of files){
    if(!e.name.endsWith(ext))continue;
    const name=e.name.slice(0,-ext.length);if(!name||found.has(name))continue;
    try{found.set(name,safe(root,path.join(envDir,e.name)))}catch{}
  }
  return new Map([...found].sort(([a],[b])=>a.localeCompare(b)));
}
function listCollections(root){
  const out=[];function visit(dir){
    let list;try{list=entries(root,dir)}catch{return}
    if(list.some(e=>e.name==='bruno.json'&&e.isFile())){
      try{
        const data=read(root,path.join(dir,'bruno.json')),relativePath=path.relative(root,dir).split(path.sep).join('/');
        if(!data||typeof data!=='object')return;
        const envs=[...environmentFiles(root,dir).keys()];
        const legacyRelativePath=relativePath.startsWith('automation/')?relativePath.slice('automation/'.length):undefined;
        const owner=Array.isArray(data.synora?.owner)?data.synora.owner.filter(x=>typeof x==='string').map(x=>display(x)).slice(0,30):[];
        out.push({id:Buffer.from(relativePath).toString('base64url'),name:display(data.name,path.basename(dir)),relativePath,...(legacyRelativePath?{legacyRelativePath,legacyId:legacyRelativePath.replace(/[/\\]/g,'__')}:{ }),environments:envs,owner,active:data.synora?.active!==false,dir});
      }catch{}return;
    }
    for(const e of list)if(e.isDirectory()&&e.name!=='environments')visit(path.join(dir,e.name));
  }
  for(const name of ['automation','collections'])visit(path.join(root,name));return out;
}
function publicCollection({dir,...c}){return c}
function info(root,col){
  const folders=entries(root,col.dir).filter(e=>e.isDirectory()&&e.name!=='environments').map(e=>e.name);
  const dataFiles=[],requests=[];
  const walk=dir=>{
    for(const e of entries(root,dir)){
      const file=path.join(dir,e.name),rel=path.relative(col.dir,file).split(path.sep).join('/');
      if(e.isDirectory()&&e.name!=='environments')walk(file);
      if(!e.isFile())continue;
      try{safe(root,file)}catch{continue}
      if(e.name.endsWith('.bru')&&!['collection.bru','folder.bru'].includes(e.name))requests.push(rel);
      if(/\.(json|csv)$/i.test(e.name)&&!['bruno.json','package.json','package-lock.json'].includes(e.name))dataFiles.push(rel);
    }
  };walk(col.dir);return {folders,dataFiles,requests,taskCount:requests.length}
}
function validateTree(root,dir){
  const walk=d=>{for(const e of fs.readdirSync(safe(root,d,'dir'),{withFileTypes:true})){
    if(['.git','node_modules'].includes(e.name))continue;
    const p=path.join(d,e.name);if(e.isDirectory())walk(p);else safe(root,p);
  }};walk(dir);
}
function argsFor(root,col,config,output){
  if(!config||typeof config!=='object'||Array.isArray(config)||process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0'||require('@synora-test/core/config').readBranding(root).insecureTLS||Object.entries(config).some(([k,v])=>/^(insecure|insecure[-_]?tls|ignore[-_]?https[-_]?errors|rejectUnauthorized|verifySsl|verifyTLS)$/i.test(k)&&(k==='insecure'?v!==false&&v!==undefined:true)))throw Error('TLS verification required');
  if(!col.active)throw Error('Collection is inactive');
  validateTree(root,col.dir);const inf=info(root,col);
  const env=config.environment||'';
  if(typeof env!=='string'||(env&&!col.environments.includes(env))||(!env&&col.environments.length))throw Error('Select an environment');
  const scope=config.taskFilter||'.';
  if(scope!=='.'&&!inf.folders.includes(scope)&&!inf.requests.includes(scope))throw Error('Invalid scope');
  const args=['run',scope,'-r','--reporter-json',output];
  if(env){const envFile=environmentFiles(root,col.dir).get(env);if(!envFile)throw Error('Invalid environment file');args.push('--env-file',envFile)}
  if(config.dataFilePath){
    if(!inf.dataFiles.includes(config.dataFilePath))throw Error('Invalid data file');
    args.push('--'+(config.dataFilePath.toLowerCase().endsWith('.csv')?'csv':'json')+'-file-path',safe(root,path.join(col.dir,config.dataFilePath)));
    if(config.parallel===true)args.push('--parallel');
    if(config.iterationCount!==undefined){if(!Number.isInteger(config.iterationCount)||config.iterationCount<1||config.iterationCount>10000)throw Error('Invalid iteration count');args.push('--iteration-count',String(config.iterationCount))}
  }else if(config.parallel||config.iterationCount!==undefined)throw Error('Select a data file');
  if(config.envVars!==undefined){if(!config.envVars||typeof config.envVars!=='object'||Array.isArray(config.envVars)||Object.keys(config.envVars).length>100)throw Error('Invalid environment variables');
  for(const [k,v] of Object.entries(config.envVars)){if(!/^[a-zA-Z_][a-zA-Z0-9_.-]{0,127}$/.test(k)||typeof v!=='string'||v.length>8192||v.includes('\0'))throw Error('Invalid environment variable');args.push('--env-var',k+'='+v)}}
  return args;
}
const methods=new Set(['GET','POST','PUT','PATCH','DELETE','HEAD','OPTIONS','CONNECT','TRACE']);
function normalizeReport(raw,collectionName,environment,source){
  if(!Array.isArray(raw))throw Error('Unexpected Bruno report');
  const groups=new Map();let count=0;
  for(const item of raw){for(const r of Array.isArray(item?.results)?item.results:[item]){
    if(!r||typeof r!=='object'||typeof r.status!=='string')continue;
    count++;const tests=['preRequestTestResults','assertionResults','testResults','postResponseTestResults'].flatMap(k=>Array.isArray(r[k])?r[k]:[]).map(t=>({status:t?.status==='pass'?'pass':'fail',description:'Assertion'}));
    const status=r.status==='error'?'error':r.status==='fail'||r.status==='failed'||tests.some(t=>t.status==='fail')?'fail':r.status==='pass'?'pass':'error';
    let group='Requests',name='Request '+count;
    if(source){try{const rawPath=typeof r.path==='string'?r.path:typeof r.test?.filename==='string'?r.test.filename:'';let rel=path.isAbsolute(rawPath)?path.relative(source.dir,rawPath):rawPath;if(!rel.endsWith('.bru'))rel+='.bru';const file=safe(source.dir,rel);const meta=fs.readFileSync(file,'utf8').match(/^meta\s*\{([\s\S]*?)^\}/m)?.[1];const title=meta?.match(/^\s*name:\s*(.+)$/m)?.[1];name=source.review(title)||source.review(path.basename(file,'.bru'))||name;group=source.review(rel.split(path.sep).length>1?rel.split(path.sep)[0]:'Root requests')||group}catch{}}
    const method=methods.has(String(r.request?.method).toUpperCase())?String(r.request.method).toUpperCase():'Unknown';
    const num=x=>Number.isFinite(x)&&x>=0?Math.round(x):0,code=r.response?.status;
    const req={name,method,url:'',httpStatus:Number.isInteger(code)&&code>=100&&code<=599?code:null,responseTime:num(r.response?.responseTime),duration:num(r.runDuration*1000),status,error:status==='error'?'Request execution failed':null,failed:tests.flatMap((t,i)=>t.status==='fail'?['Assertion '+(i+1)+' failed']:[]),asserts:tests.length,testResults:tests};
    if(!groups.has(group))groups.set(group,{name:group,requests:[]});groups.get(group).requests.push(req)
  }}
  const requests=[...groups.values()].flatMap(x=>x.requests);const passCount=requests.filter(r=>r.status==='pass').length,failCount=requests.filter(r=>r.status==='fail').length,errorCount=requests.filter(r=>r.status==='error').length;
  return {collectionName,environment,runDate:new Date().toISOString(),totalRequests:requests.length,passCount,failCount,errorCount,passRate:requests.length?Math.round(100*passCount/requests.length):0,totalDuration:requests.reduce((a,r)=>a+r.duration,0),groups:[...groups.values()]};
}
module.exports={safe,read,entries,listCollections,publicCollection,info,argsFor,normalizeReport,display,MAX};
