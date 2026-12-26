/**
 * Full Access execution behind the shared operator-local authorization
 * middleware. Exact saved scenarios only. Child adapters are never sent
 * through their legacy unguarded routes: the separately opted-in bounded
 * dispatch uses authenticated child Full APIs and normalized outcomes only.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { buildPlan, parseScenario, scenarioPath, RunDependencies } from './engine';
import { ADAPTERS } from './adapters';
import { RunRecord, Scenario, ServerToolId } from './types';
import { MASTER_DIR } from './tools';
import { approvedChildren, childIdentity, childBody, runGuardedChild } from './ai-child';

const FILE=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,110}\.ya?ml$/i;
const ID=/^[A-Za-z0-9_-]{1,100}$/;
const ENV=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const PROD=/(?:^|[._-])(?:prod(?:uction)?|prd|live)(?:\d+)?(?:$|[._-])/i;
const own=(x:object,k:string)=>Object.hasOwn(x,k);
export function isObj(value:unknown):value is Record<string,unknown> {
  return value!==null&&typeof value==='object'&&!Array.isArray(value)&&Object.getPrototypeOf(value)===Object.prototype;
}
export function strictKeys(value:unknown,keys:string[]):value is Record<string,unknown> {
  return isObj(value)&&Object.keys(value).every(k=>keys.includes(k));
}
function aiTestEnv(v:unknown):string {
  if(typeof v!=='string'||!ENV.test(v)||PROD.test(v))throw Error('Explicit non-production test environment required');
  return v;
}
export function aiRunId(v:unknown):string {
  if(typeof v!=='string'||!ID.test(v))throw Error('Invalid AI run id');
  return v;
}
export interface MasterAiPolicy {environment:string;origins:ReadonlySet<string>;children:ReturnType<typeof approvedChildren>;maxChildRuns:number;current:()=>void}
export function checkedMasterPolicy(p:unknown,envelope:unknown):MasterAiPolicy {
  // Authentication and full envelope checks are performed by the core guard
  // before this function is called. Additional Master attestation is mandatory.
  if(!strictKeys(p,['enabled','studioOrigin','environment','isolatedWorkflowProjectApproved','approvedHttpOrigins','maxChildRuns','aiToken'])||
     p.enabled!==true||p.isolatedWorkflowProjectApproved!==true)throw Error('Master policy rejected');
  const environment=aiTestEnv(p.environment);
  const origins=new Set<string>();
  const urls=p.approvedHttpOrigins??[];
  if(!Array.isArray(urls)||urls.length>50)throw Error('Invalid HTTP approved origin list');
  for(const value of urls){
    if(typeof value!=='string'||value.length>256)throw Error('Invalid HTTP origin');
    const u=new URL(value);
    // No wildcard, no URL path, no credentials, no implicit port normalization.
    if(value!==u.origin||u.username||u.password||u.search||u.hash||
      (u.protocol!=='https:'&&!(u.protocol==='http:'&&u.hostname==='127.0.0.1'&&u.port)))throw Error('Invalid HTTP origin');
    origins.add(value);
  }
  const maxChildRuns=p.maxChildRuns??0;
  if(typeof maxChildRuns!=='number'||!Number.isInteger(maxChildRuns)||maxChildRuns<0||maxChildRuns>20||
     typeof p.studioOrigin!=='string'||typeof p.aiToken!=='string'||!(/^[a-f0-9]{64}$/).test(p.aiToken)||!isObj(envelope))throw Error('Invalid Master policy');
  const approvedDigest=createHash('sha256').update(JSON.stringify(envelope)).digest('hex');
  const port=Number(p.studioOrigin.split(':').at(-1)),token=p.aiToken;
  const {verifyAiFullPermission}=require('@synora-test/core/ai-full');
  const current=()=>{
    const snapshot=verifyAiFullPermission({engine:'master',projectRoot:MASTER_DIR,port,token});
    if(createHash('sha256').update(JSON.stringify(snapshot.policy)).digest('hex')!==approvedDigest)throw Error('Master Full Access policy changed');
  };
  const children=approvedChildren(envelope,environment,maxChildRuns);
  return {environment,origins,children,maxChildRuns,current};
}
function safeHttpUrl(value:unknown,policy:MasterAiPolicy) {
  if(typeof value!=='string'||value.length>2048||value.includes('${'))throw Error('Literal preapproved HTTP URL required');
  const u=new URL(value);
  if(u.username||u.password||u.hash||!policy.origins.has(u.origin))throw Error('HTTP origin denied by Full Access policy');
  return u.href;
}
function readOnce(file:string):Buffer {
  const full=scenarioPath(file);
  const fd=fs.openSync(full,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try {
    const stat=fs.fstatSync(fd);
    if(!stat.isFile()||stat.nlink!==1||stat.size<1||stat.size>256*1024||fs.realpathSync(full)!==full)throw Error('Invalid saved scenario');
    const bytes=fs.readFileSync(fd);
    const after=fs.fstatSync(fd);
    if(bytes.length!==stat.size||bytes.length>256*1024||after.mtimeMs!==stat.mtimeMs||after.ino!==stat.ino)throw Error('Scenario changed while reading');
    return bytes;
  } finally {fs.closeSync(fd);}
}
/** Inferred filename labels are not enough. All declared labels must match. */
function checkEnvironment(s:Scenario,env:string) {
  const tags=s.env===undefined?[]:Array.isArray(s.env)?s.env:[s.env];
  if(tags.length>0&&tags.some(v=>v!==env))throw Error('Scenario environment mismatch');
  const varsEnv=s.vars?.env;
  if(varsEnv!==undefined&&varsEnv!==env)throw Error('Scenario variables environment mismatch');
  if(!tags.length&&varsEnv!==env)throw Error('Explicit scenario environment metadata required');
}
const rootKeys=['name','description','tools','vars','steps','stopOnFailure','env','active','owner'];
const stepKeys=['id','name','tool','enabled','when','with','outputs','continueOnError','retry','timeout','description'];
function checkSteps(s:Scenario,policy:MasterAiPolicy) {
  let childCount=0;
  for(const step of s.steps){
    if(!strictKeys(step,stepKeys)||typeof step.id!=='string'||!ID.test(step.id)||step.with!==undefined&&!isObj(step.with))throw Error('Invalid scenario step input');
    if(!['http','wait','set'].includes(step.tool as string)){
      const child=policy.children.get(step.tool as ServerToolId);
      if(!child||++childCount>policy.maxChildRuns||(step.retry!==undefined&&step.retry!==0)||
        (step.outputs!==undefined&&(!isObj(step.outputs)||Object.keys(step.outputs).length)))throw Error('Guarded child step prohibited');
      childBody(child,step.with??{});
    }
    if(step.tool==='http') {
      const w=(step.with??{}) as Record<string,unknown>;
      safeHttpUrl(w.url,policy);
      if(w.headers!==undefined&&(!isObj(w.headers)||Object.keys(w.headers).some(k=>/^(?:host|proxy-authorization|proxy-connection)$/i.test(k))))throw Error('HTTP header override forbidden');
      if(w.method!==undefined&&(typeof w.method!=='string'||!['GET','HEAD','POST','PUT','PATCH','DELETE','OPTIONS'].includes(w.method.toUpperCase())))throw Error('HTTP method forbidden');
      if(w.env!==undefined||w.environment!==undefined||w.envVars!==undefined||w.vars!==undefined||w.baseUrl!==undefined||w.endpoint!==undefined)throw Error('External runtime overrides forbidden');
    }
  }
}
export function loadAiScenario(file:unknown,policy:MasterAiPolicy,only?:unknown,expectedSha256?:unknown) {
  if(typeof file!=='string'||!FILE.test(file)||path.basename(file)!==file)throw Error('Exact scenario YAML filename required');
  const bytes=readOnce(file);
  const sha256=createHash('sha256').update(bytes).digest('hex');
  if(expectedSha256!==undefined&&(typeof expectedSha256!=='string'||expectedSha256!==sha256))throw Error('Saved scenario changed; list again');
  const scenario=parseScenario(bytes.toString('utf8'));
  if(!strictKeys(scenario,rootKeys)||scenario.active===false||typeof scenario.name!=='string'||!scenario.name.trim()
    ||scenario.steps.length===0||scenario.steps.length>500)throw Error('Scenario is inactive or contains prohibited workflow fields');
  checkEnvironment(scenario,policy.environment);
  checkSteps(scenario,policy);
  const plan=buildPlan(scenario);
  if(plan.errors.length)throw Error('Invalid saved scenario plan');
  const enabledIds=new Set(plan.steps.filter(s=>s.enabled).map(s=>s.id));
  if(!enabledIds.size)throw Error('No runnable scenario steps');
  if(only!==undefined&&(!Array.isArray(only)||!only.length||only.length>100||
    only.some(id=>typeof id!=='string'||!ID.test(id)||!enabledIds.has(id))||new Set(only).size!==only.length))throw Error('Exact unique enabled step ids required');
  return {file,scenario,sha256,only:only as string[]|undefined,enabledIds:[...enabledIds]};
}
export function aiRunDependencies(policy:MasterAiPolicy):RunDependencies {
  // Validate the actual resolved URL immediately before native network IO, in
  // addition to the native manifest allowlist/redirect guard. Any accidental
  // future external-step bypass must fail before the adapter dispatches.
  const rejectExternal=async()=>{throw Error('Cross-engine AI Full Access dispatch unsupported');};
  let childRuns=0;
  const guarded=(tool:ServerToolId)=>async(ctx:Parameters<typeof ADAPTERS.api>[0])=>{
    const c=policy.children.get(tool);
    if(!c||++childRuns>policy.maxChildRuns)throw Error('Guarded child run budget exceeded');
    policy.current();return runGuardedChild(c,policy.current,ctx);
  };
  return {adapters:{
    api:guarded('api'),web:guarded('web'),database:guarded('database'),mobile:guarded('mobile'),shell:rejectExternal,
    http:async(ctx)=>{
      policy.current();safeHttpUrl(ctx.with.url,policy);
      if(ctx.with.headers!==undefined&&(!isObj(ctx.with.headers)||Object.keys(ctx.with.headers).some(k=>/^(?:host|proxy-authorization|proxy-connection)$/i.test(k))))throw Error('HTTP header override forbidden');
      return ADAPTERS.http(ctx);
    }
  },serverReady:async tool=>{
    const c=policy.children.get(tool as ServerToolId);
    if(!c)return false;
    try{await childIdentity(c,policy.current);return true;}catch{return false;}
  }};
}
export function aiRunSummary(run:RunRecord) {
  const counts:Record<string,number>={pending:0,running:0,pass:0,fail:0,skip:0,disabled:0,cancelled:0};
  for(const step of run.steps??[])if(own(counts,step.status))counts[step.status]++;
  const {id,state}=run;
  return {id,state,counts,totalSteps:Array.isArray(run.steps)?run.steps.length:0};
}
