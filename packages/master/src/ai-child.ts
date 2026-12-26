/** Narrow Master Full Access child dispatch. Only authenticated dedicated
 * child Full APIs; never the generic Studio routes or raw result endpoints. */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {createHash} from 'node:crypto';
import { ToolExecContext, ToolExecResult } from './adapters';
import { MASTER_DIR,toolBaseUrl } from './tools';
import { ServerToolId } from './types';

type ChildEngine='api'|'web'|'db'|'mobile';
type ChildConfig={engine:ChildEngine;tool:ServerToolId;origin:string;token:string;environment:string;fingerprint:string;project:string;baseUrl?:string};
const TOOL_TO_ENGINE:Record<ServerToolId,ChildEngine>={api:'api',web:'web',database:'db',mobile:'mobile'};
const IDS=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,219}$/;
const API_ID=/^[A-Za-z0-9_-]{1,500}$/;
const ASSET=/^[A-Za-z0-9][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9][A-Za-z0-9_.-]*)*\.ya?ml$/i;
const RUN=/^[a-zA-Z0-9_-]{1,128}$/;
const small=(x:unknown,pattern:RegExp)=>typeof x==='string'&&pattern.test(x)&&x.length<=500;
const obj=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.getPrototypeOf(x)===Object.prototype;
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
const fail=()=>{throw Error('Guarded child Full Access request rejected');};
const own=(v:object,k:string)=>Object.hasOwn(v,k);
const sleep=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms));
export function approvedChildren(envelope:unknown,environment:string,maxChildRuns:number) {
  const children=new Map<ServerToolId,ChildConfig>();
  if(maxChildRuns===0)return children;
  if(!obj(envelope)||typeof envelope.projectRoot!=='string'||path.join(envelope.projectRoot,'master')!==MASTER_DIR||!obj(envelope.engines))fail();
  const e=envelope as {projectRoot:string;engines:Record<string,unknown>};
  for(const tool of Object.keys(TOOL_TO_ENGINE) as ServerToolId[]){
    const engine=TOOL_TO_ENGINE[tool],p=e.engines[engine];
    if(!obj(p)||p.enabled!==true)continue;
    if(typeof p.studioOrigin!=='string'||!/^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}$/.test(p.studioOrigin)||
      Number(p.studioOrigin.split(':').at(-1))<1024||Number(p.studioOrigin.split(':').at(-1))>65535||
      typeof p.aiToken!=='string'||!(/^[a-f0-9]{64}$/).test(p.aiToken)||p.environment!==environment)continue;
    const project=path.join(e.projectRoot,engine);
    try{if(fs.realpathSync(project)!==project||!fs.statSync(project).isDirectory()||toolBaseUrl(tool)!==p.studioOrigin)continue;}catch{continue;}
    if(engine==='web'&&typeof p.baseUrl!=='string')continue;
    children.set(tool,{engine,tool,origin:p.studioOrigin,token:p.aiToken,environment,fingerprint:hash(project),project,...(engine==='web'?{baseUrl:p.baseUrl as string}:{})});
  }
  return children;
}
/** Compile only literal existing asset selections; no child-specific data,
 * connection, environment, script text, variable or target overrides. */
export function childBody(c:ChildConfig,w:unknown) {
  if(!obj(w))throw Error('Invalid child step input');
  const v=w as Record<string,unknown>;
  const common=['env','environment'];
  const allowed=c.engine==='api'?['collection','collectionId']:
    c.engine==='web'||c.engine==='db'?['suite','suiteId']:['suite','flow','device'];
  if(Object.keys(v).some(k=>!common.includes(k)&&!allowed.includes(k))||
     (v.env!==undefined&&v.env!==c.environment)||(v.environment!==undefined&&v.environment!==c.environment))fail();
  if(c.engine==='api'){
    if(Number(own(v,'collection'))+Number(own(v,'collectionId'))!==1||!small(v.collection??v.collectionId,API_ID))fail();
    return {collectionId:v.collection??v.collectionId,environment:c.environment,insecure:false};
  }
  if(c.engine==='web'||c.engine==='db'){
    if(Number(own(v,'suite'))+Number(own(v,'suiteId'))!==1)fail();
    const suiteId=v.suite??v.suiteId;
    if(!small(suiteId,c.engine==='web'?IDS:ASSET))fail();
    return {suiteId,environment:c.environment,...(c.engine==='web'?{baseUrl:c.baseUrl}:{})};
  }
  if(Number(own(v,'suite'))+Number(own(v,'flow'))!==1||!small(v.suite??v.flow,ASSET)||!small(v.device,IDS))fail();
  return {...(v.suite!==undefined?{suite:v.suite}:{flow:v.flow}),device:v.device,env:c.environment};
}
function json(c:ChildConfig,method:string,route:string,body?:unknown,authorized=true):Promise<any>{
  // This function is called only for fixed internal paths and validated
  // receipt IDs. Literal loopback, no redirect handling, bounded bytes/time.
  const payload=body===undefined?undefined:Buffer.from(JSON.stringify(body));
  if(payload&&payload.length>64*1024)fail();
  return new Promise((resolve,reject)=>{
    let done=false,req:http.ClientRequest|undefined;
    const deadline=setTimeout(()=>finish(true),6000);
    function finish(error:boolean,value?:unknown){if(done)return;done=true;clearTimeout(deadline);req?.destroy();error?reject(Error('Guarded child Studio unavailable')):resolve(value);}
    req=http.request({hostname:'127.0.0.1',port:Number(c.origin.split(':').at(-1)),method,path:route,agent:false,
      headers:{Accept:'application/json',...(authorized?{'X-Synora-AI-Token':c.token}:{}),...(payload?{'Content-Type':'application/json','Content-Length':payload.length}:{})}},
    res=>{
      if(!res.statusCode||res.statusCode<200||res.statusCode>=300){res.destroy();finish(true);return;}
      let size=0;const chunks:Buffer[]=[];
      res.on('data',(chunk:Buffer)=>{size+=chunk.length;if(size>1024*1024){res.destroy();finish(true);}else chunks.push(chunk);});
      res.on('error',()=>finish(true));res.on('aborted',()=>finish(true));
      res.on('end',()=>{try{finish(false,JSON.parse(Buffer.concat(chunks).toString('utf8')));}catch{finish(true);}});
    });
    req.on('error',()=>finish(true));req.end(payload);
  });
}
export async function childIdentity(c:ChildConfig,current:()=>void) {
  current();
  if(fs.realpathSync(c.project)!==c.project||toolBaseUrl(c.tool)!==c.origin)fail();
  const id=await json(c,'GET','/api/ai/identity',undefined,false);
  if(id?.engine!==c.engine||id?.projectFingerprint!==c.fingerprint)fail();
  current();
}
async function call(c:ChildConfig,current:()=>void,method:string,route:string,body?:unknown) {
  await childIdentity(c,current);
  return json(c,method,route,body);
}
const number=(x:unknown)=>Number.isInteger(x)&&Number(x)>=0&&Number(x)<=1_000_000;
function status(c:ChildConfig,s:any,id:string):{terminal:boolean;pass:boolean}{
  if((c.engine==='api'?s?.id:s?.runId)!==id||typeof s?.status!=='string')fail();
  const pending=['queued','running'];
  if(pending.includes(s.status))return {terminal:false,pass:false};
  if(c.engine==='mobile'){
    if(!['passed','failed','error','cancelled'].includes(s.status))fail();
    return {terminal:true,pass:s.status==='passed'&&number(s.counts?.total)&&s.counts.total>0&&s.counts.passed===s.counts.total};
  }
  if(!['done','error'].includes(s.status))fail();
  if(c.engine==='api'){
    const x=s.summary;return {terminal:true,pass:s.status==='done'&&s.exitCode===0&&s.cancelled!==true&&number(x?.totalRequests)&&x.totalRequests>0&&x.passCount===x.totalRequests&&x.failCount===0&&x.errorCount===0};
  }
  if(c.engine==='db')return {terminal:true,pass:s.status==='done'&&s.exitCode===0&&s.cancelled===false&&number(s.selectedCount)&&s.selectedCount>0&&s.passCount===s.selectedCount&&s.failCount===0};
  return {terminal:true,pass:s.status==='done'&&s.outcome==='PASS'&&number(s.summary?.total)&&s.summary.total>0&&s.summary.passed===s.summary.total&&s.summary.failed===0};
}
export async function runGuardedChild(c:ChildConfig,current:()=>void,ctx:ToolExecContext):Promise<ToolExecResult>{
  if(ctx.cancel.cancelled)throw Error('Guarded child cancelled before dispatch');
  const body=childBody(c,ctx.with);
  const launched=await call(c,current,'POST','/api/ai/full/run',body);
  const id=c.engine==='api'?launched?.id:launched?.runId;
  if(!small(id,RUN))throw Error('Child submission outcome unknown; inspect local Studio');
  const route='/api/ai/full/run/'+id;
  let cancelRequested=false,cancelDeadline=0,finished=false;
  const deadline=Date.now()+10*60_000;
  const requestCancel=()=>{
    if(cancelRequested||finished)return;
    cancelRequested=true;cancelDeadline=Date.now()+30_000;
    void call(c,current,'DELETE',route).catch(()=>{/* terminal poll remains authoritative */});
  };
  ctx.cancel.onCancel(requestCancel);
  if(ctx.cancel.cancelled)requestCancel();
  try{
    for(;;){
      current();
      if(ctx.cancel.cancelled||Date.now()>=deadline)requestCancel();
      if(cancelDeadline&&Date.now()>=cancelDeadline)throw Error('Guarded child terminal state unconfirmed; inspect local Studio');
      let result;
      try {result=status(c,await call(c,current,'GET',route+'/status'),id);}
      catch {if(Date.now()>=deadline)requestCancel();await sleep(500);continue;}
      if(result.terminal)return {pass:result.pass&&!cancelRequested,summary:result.pass&&!cancelRequested?'Guarded child PASS':'Guarded child did not pass',subRunId:id,artifacts:{lines:[]}};
      await sleep(500);
    }
  }finally{finished=true;}
}
