'use strict';
// Shared, local-only Allure 3 adapter. Callers supply reviewed metadata, never result payloads.
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const runIdPattern=/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/;
const resultPattern=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}-result\.json$/;
const attachmentPattern=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}-attachment\.json$/;
const attachmentNames={'execution-log':'Execution log (structured)','evidence':'Execution evidence (sanitized)'};
const operations=new Set('GET POST PUT PATCH DELETE HEAD OPTIONS CONNECT TRACE SELECT INSERT UPDATE MERGE WITH CALL BEGIN DECLARE EXEC EXECUTE CREATE ALTER DROP TRUNCATE SQL_statement SQL API WEB DB MOBILE SHELL HTTP WAIT SET api db web mobile master builtin delay set assert wait run condition execution unknown assertion click tapOn assertVisible assertNotVisible assertText inputText clearText launchApp stopApp back swipe scrollUntilVisible hideKeyboard waitFor runFlow runScript takeScreenshot goto navigate fill type press check uncheck select selectOption hover screenshot expect sleep action request step openApp doubleClick typeText pressKey navigateTo openUrl reload waitForVisible waitForTimeout assertValue assertEquals assertUrl assertTitle scroll dragAndDrop uploadFile runIf loop capture call evaluateScript setVar'.split(' ').map(x=>x.toLowerCase().replace('_',' ')));
const evidenceCategories=new Set('action assertion execution configuration timeout cancelled unavailable attempts dependency passed failed broken skipped request response database lifecycle HTTP_status response_schema content_type response_time size_count field_presence business_assertion'.split(' ').map(x=>x.toLowerCase().replaceAll('_',' ')));
const outcomes=new Set(['pass','fail','passed','failed','broken','skipped','completed','error','unavailable','true','false']);
const envLabels=new Set('dev sit uat uat2 fat staging test synthetic qa sandbox local preprod prod production'.split(' '));
const runners=new Set(['Bruno','Jest','Synora','Web','Master','Master Suite','Playwright','Playwright Chromium','Playwright Firefox','Playwright WebKit','Playwright Chrome','Playwright Edge']);
const platforms=new Set(['darwin','linux','win32','freebsd','aix','MacOS','macOS','Windows','Linux']);
function evidenceEntry(raw){
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return {};
  const out={};
  for(const k of ['step','count','code','atMs','durationMs'])if(typeof raw[k]==='number'&&Number.isFinite(raw[k])&&raw[k]>=0&&raw[k]<=(k==='atMs'?8_640_000_000_000_000:k==='durationMs'?86_400_000:k==='code'?599:1_000_000))out[k]=Math.round(raw[k]);
  if(statuses.has(raw.status))out.status=raw.status;
  if(typeof raw.operation==='string'&&operations.has(raw.operation.toLowerCase()))out.operation=raw.operation.toLowerCase();
  if(typeof raw.category==='string'&&evidenceCategories.has(raw.category.toLowerCase()))out.category=raw.category.toLowerCase();
  for(const k of ['expected','actual'])if(typeof raw[k]==='boolean'||typeof raw[k]==='number'&&Number.isInteger(raw[k])&&raw[k]>=0&&raw[k]<=599||typeof raw[k]==='string'&&outcomes.has(raw[k].toLowerCase()))out[k]=typeof raw[k]==='string'?raw[k].toLowerCase():raw[k];
  return out;
}
function exportAttachments(item,destination,budget){
  const refs=[];
  for(const a of (Array.isArray(item.attachments)?item.attachments:[]).slice(0,2)){
    if(!a||!Object.hasOwn(attachmentNames,a.kind)||!Array.isArray(a.entries)||budget.count>=2000)continue;
    const entries=a.entries.slice(0,500).map(evidenceEntry).filter(e=>Object.keys(e).length);
    if(!entries.length)continue;
    const contents=JSON.stringify({kind:a.kind,entries},null,2);
    if(Buffer.byteLength(contents)>128_000||budget.bytes+Buffer.byteLength(contents)>16_000_000)continue;
    const source=randomUUID()+'-attachment.json';fs.writeFileSync(path.join(destination,source),contents,{mode:0o600,flag:'wx'});
    budget.count++;budget.bytes+=Buffer.byteLength(contents);
    refs.push({name:attachmentNames[a.kind],type:'application/json',source});
  }
  return refs.length?{attachments:refs}:{};
}
function envValues(environment={}){
  const out={};
  if(typeof environment.label==='string'&&envLabels.has(environment.label.toLowerCase()))out.Environment=environment.label.toLowerCase();
  if(runners.has(environment.runner))out.ExecutionRunner=environment.runner;
  if(platforms.has(environment.platform))out.Platform=environment.platform;else if(platforms.has(process.platform))out.Platform=process.platform;
  if(/^\d{1,2}\.\d{1,3}\.\d{1,3}$/.test(process.versions.node))out.NodeVersion=process.versions.node;
  if(typeof environment.datasetId==='string'&&/^(?:dataset-\d{1,6}|fixture(?:-\d{1,6})?)$/.test(environment.datasetId))out.Dataset=environment.datasetId;
  return out;
}
function envText(tool,environment){return 'Runner=Synora\nReport=Allure 3\nTool='+toolNames[tool]+'\n'+Object.entries(envValues(environment)).map(([k,v])=>k+'='+v+'\n').join('');}
function validEnv(text){
 const lines=text.trimEnd().split('\n');if(lines[0]!=='Runner=Synora'||lines[1]!=='Report=Allure 3'||!Object.values(toolNames).some(t=>lines[2]==='Tool='+t))return false;
 const seen=new Set();
 for(const line of lines.slice(3)){
  const i=line.indexOf('='),key=line.slice(0,i),v=line.slice(i+1);if(i<=0||seen.has(key))return false;seen.add(key);
  if(key==='Environment'?envLabels.has(v):key==='ExecutionRunner'?runners.has(v):key==='Platform'?platforms.has(v):key==='NodeVersion'?/^\d{1,2}\.\d{1,3}\.\d{1,3}$/.test(v):key==='Dataset'?/^(?:dataset-\d{1,6}|fixture(?:-\d{1,6})?)$/.test(v):false)continue;return false;
 }
 return true;
}
const statuses=new Set(['passed','failed','broken','skipped']);
const toolNames={api:'API Testing',db:'Database Testing',web:'Web Testing',master:'Master Suite'};
const hash=s=>createHash('sha256').update(s).digest('hex');
const clean=(s,fallback)=>typeof s==='string'&&s.trim()?s.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,200):fallback;
const duration=n=>typeof n==='number'&&Number.isFinite(n)?Math.max(0,Math.min(n,86_400_000)):0;
const time=(n,fallback)=>typeof n==='number'&&Number.isFinite(n)&&n>0&&n<8_640_000_000_000_000?n:fallback;
const status=s=>statuses.has(s)?s:'broken';
const reason=s=>s==='failed'?'Assertion or test failed':s==='broken'?'Runner, configuration or infrastructure error':s==='skipped'?'Skipped / cancelled / not executed':undefined;
function directory(p){if(!fs.lstatSync(p).isDirectory())throw new Error('Invalid local Allure directory');return p;}
function runDir(root,id,createParent=false){
  if(!runIdPattern.test(id))throw new Error('Invalid run ID');
  root=directory(path.resolve(root));const parent=path.join(root,'allure');
  if(createParent&&!fs.existsSync(parent))try{fs.mkdirSync(parent,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}
  directory(parent);return path.join(parent,id);
}
function allResults(root,id){return directory(path.join(directory(runDir(root,id)),'allure-results'));}
function allureReady(root,id){try{return fs.readdirSync(allResults(root,id)).some(name=>resultPattern.test(name));}catch{return false;}}
const categories={assertion:'Assertion mismatch; review the expected condition in the original report',execution:'Execution failed; inspect the sanitized runner diagnostics',configuration:'Configuration or infrastructure failure; verify local setup',timeout:'Deadline exceeded; review readiness and timeout policy',cancelled:'Cancelled before completion',unavailable:'Execution result unavailable; inspect the runner lifecycle'};
function details(s,category){return reason(s)?{statusDetails:{message:Object.hasOwn(categories,category)?categories[category]:reason(s)}}:{};}
function metadata(item){
  const description=clean(item.description,undefined);
  const parameters=Array.isArray(item.parameters)?item.parameters.slice(0,32).map(p=>({name:clean(p?.name,''),value:clean(p?.value,'')})).filter(p=>p.name):[];
  return {...(description?{description}:{}),...(parameters.length?{parameters}:{})};
}
// Only for titles obtained from reviewed static source/config, never raw result text.
function reviewedTitle(value){
  if(typeof value!=='string'||value.length>160||!value.trim()||!/^[\p{L}\p{N} _.,()\-]+$/u.test(value)||/\d{6,}|secret|sentinel|password|credential|token|otp|bearer|authorization/i.test(value))return undefined;
  return value.trim();
}
function makeResult(tool,item,i,now,destination,budget){
  const name=clean(item.name,'Case '+(i+1)),suite=clean(item.suite,toolNames[tool]),group=clean(item.group,'Execution');
  const key=clean(item.id,name),state=status(item.status),start=time(item.startMs,now-duration(item.durationMs)),stop=start+duration(item.durationMs);
  let cursor=start;
  const steps=(Array.isArray(item.steps)?item.steps:[]).slice(0,1000).map((step,k)=>{
    const t=time(step.startMs,cursor),end=t+duration(step.durationMs),s=status(step.status);cursor=end;
    return {name:clean(step.name,'Step '+(k+1)),status:s,stage:'finished',start:t,stop:end,...details(s,step.failureCategory),...metadata(step),...exportAttachments(step,destination,budget)};
  });
  return {uuid:randomUUID(),historyId:hash(tool+'\0'+suite+'\0'+group+'\0'+key+'\0'+i),testCaseId:hash(tool+'\0'+suite+'\0'+key),fullName:suite+' / '+name,name,status:state,stage:'finished',start,stop,steps,...details(state,item.failureCategory),...metadata(item),...exportAttachments(item,destination,budget),
    labels:[{name:'framework',value:'Synora'},{name:'parentSuite',value:toolNames[tool]},{name:'suite',value:suite},{name:'subSuite',value:group}]};
}
function writeAllure(root,id,tool,cases,environment={}){
  if(!Object.hasOwn(toolNames,tool)||!Array.isArray(cases)||!cases.length||cases.length>10000)return false;
  let temporary;
  try{
    const final=runDir(root,id,true);
    if(fs.existsSync(final))return allureReady(root,id);
    temporary=fs.mkdtempSync(path.join(path.dirname(final),'.allure-'));
    const resultDir=path.join(temporary,'allure-results');fs.mkdirSync(resultDir,{mode:0o700});
    const now=Date.now(),budget={count:0,bytes:0};
    for(const [i,item] of cases.entries()){
      const result=makeResult(tool,item,i,now,resultDir,budget);
      fs.writeFileSync(path.join(resultDir,result.uuid+'-result.json'),JSON.stringify(result,null,2),{mode:0o600,flag:'wx'});
    }
    fs.writeFileSync(path.join(resultDir,'environment.properties'),envText(tool,environment),{mode:0o600,flag:'wx'});
    fs.renameSync(temporary,final);temporary=undefined;return true;
  }catch{return false;}finally{if(temporary)fs.rmSync(temporary,{recursive:true,force:true});}
}
function removeAllure(root,id){
  try{const target=runDir(root,id);directory(target);fs.rmSync(target,{recursive:true,force:true});}catch{/* missing or unsafe */}
}
function installedCli(){
  // Local pinned dependency. Never fall back to global binaries, npx or network downloads.
  let dir=__dirname;
  for(let i=0;i<8;i++){
    try{const base=path.join(dir,'node_modules','allure'),pkg=JSON.parse(fs.readFileSync(path.join(base,'package.json'),'utf8'));
      const cli=path.join(base,'cli.js');if(pkg.name==='allure'&&pkg.version==='3.34.1'&&fs.statSync(cli).isFile())return cli;
    }catch{/* search next ancestor */}
    const parent=path.dirname(dir);if(parent===dir)break;dir=parent;
  }
  throw new Error('Local Allure 3.34.1 missing');
}
function safeJson(contents,refs){
  // Validate generated native attachment references; never permit arbitrary paths or raw log files.
  const r=JSON.parse(contents);
  const fields=new Set(['uuid','historyId','testCaseId','fullName','name','status','stage','start','stop','steps','statusDetails','labels','description','parameters','attachments']);
  const stepFields=new Set(['name','status','stage','start','stop','statusDetails','description','parameters','attachments']);
  function verify(record,keys){
    if(!record||typeof record!=='object'||!Object.keys(record).every(k=>keys.has(k))||!statuses.has(record.status))throw new Error('Invalid Allure result');
    if(record.statusDetails&&(Object.keys(record.statusDetails).join(',')!=='message'||!(record.statusDetails.message===reason(record.status)||Object.values(categories).includes(record.statusDetails.message))))throw new Error('Invalid Allure status details');
    if(record.attachments!==undefined){
      if(!Array.isArray(record.attachments)||record.attachments.length>2)throw new Error('Invalid Allure attachment');
      for(const a of record.attachments){if(!a||Object.keys(a).sort().join(',')!=='name,source,type'||a.type!=='application/json'||!attachmentPattern.test(a.source)||!Object.values(attachmentNames).includes(a.name)||refs.has(a.source))throw new Error('Invalid Allure attachment');refs.set(a.source,a.name);}
    }
    if(record.description!==undefined&&(typeof record.description!=='string'||record.description.length>200))throw new Error('Invalid Allure description');
    if(record.parameters!==undefined&&(!Array.isArray(record.parameters)||record.parameters.length>32||record.parameters.some(p=>!p||Object.keys(p).sort().join(',')!=='name,value'||typeof p.name!=='string'||typeof p.value!=='string'||p.name.length>200||p.value.length>200)))throw new Error('Invalid Allure parameters');
  }
  verify(r,fields);
  if(!Array.isArray(r.steps)||r.steps.length>1000||!Array.isArray(r.labels)||r.labels.length>4)throw new Error('Invalid Allure result');
  for(const s of r.steps)verify(s,stepFields);
  for(const label of r.labels)if(!label||Object.keys(label).sort().join(',')!=='name,value'||typeof label.name!=='string'||typeof label.value!=='string')throw new Error('Invalid Allure label');
}
const command=promisify(execFile),pending=new Map();
async function build(root,id,force){
  const dir=directory(runDir(root,id)),inputDir=allResults(root,id),target=path.join(dir,'allure.html');
  if(!force&&fs.existsSync(target)){if(!fs.lstatSync(target).isFile())throw new Error('Invalid HTML target');return target;}
  const cli=installedCli(),temp=fs.mkdtempSync(path.join(dir,'.build-'));
  try{
    const input=path.join(temp,'allure-results'),output=path.join(temp,'out'),config=path.join(temp,'allurerc.json');fs.mkdirSync(input,{mode:0o700});
    let total=0,count=0;const refs=new Map(),attachments=new Map();
    for(const name of fs.readdirSync(inputDir)){
      if(!resultPattern.test(name)&&!attachmentPattern.test(name)&&name!=='environment.properties')throw new Error('Unexpected Allure result');
      const source=path.join(inputDir,name),st=fs.lstatSync(source);
      if(!st.isFile()||st.nlink!==1||st.size>8_000_000||(total+=st.size)>128_000_000)throw new Error('Unsafe Allure result');
      if(resultPattern.test(name)){safeJson(fs.readFileSync(source,'utf8'),refs);count++;}
      else if(attachmentPattern.test(name)){
        if(st.size>128_000||attachments.size>=2000)throw new Error('Attachment limit');
        const raw=JSON.parse(fs.readFileSync(source,'utf8'));
        if(!raw||Object.keys(raw).sort().join(',')!=='entries,kind'||!Object.hasOwn(attachmentNames,raw.kind)||!Array.isArray(raw.entries)||!raw.entries.length||raw.entries.length>500||raw.entries.some(e=>JSON.stringify(evidenceEntry(e))!==JSON.stringify(e)))throw new Error('Invalid attachment evidence');
        attachments.set(name,attachmentNames[raw.kind]);
      }else if(!validEnv(fs.readFileSync(source,'utf8')))throw new Error('Invalid Allure environment');
      fs.copyFileSync(source,path.join(input,name),fs.constants.COPYFILE_EXCL);
    }
    if(refs.size!==attachments.size||[...refs].some(([name,title])=>attachments.get(name)!==title))throw new Error('Attachment reference mismatch');
    if(!count)throw new Error('Allure results unavailable');
    fs.writeFileSync(config,'{}',{mode:0o600});
    await command(process.execPath,[cli,'awesome',input,'--config',config,'--cwd',temp,'--output',output,'--single-file','--report-name','Synora Testing','--theme','light','--report-language','en'],{cwd:temp,env:{PATH:process.env.PATH||'',HOME:temp,TMPDIR:temp,NO_COLOR:'1'},timeout:90_000,maxBuffer:1_000_000});
    const html=path.join(output,'index.html');if(!fs.lstatSync(html).isFile())throw new Error('HTML missing');
    fs.chmodSync(html,0o600);fs.renameSync(html,target);return target;
  }finally{fs.rmSync(temp,{recursive:true,force:true});}
}
function generateAllure(root,id,force=false){
  const key=path.resolve(root)+'\0'+id;if(pending.has(key))return pending.get(key);
  const promise=build(root,id,force).catch(()=>{throw new Error('Allure 3 unavailable. Use the original report; check local Node >=22.18 and npm dependencies.');}).finally(()=>pending.delete(key));
  pending.set(key,promise);return promise;
}
module.exports={writeAllure,allureReady,generateAllure,removeAllure,reviewedTitle};
