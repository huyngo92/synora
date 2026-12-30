import {hasLocalProviderOption} from './local-boundary.js';
import fs from 'node:fs';
import http from 'node:http';
import {createHash,randomUUID} from 'node:crypto';
import {readPolicy,auditFile} from './controlled.js';

const engines=['api','web','db','mobile','master'];
const testEnvs=new Set(['synthetic','sandbox','dev','sit','qa','uat']);
const denyLiveName=/(?:^|[-_.])(?:prod(?:uction)?|live)(?:$|[-_.]|\d)/i;
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.getPrototypeOf(v)===Object.prototype;
const hash=x=>createHash('sha256').update(x).digest('hex');
function reject(){throw Error('Full Access policy or request rejected');}
const own=(o,k)=>Object.hasOwn(o,k);
const uuid='[A-Za-z0-9_-]{1,128}';
const runRoutes={start:'/api/ai/full/run',status:new RegExp('^/api/ai/full/run/'+uuid+'/status$'),cancel:new RegExp('^/api/ai/full/run/'+uuid+'$'),list:'/api/ai/full/list'};
function checkedPolicy(file,root){
 const snap=readPolicy(file),d=snap.data;
 const keys=['version','projectRoot','environment','approvedTestEnvironment','fullAccessApproved','allConfiguredTargetsAreTest','maxRuns','engines'];
 if(!object(d)||Object.keys(d).some(k=>!keys.includes(k))||d.version!==1||d.projectRoot!==root||
    !testEnvs.has(d.environment)||d.approvedTestEnvironment!==true||d.fullAccessApproved!==true||
    d.allConfiguredTargetsAreTest!==true||!object(d.engines)||Object.keys(d.engines).some(k=>!engines.includes(k)||!object(d.engines[k])||hasLocalProviderOption(d.engines[k])))reject();
 const maxRuns=d.maxRuns??20;
 if(!Number.isInteger(maxRuns)||maxRuns<1||maxRuns>100)reject();
 for(const e of Object.keys(d.engines)){
  const p=d.engines[e];if(p.enabled!==true)continue;
  if(typeof p.aiToken!=='string'||!/^[a-f0-9]{64}$/.test(p.aiToken)||typeof p.studioOrigin!=='string'||!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{3,4}$/.test(p.studioOrigin)||
     Number(p.studioOrigin.split(':').at(-1))>65535||Number(p.studioOrigin.split(':').at(-1))<1024||
     typeof p.environment!=='string'||p.environment.length>80||!p.environment.trim()&&p.allowNoEnvironment!==true||
     (p.environment&&(!/^[A-Za-z0-9][A-Za-z0-9_. -]{0,79}$/.test(p.environment)||denyLiveName.test(p.environment))))reject();
 }
 return {...snap,maxRuns};
}
function getJson(origin,method,route,body,token){
 const port=Number(origin.split(':').at(-1));
 const payload=body===undefined?undefined:Buffer.from(JSON.stringify(body));
 if(payload&&payload.length>128*1024)reject();
 return new Promise((resolve,fail)=>{
   let done=false,req;
   const timer=setTimeout(()=>finish(true),12000);
   function finish(error,value){if(done)return;done=true;clearTimeout(timer);if(req&&!req.destroyed)req.destroy();error?fail(Error('Studio request rejected or timed out')):resolve(value);}
   req=http.request({hostname:'127.0.0.1',port,path:route,method,agent:false,maxHeaderSize:16384,
      headers:{Accept:'application/json',...(token?{'X-Synora-AI-Token':token}:{}),...(payload?{'Content-Type':'application/json','Content-Length':payload.length}:{})}},res=>{
     if(res.statusCode<200||res.statusCode>=300){res.destroy();finish(true);return;}
     let size=0;const parts=[];res.on('data',chunk=>{size+=chunk.length;if(size>1024*1024){res.destroy();finish(true)}else parts.push(chunk)});
     res.on('error',()=>finish(true));res.on('aborted',()=>finish(true));
     res.on('end',()=>{try{finish(false,JSON.parse(Buffer.concat(parts).toString('utf8')))}catch{finish(true)}});
   });
   req.on('error',()=>finish(true));req.end(payload);
 });
}
function allowed(engine,method,route){
 const r=runRoutes;
 if(typeof route!=='string'||route.length>800||route.includes('?')||route.includes('#')||route.includes('..')||route.includes('\\')||/%(?:2e|2f|5c|0[0-9a-f])/i.test(route))return false;
 if(method==='GET')return r.status.test(route)||route===r.list;
 if(method==='POST')return route===r.start||route===r.list;
 if(method==='DELETE')return r.cancel.test(route);
 return false;
}
export function createFullAccess({root,policyFile}){
 const policy=checkedPolicy(policyFile,root),sessionId=randomUUID();
 let runs=0,activeRunRequest=false;
 const enabled=engine=>policy.data.engines[engine]?.enabled===true;
 function current(){
  const snap=readPolicy(policyFile);
  if(snap.digest!==policy.digest||snap.ino!==policy.ino||snap.dev!==policy.dev||fs.realpathSync(root)!==root)reject();
 }
 function audit(event){auditFile(policyFile,{sessionId,mode:'full-access',...event});}
 audit({event:'FULL_SESSION_STARTED',environment:policy.data.environment});
 return {
  enabled,
  policy(engine){current();return enabled(engine)?structuredClone(policy.data.engines[engine]):null;},
  status(){current();return {mode:'full-access',environment:policy.data.environment,enabledEngines:engines.filter(enabled),
    runRequests:runs,remainingRuns:policy.maxRuns-runs,standingApproval:true,dataMutationPossible:true,
    directAuthoring:true,productionCategoryAllowed:false,approvalPerRun:false};},
  request(engine,projectRoot){
   const p=policy.data.engines[engine];if(!enabled(engine))reject();
   const fingerprint=hash(projectRoot);
   return async(method,route,body)=>{
    current();
    if(fs.realpathSync(projectRoot)!==projectRoot||!allowed(engine,method,route))reject();
    const identity=await getJson(p.studioOrigin,'GET','/api/ai/identity');
    if(identity?.engine!==engine||identity.projectFingerprint!==fingerprint)reject();
    current();
    const starting=method==='POST'&&route===runRoutes.start;
    if(starting){
     if(activeRunRequest||runs>=policy.maxRuns)reject();
     activeRunRequest=true;runs++;
     try{
      audit({event:'FULL_RUN_START',engine});
      const result=await getJson(p.studioOrigin,method,route,body,p.aiToken);
      current();
      audit({event:'FULL_RUN_RETURNED',engine});
      return result;
     }finally{activeRunRequest=false;}
    }
    const result=await getJson(p.studioOrigin,method,route,body,p.aiToken);
    current();
    return result;
   };
  },
  wrapWrite(engine,handler){
    return async args=>{
      current();if(!enabled(engine))reject();
      audit({event:'FULL_AUTHOR_START',engine,draftSha256:hash(JSON.stringify(args))});
      const result=await handler(args);
      audit({event:'FULL_AUTHOR_RETURNED',engine});
      return result;
    };
  }
 };
}
