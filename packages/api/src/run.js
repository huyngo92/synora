'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto'),{spawn}=require('node:child_process');
const M=require('./model'),allure=require('@synora-test/core/allure');

const INPUT_KEYS=new Set(['project','collectionId','environment','taskFilter','dataFilePath','iterationCount','parallel','envVars','insecure']);
const OPTION_KEYS=new Set(['brunoExecutable','signal','timeoutMs','responseProvider','reportAdapter']);
const PROVIDER_KEYS=new Set(['version','requestPaths','includeHeaders','capture']);
const REPORT_KEYS=new Set(['version','report']);
const METHODS=new Set(['GET','POST','PUT','PATCH','DELETE','HEAD','OPTIONS','CONNECT','TRACE']);
const plain=value=>value!==null&&typeof value==='object'&&(Object.getPrototypeOf(value)===Object.prototype||Object.getPrototypeOf(value)===null);
function exactObject(value,keys){return plain(value)&&Reflect.ownKeys(value).every(k=>typeof k==='string'&&keys.has(k)&&Object.hasOwn(Object.getOwnPropertyDescriptor(value,k),'value'))}
function invalid(){return new Error('Invalid local API run configuration')}
function resolveConfig(input,options){
  if(!exactObject(input,INPUT_KEYS)||!exactObject(options,OPTION_KEYS)||
    typeof input.project!=='string'||!input.project||typeof input.collectionId!=='string'||!input.collectionId||
    typeof input.environment!=='string'||input.insecure!==undefined&&input.insecure!==false||
    options.brunoExecutable!==undefined&&(typeof options.brunoExecutable!=='string'||!options.brunoExecutable.trim()||options.brunoExecutable.includes('\0'))||
    options.signal!==undefined&&!(options.signal instanceof AbortSignal)||
    options.timeoutMs!==undefined&&(!Number.isInteger(options.timeoutMs)||options.timeoutMs<100||options.timeoutMs>30*60*1000))throw invalid();
  // Resolve only a canonical existing project and a canonical discovered collection ID.
  // Caller-provided provider objects never come from project JSON or HTTP requests.
  const root=fs.realpathSync(input.project);M.safe(root,root,'dir');
  if(process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0'||require('@synora-test/core/config').readBranding(root).insecureTLS)throw invalid();
  const col=M.listCollections(root).find(x=>x.id===input.collectionId);
  if(!col)throw invalid();
  const config={...input,insecure:false};delete config.project;delete config.collectionId;
  M.argsFor(root,col,config,'report.json');
  const scope=config.taskFilter||'.',info=M.info(root,col);
  const eligible=new Set(info.requests.filter(p=>scope==='.'||scope===p||p.startsWith(scope+'/')));
  let responseProvider;
  if(options.responseProvider!==undefined){
    const p=options.responseProvider;
    if(!exactObject(p,PROVIDER_KEYS)||p.version!==1||typeof p.capture!=='function'||
      !Array.isArray(p.requestPaths)||!p.requestPaths.length||p.requestPaths.length>100||
      p.requestPaths.some(x=>typeof x!=='string'||!eligible.has(x))||
      new Set(p.requestPaths).size!==p.requestPaths.length||p.includeHeaders!==undefined&&typeof p.includeHeaders!=='boolean')throw invalid();
    // Snapshot exact scope; a provider cannot alter approval by mutating options mid-run.
    responseProvider={paths:new Set(p.requestPaths),includeHeaders:p.includeHeaders===true,capture:p.capture};
  }
  let reportAdapter;
  if(options.reportAdapter!==undefined){
    const p=options.reportAdapter;
    if(!exactObject(p,REPORT_KEYS)||p.version!==1||typeof p.report!=='function')throw invalid();
    reportAdapter=p.report;
  }
  return {root,col,config,eligible,responseProvider,reportAdapter,signal:options.signal,timeoutMs:options.timeoutMs??30*60*1000,brunoExecutable:options.brunoExecutable??'bru'};
}
function runBruno(executable,args,cwd,signal,timeoutMs){
  if(signal?.aborted)return Promise.resolve({exitCode:null,cancelled:true});
  return new Promise(resolve=>{
    const childEnv={...process.env};delete childEnv.NODE_TLS_REJECT_UNAUTHORIZED;delete childEnv.SYNORA_AI_FULL_POLICY;
    let child;
    try{child=spawn(executable,args,{cwd,env:childEnv,stdio:'ignore',shell:false})}catch{return resolve({exitCode:null,failed:true})}
    let completed=false,cancelled=false,timedOut=false,killTimer,timer;
    const stop=()=>{
      try{child.kill('SIGTERM')}catch{}
      if(!killTimer){killTimer=setTimeout(()=>{if(!completed)try{child.kill('SIGKILL')}catch{}},3000);killTimer.unref()}
    };
    const abort=()=>{cancelled=true;stop()};
    const finish=(code,failed=false)=>{
      if(completed)return;completed=true;clearTimeout(timer);clearTimeout(killTimer);
      signal?.removeEventListener('abort',abort);
      resolve({exitCode:Number.isInteger(code)?code:null,cancelled,timedOut,failed});
    };
    child.once('error',()=>finish(null,true));child.once('close',code=>finish(code));
    timer=setTimeout(()=>{timedOut=true;stop()},timeoutMs);timer.unref();
    signal?.addEventListener('abort',abort,{once:true});
    if(signal?.aborted)abort();
  });
}
// Accept reporter identities only when both available Bruno identity fields agree
// and resolve to an eligible canonical request. Never infer identity from a title.
function identity(value,col){
  if(typeof value!=='string'||!value||value.includes('\0'))return undefined;
  let rel=path.isAbsolute(value)?path.relative(col.dir,value):value;
  rel=rel.split(path.sep).join('/');
  if(path.posix.isAbsolute(rel)||rel.includes('\\')||rel.split('/').some(p=>p==='.'||p==='..'||!p))return undefined;
  return rel.endsWith('.bru')?rel:rel+'.bru';
}
function collectCaptures(raw,ctx){
  if(!Array.isArray(raw))throw Error();
  const selected=ctx.responseProvider.paths,seen=new Set(),iterations=new Set(),captures=[];
  let index=0;
  for(const item of raw){
    for(const r of Array.isArray(item?.results)?item.results:[item]){
      if(!r||typeof r!=='object'||typeof r.status!=='string')continue;
      const i=index++,ids=[r.path,r.test?.filename].filter(x=>x!==undefined&&x!==null).map(x=>identity(x,ctx.col));
      if(!ids.length||ids.some(x=>!x||!ctx.eligible.has(x))||new Set(ids).size!==1)throw Error();
      const candidates=[item?.iterationIndex,r.iterationIndex].filter(x=>x!==undefined);
      const iteration=candidates[0]??0;
      if(!Number.isInteger(iteration)||iteration<0||iteration>10000||candidates.some(x=>x!==iteration))throw Error();
      iterations.add(iteration);
      const requestPath=ids[0];
      if(!selected.has(requestPath))continue;
      const key=JSON.stringify([iteration,requestPath]);
      if(seen.has(key)||r.status!=='pass'||!plain(r.response)||!Object.hasOwn(r.response,'data')||
        !Number.isInteger(r.response.status)||r.response.status<100||r.response.status>599||
        !METHODS.has(String(r.request?.method).toUpperCase())||
        ctx.responseProvider.includeHeaders&&!plain(r.response.headers))throw Error();
      seen.add(key);
      captures.push({requestPath,index:i,iteration,name:path.basename(requestPath,'.bru'),method:String(r.request.method).toUpperCase(),httpStatus:r.response.status,status:'pass',body:r.response.data,
        ...(ctx.responseProvider.includeHeaders?{headers:r.response.headers}:{})});
    }
  }
  if(!iterations.size||!captures.length||ctx.config.iterationCount!==undefined&&iterations.size!==ctx.config.iterationCount)throw Error();
  for(const i of iterations)for(const requestPath of selected)if(!seen.has(JSON.stringify([i,requestPath])))throw Error();
  return captures;
}
/**
 * Owner-local, in-process runner. No API/Studio/MCP route can create providers.
 * Raw reporter data is confined to a private, temporary directory and a trusted
 * explicitly selected callback. Callback return values never enter the result.
 */
async function runCollection(input,options={}){
  let ctx;try{ctx=resolveConfig(input,options)}catch{throw invalid()}
  const runId=crypto.randomUUID(),out={runId,status:'error',exitCode:null,pass:false};
  if(ctx.signal?.aborted)return {...out,cancelled:true,error:'Run cancelled'};
  let temp,raw;
  try{
    temp=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'synora-api-local-'));fs.chmodSync(temp,0o700);
    raw=path.join(temp,'report.json');
    const args=M.argsFor(ctx.root,ctx.col,ctx.config,raw);
    const execution=await runBruno(ctx.brunoExecutable,args,ctx.col.dir,ctx.signal,ctx.timeoutMs);
    out.exitCode=execution.exitCode;
    if(execution.cancelled||ctx.signal?.aborted)return {...out,cancelled:true,error:'Run cancelled'};
    if(execution.timedOut)return {...out,error:'Bruno run deadline exceeded'};
    if(execution.failed)return {...out,error:'Bruno execution unavailable'};
    let data,rawReport;
    try{
      rawReport=M.read(temp,raw);
      data=M.normalizeReport(rawReport,ctx.col.name,ctx.config.environment,{dir:ctx.col.dir,review:allure.reviewedTitle,owner:ctx.col.owner});
    }catch{return {...out,error:'Bruno did not produce request results'}}
    if(!data.totalRequests)return {...out,error:'Bruno did not produce request results'};
    out.data=data;
    // Remove the reporter before delivering any local callback. A long-running
    // callback must never extend the lifetime of the raw file on disk.
    try{fs.rmSync(temp,{recursive:true,force:true});temp=undefined;raw=undefined}
    catch{return {...out,error:'Temporary response cleanup failed'}}
    if(execution.exitCode!==0&&!data.failCount&&!data.errorCount)return {...out,error:'Bruno execution unavailable'};
    out.status='done';out.pass=execution.exitCode===0&&!data.failCount&&!data.errorCount;
    // Never send unsuccessful or partial run responses to orchestration context.
    // Verify all selected captures before invoking the first callback.
    if(ctx.responseProvider&&out.pass){
      try{
        const captures=collectCaptures(rawReport,ctx);
        for(const event of captures){
          if(ctx.signal?.aborted)return {...out,status:'error',pass:false,cancelled:true,error:'Run cancelled'};
          const capture=ctx.responseProvider.capture;
          await capture(structuredClone(event));
        }
      }catch{
        out.status='error';out.pass=false;out.error='Approved API response capture failed';
      }
    }
    if(ctx.signal?.aborted)return {...out,status:'error',pass:false,cancelled:true,error:'Run cancelled'};
    if(ctx.reportAdapter){
      try{const report=ctx.reportAdapter;await report(structuredClone(out))}
      catch{out.status='error';out.pass=false;out.error='Local API report adapter failed'}
    }
    if(ctx.signal?.aborted)return {...out,status:'error',pass:false,cancelled:true,error:'Run cancelled'};
    return out;
  }catch{return {...out,status:'error',pass:false,error:'Local API execution failed'}}
  finally{if(temp)try{fs.rmSync(temp,{recursive:true,force:true})}catch{return {...out,status:'error',pass:false,error:'Temporary response cleanup failed'}}}
}
function discoverCollections(project){
  try{
    if(typeof project!=='string'||!project)throw Error();
    const root=fs.realpathSync(project);M.safe(root,root,'dir');
    return M.listCollections(root).map(M.publicCollection);
  }catch{throw Error('Invalid local API project')}
}
module.exports={runCollection,discoverCollections};
