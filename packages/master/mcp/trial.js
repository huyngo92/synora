/**
 * AI Test & Record trial. Deliberately does not import the general Master
 * engine, adapters, config, scheduler, or reporter: none may touch disk,
 * launch a subprocess, access credentials, or connect to a target.
 * Only an isolated subset of native set/wait semantics is allowed.
 */
import yaml from 'js-yaml';
import template from '../dist/template.js';
import { createTools } from './tools.js';
import { setTimeout as delay } from 'node:timers/promises';

const KEY=/^[A-Za-z0-9_-]{1,48}$/;
const FILE=/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,110}\.ya?ml$/i;
const RESERVED=new Set(['__proto__','constructor','prototype']);
const plain=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.getPrototypeOf(v)===Object.prototype;
const keysOnly=(v,keys)=>plain(v)&&Object.keys(v).every(k=>keys.includes(k));
const safeKey=k=>KEY.test(k)&&!RESERVED.has(k.toLowerCase());
const safeRef=s=>{
  const m=s.match(/^\$\{(vars\.([A-Za-z0-9_-]{1,48})|steps\.([A-Za-z0-9_-]{1,48})\.([A-Za-z0-9_-]{1,48}))\}$/);
  return !!m&&m.slice(2).filter(Boolean).every(safeKey);
};
const literal=v=>typeof v==='boolean'||(typeof v==='number'&&Number.isFinite(v))||
  (typeof v==='string'&&Buffer.byteLength(v)<=256&&!v.includes('\u0000')&&(!v.includes('${')||safeRef(v)));
const values=v=>plain(v)&&Object.keys(v).length<=50&&Object.entries(v).every(([k,x])=>safeKey(k)&&literal(x));
const outcome=(status,reason,metrics={})=>({
  status,verification:status==='PASS'?'isolated-runtime':'none',
  summary:{scope:'master-local-set-wait-only',reason,...metrics}
});
const blocked=reason=>outcome('BLOCKED',reason);
const failed=(reason,metrics)=>outcome('FAIL',reason,metrics);
function isText(v){return typeof v==='string'&&Buffer.byteLength(v)<=512&&!v.includes('${');}
function resolveScalar(v,context){
  const trace={used:[],missing:[]};
  const val=template.resolveDeep(v,context,trace);
  if(trace.missing.length||val===undefined||val===null||typeof val==='object')throw new Error('Unresolved input');
  return val;
}

/**
 * Exact draft passed by central gateway, with operator-sourced policy only.
 * PASS demonstrates actual isolated orchestration execution, never application
 * behavior, an external connection, or a business assertion.
 */
export async function trial({projectRoot,writeTool,draft,policy}={}) {
  if(!keysOnly(policy,['enabled','maxSteps','maxWaitMs'])||policy.enabled!==true)return blocked('policy_disabled_or_invalid');
  const maxSteps=Object.hasOwn(policy,'maxSteps')?policy.maxSteps:20,maxWaitMs=Object.hasOwn(policy,'maxWaitMs')?policy.maxWaitMs:1000;
  if(!Number.isInteger(maxSteps)||maxSteps<1||maxSteps>50||
     !Number.isInteger(maxWaitMs)||maxWaitMs<0||maxWaitMs>5000)return blocked('policy_limits_invalid');
  if(writeTool!=='master_save_workflow')return blocked('unsupported_write_tool');
  if(!keysOnly(draft,['file','text','overwrite','expectedSha256'])||
     typeof draft.file!=='string'||!FILE.test(draft.file)||
     typeof draft.text!=='string'||Buffer.byteLength(draft.text)>64*1024)return blocked('invalid_draft');
  // Run existing authoring validator first: it bounds the YAML tree, rejects
  // alias graphs and credential literals, and checks IDs and dependencies.
  let s;
  try {
    const validate=createTools({projectRoot}).find(t=>t.name==='master_validate_workflow');
    if(!validate.handler({text:draft.text}).valid)return blocked('workflow_validation_failed');
    s=yaml.load(draft.text,{schema:yaml.CORE_SCHEMA});
  } catch {return blocked('workflow_validation_failed');}
  if(!keysOnly(s,['name','description','vars','steps','active','stopOnFailure'])||
     !isText(s.name)||!s.name.trim()||(s.description!==undefined&&!isText(s.description))||
     (s.active!==undefined&&s.active!==true)||(s.stopOnFailure!==undefined&&s.stopOnFailure!==true)||
     (s.vars!==undefined&&!values(s.vars)))return blocked('unsupported_workflow_fields');
  if(!Array.isArray(s.steps)||!s.steps.length||s.steps.length>maxSteps)return blocked('step_limit_exceeded');

  // Reject the entire workflow before any wait executes. No disabled external
  // steps, skip conditions, retries, templated tool names or post-run hooks.
  const ids=new Set();
  for(const step of s.steps){
    if(!keysOnly(step,['id','name','description','tool','with','enabled'])||
       typeof step.id!=='string'||!safeKey(step.id)||ids.has(step.id)||
       (step.name!==undefined&&!isText(step.name))||(step.description!==undefined&&!isText(step.description))||
       (step.enabled!==undefined&&step.enabled!==true))return blocked('unsupported_step_fields');
    ids.add(step.id);
    if(step.tool!=='set'&&step.tool!=='wait')return blocked('external_step_forbidden');
    const w=step.with??{};
    if(!plain(w))return blocked('unsupported_step_input');
    if(step.tool==='set'){
      const v=Object.hasOwn(w,'vars')?w.vars:w;
      if((Object.hasOwn(w,'vars')&&!keysOnly(w,['vars']))||!values(v)||!Object.keys(v).length)return blocked('unsupported_set_input');
    }else if(!keysOnly(w,['seconds','sec'])||
      (Object.hasOwn(w,'seconds')&&Object.hasOwn(w,'sec'))||
      Object.values(w).some(v=>!literal(v)))return blocked('unsupported_wait_input');
  }

  // Resolve sequential context using the same native template implementation
  // as the real Master engine. Only exact scalar vars/steps references are
  // accepted; env.*, random, now, run.*, fallback and embedded interpolation
  // are rejected. The resulting plan is bounded before any timer starts.
  const ctx={vars:{},steps:{},run:{id:'ai-local-trial',startedAt:'not-read'}};
  const plan=[];
  let waitTotal=0,setCount=0;
  try {
    for(const [k,v] of Object.entries(s.vars??{}))ctx.vars[k]=resolveScalar(v,ctx);
    for(const step of s.steps){
      const w=step.with??{};
      if(step.tool==='set'){
        const inputs=w.vars??w;
        const result=Object.fromEntries(Object.entries(inputs).map(([k,v])=>[k,resolveScalar(v,ctx)]));
        Object.assign(ctx.vars,result);
        ctx.steps[step.id]={...result,status:'pass'};
        plan.push({type:'set'});setCount++;
      }else{
        const raw=resolveScalar(w.seconds??w.sec??1,ctx);
        const ms=typeof raw==='number'?raw*1000:NaN;
        if(!Number.isInteger(ms)||ms<0||waitTotal+ms>maxWaitMs)return blocked('wait_budget_exceeded_or_invalid');
        waitTotal+=ms;
        ctx.steps[step.id]={status:'pass'};
        plan.push({type:'wait',ms});
      }
    }
  }catch{return failed('unresolved_input');}

  let completed=0;
  for(const step of plan){
    if(step.type==='wait')await delay(step.ms);
    completed++;
  }
  return outcome('PASS','local_execution_passed',{
    stepsPlanned:plan.length,stepsCompleted:completed,setSteps:setCount,
    waitSteps:plan.length-setCount,waitMs:waitTotal,externalStepsExecuted:0,
    businessAssertions:0
  });
}
