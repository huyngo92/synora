// Programmatic, capability-scoped orchestration. Never imported by Studio/MCP/CLI.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { ALL_TOOLS, Plan, RunRecord, StepDef, ToolId } from './types';
import { TemplateContext, ResolveTrace, resolveDeep, evalCondition, collectRefs } from './template';

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JsonMap = Record<string, Json>;
const MAX_BYTES = 1024 * 1024;
const MAX_STEPS = 100;
const WORD = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const PATH = /^[A-Za-z][A-Za-z0-9_-]{0,63}(?:\.[A-Za-z0-9_-]{1,64}|\[\d{1,6}\])*$/;
const reserved = (s: string) => ['constructor','prototype','__proto__'].includes(s.toLowerCase());
function deny(message: string): never { throw new Error('Provider review denied: ' + message); }
function plain(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
}
function keys(v: unknown, allowed: string[], required: string[] = []): Record<string, unknown> {
  if (!plain(v)) deny('invalid object');
  const ds = Object.getOwnPropertyDescriptors(v);
  if (Object.getOwnPropertySymbols(v).length || Object.keys(ds).some(k => !allowed.includes(k) || !('value' in ds[k]) || !ds[k].enumerable) || required.some(k => !Object.hasOwn(ds, k))) deny('unexpected or missing field');
  return v;
}
function word(v: unknown): v is string { return typeof v === 'string' && WORD.test(v) && !reserved(v); }
function safePath(v: unknown): v is string {
  return typeof v === 'string' && v.length <= 256 && PATH.test(v) && !v.replace(/\[\d+\]/g,'.0').split('.').some(reserved);
}
function json(value: unknown): Json {
  let count = 0, size = 0;
  const seen = new WeakSet<object>();
  function visit(v: unknown, depth: number): Json {
    if (++count > 30_000 || depth > 20) deny('data shape exceeds limit');
    if (typeof v === 'string') {size += Buffer.byteLength(v); if(size > MAX_BYTES)deny('data exceeds limit'); return v;}
    if(v===null || typeof v==='boolean')return v;
    if(typeof v==='number' && Number.isFinite(v))return v;
    if(!v || typeof v !== 'object' || seen.has(v))deny('non-JSON or repeated object');
    seen.add(v);
    if(Array.isArray(v)){
      if(Object.getPrototypeOf(v)!==Array.prototype || v.length > 10_000 || Object.getOwnPropertySymbols(v).length)deny('invalid array');
      const descriptors=Object.getOwnPropertyDescriptors(v);
      if(Object.keys(descriptors).length !== v.length+1)deny('sparse or extended array');
      return Array.from({length:v.length},(_,i)=>{const d=descriptors[String(i)];if(!d || !('value' in d))deny('array accessors are unsupported');return visit(d.value,depth+1);});
    }
    if(!plain(v) || Object.getOwnPropertySymbols(v).length)deny('non-plain object');
    const result:JsonMap=Object.create(null);
    const ds=Object.getOwnPropertyDescriptors(v);
    for(const k of Object.keys(ds).sort()){
      size += Buffer.byteLength(k);
      const d=ds[k];
      if(size>MAX_BYTES || !('value' in d) || !d.enumerable || reserved(k))deny('unsafe object field');
      result[k]=visit(d.value,depth+1);
    }
    return result;
  }
  const result=visit(value,0);
  if(Buffer.byteLength(JSON.stringify(result))>MAX_BYTES)deny('data exceeds limit');
  return result;
}
function map(v: unknown): JsonMap { const j=json(v); if(!plain(j))deny('expected object'); return j as JsonMap; }
function canonicalDigest(v: unknown):string {return createHash('sha256').update(JSON.stringify(json(v))).digest('hex');}
export function providerScenarioDigest(scenario: ProviderScenario): string {return canonicalDigest(scenario);}
export interface ProviderStep extends Pick<StepDef,'id'|'tool'|'with'|'when'|'enabled'|'timeout'|'continueOnError'> { provider: string; name?: string; description?: string; }
export interface ProviderScenario {
  name: string;
  steps: ProviderStep[];
  vars?: Record<string,unknown>;
  stopOnFailure?: boolean;
  description?: string;
}
export interface ProviderReview {
  version: 1;
  /** Canonical, real project directory selected by the owner. */
  project: string;
  scenarioSha256: string;
  runtimeInputs?: string[];
  /** Exact step IDs, provider names, tool types and capture selectors reviewed by the owner. */
  steps: Record<string,{provider:string; tool:ToolId; captures?: Record<string,string>}>;
}
export interface ProviderInvocation {
  project: string;
  stepId: string;
  inputs: Readonly<Record<string,unknown>>;
  signal: AbortSignal;
}
export interface TrustedProvider {
  version: 1;
  tool: ToolId;
  execute(ctx: ProviderInvocation): Promise<{pass:boolean; capture?:unknown}> | {pass:boolean;capture?:unknown};
}
export interface ProviderRunOptions {
  project: string;
  scenario: ProviderScenario;
  review: ProviderReview;
  providers: Readonly<Record<string, TrustedProvider>>;
  runtimeInputs?: Record<string,unknown>;
  signal?: AbortSignal;
  /** Receives only sanitized snapshots, never provider inputs/results. */
  onEvent?: (run: RunRecord)=>void;
}
interface ReviewedStep { def: ProviderStep; execute:TrustedProvider['execute']; captures: Record<string,string>; }
interface Validated {project:string; steps:ReviewedStep[]; initial:JsonMap; stopOnFailure:boolean; plan:Plan;}
function realProject(p: unknown):string {
  if(typeof p!=='string' || !path.isAbsolute(p))deny('explicit project directory required');
  try{const normalized=fs.realpathSync(p);if(!fs.statSync(normalized).isDirectory())deny('project directory unavailable');return normalized;}catch{deny('project directory unavailable');}
}
function readOwn(obj:unknown,p:string):unknown {
  const parts=p.replace(/\[(\d+)\]/g,'.$1').split('.');
  let cur=obj;
  for(const k of parts){if(reserved(k) || !cur || typeof cur!=='object')return undefined; const d=Object.getOwnPropertyDescriptor(cur,k);if(!d||!('value' in d))return undefined;cur=d.value;}
  return cur;
}
function checkTemplates(v:unknown):void {
  if(typeof v==='string'){
    for(const m of v.matchAll(/\$\{([^}]+)\}/g)){
      const ref=m[1].split('|')[0].trim();
      if(!/^(vars|steps|run)\./.test(ref)||!safePath(ref))deny('only explicit vars/steps/run templates are supported');
    }
    if(v.replace(/\$\{[^}]+\}/g,'').includes('${'))deny('malformed template');
  } else if(Array.isArray(v))v.forEach(checkTemplates);
  else if(plain(v))Object.values(v).forEach(checkTemplates);
}
function validate(opts:ProviderRunOptions):Validated {
  const project=realProject(opts.project);
  const scenario=map(opts.scenario) as unknown as ProviderScenario;
  keys(scenario,['name','steps','vars','stopOnFailure','description'],['name','steps']);
  if(typeof scenario.name!=='string'||!scenario.name||!Array.isArray(scenario.steps)||scenario.steps.length<1||scenario.steps.length>MAX_STEPS||
    (scenario.stopOnFailure!==undefined&&typeof scenario.stopOnFailure!=='boolean'))deny('invalid scenario');
  const review=map(opts.review) as unknown as ProviderReview;
  keys(review,['version','project','scenarioSha256','runtimeInputs','steps'],['version','project','scenarioSha256','steps']);
  if(review.version!==1 || review.project!==project || review.scenarioSha256!==providerScenarioDigest(scenario))deny('scenario or project changed since approval');
  if(!plain(review.steps) || !plain(opts.providers))deny('explicit reviewed steps and providers required');
  const init=map(scenario.vars??{});
  for(const k of Object.keys(init))if(!word(k))deny('invalid initial variable');
  const runtime=map(opts.runtimeInputs??{});
  const allowed=review.runtimeInputs??[];
  if(!Array.isArray(allowed)||allowed.length>100||allowed.some(k=>!word(k))||new Set(allowed).size!==allowed.length)deny('invalid runtime input declaration');
  if(Object.keys(runtime).some(k=>!allowed.includes(k)))deny('runtime input not reviewed');
  const initial=map({...init,...runtime});
  const previous=new Set<string>(), producer=new Map<string,number>();
  for(const k of Object.keys(initial))producer.set(k,0);
  const steps:ReviewedStep[]=[];
  const dataEdges:Plan['dataEdges']=[];
  for(const [i,def] of scenario.steps.entries()){
    keys(def,['id','provider','tool','with','when','enabled','timeout','continueOnError','name','description'],['id','provider','tool']);
    if(!word(def.id)||previous.has(def.id)||!word(def.provider)||!ALL_TOOLS.includes(def.tool)||
      (def.enabled!==undefined&&typeof def.enabled!=='boolean')||
      (def.continueOnError!==undefined&&typeof def.continueOnError!=='boolean')||
      (def.timeout!==undefined&&(!Number.isInteger(def.timeout)||def.timeout<1||def.timeout>600))||
      (def.when!==undefined&&typeof def.when!=='string')||
      (def.with!==undefined&&!plain(def.with)))deny('invalid or duplicate step');
    if(!Object.hasOwn(review.steps,def.id))deny('step not reviewed');
    const binding=keys(review.steps[def.id],['provider','tool','captures'],['provider','tool']);
    if(binding.provider!==def.provider||binding.tool!==def.tool)deny('provider binding changed');
    const pd=Object.getOwnPropertyDescriptor(opts.providers,def.provider);
    if(!pd||!('value' in pd))deny('provider not installed by caller');
    const provider=keys(pd.value,['version','tool','execute'],['version','tool','execute']) as unknown as TrustedProvider;
    if(provider.version!==1||provider.tool!==def.tool||typeof provider.execute!=='function')deny('provider incompatible');
    const captures=map(binding.captures??{}) as Record<string,string>;
    for(const [k,v] of Object.entries(captures)){if(!word(k)||!safePath(v)||producer.has(k))deny('invalid or duplicate capture mapping');}
    checkTemplates(def.with??{});checkTemplates(def.when??'');
    for(const ref of collectRefs([def.with??{},def.when??''])){
      const parts=ref.split(/[.[]/), src=parts[0]==='steps'?scenario.steps.findIndex(x=>x.id===parts[1])+1:producer.get(parts[1]);
      if(parts[0]==='steps'&&(!previous.has(parts[1])||!Object.hasOwn(review.steps[parts[1]].captures??{},parts[2])))deny('unreviewed or forward step reference');
      if(parts[0]==='vars'&&!producer.has(parts[1]))deny('unreviewed variable reference');
      if(src && src > 0)dataEdges.push({from:'step-'+src,to:'step-'+(i+1),key:'reviewed input'});
    }
    previous.add(def.id);
    for(const k of Object.keys(captures))producer.set(k,i+1);
    steps.push({def,execute:provider.execute,captures});
  }
  if(Object.keys(review.steps).length!==steps.length)deny('extra reviewed step');
  if(!steps.some(s=>s.def.enabled!==false))deny('no runnable provider steps');
  const plan:Plan={scenarioName:'Trusted provider scenario',steps:steps.map((s,i)=>({id:'step-'+(i+1),name:'Provider step '+(i+1),tool:s.def.tool,index:i,enabled:s.def.enabled!==false,outputs:[],inputs:[]})),tools:ALL_TOOLS.map(id=>({id,enabled:steps.some(s=>s.def.tool===id&&s.def.enabled!==false),used:steps.some(s=>s.def.tool===id),source:'run'})),dataEdges,errors:[],warnings:[]};
  return {project,steps,initial,stopOnFailure:scenario.stopOnFailure!==false,plan};
}
/** Validates every step, provider and mapping prior to any callback or side effect. */
export function buildProviderPlan(opts:ProviderRunOptions):Plan{return validate(opts).plan;}

/**
 * Programmatic entry point for owner-approved callbacks. There is no dynamic
 * require/import, shell interpreter, HTTP adapter dispatch or filesystem write.
 * Callback result fields are captured into memory only, via exact review paths.
 */
export async function runWithProviders(opts:ProviderRunOptions):Promise<RunRecord>{
  const v=validate(opts);
  const id='provider-'+randomUUID();
  const startedAt=new Date().toISOString();
  const run:RunRecord={id,scenarioName:v.plan.scenarioName,state:'running',startedAt,trigger:'cli',provenance:{engine:'providers',scenarioSha256:opts.review.scenarioSha256,selectedSteps:v.plan.steps.filter(s=>s.enabled).map(s=>s.id),reviewed:true},plan:v.plan,steps:v.plan.steps.map(s=>({id:s.id,name:s.name,tool:s.tool,status:s.enabled?'pending':'disabled',attempt:0,outputs:{},lines:[]})),context:{vars:{},steps:{}},data:[],log:[]};
  const tctx:TemplateContext={vars:v.initial,steps:Object.create(null),run:{id,startedAt}};
  const emit=()=>{try{opts.onEvent?.(structuredClone(run));}catch{/* observer is not the execution contract */}};
  emit();
  let stop=false, cancelled=false;
  for(const [i,s] of v.steps.entries()){
    const out=run.steps[i];
    const def=s.def;
    if(out.status==='disabled')continue;
    if(opts.signal?.aborted){out.status='cancelled';cancelled=true;continue;}
    if(stop){out.status='skip';out.reason='Prior provider step did not complete successfully';continue;}
    const trace:ResolveTrace={used:[],missing:[]};
    let prepared:JsonMap;
    try{
      if(def.when!==undefined&&!evalCondition(def.when,tctx,trace)){
        if(trace.missing.length)throw new Error();
        out.status='skip';out.reason='Condition not met';continue;
      }
      prepared=map(resolveDeep(def.with??{},tctx,trace));
      if(trace.missing.length)throw new Error();
    }catch{out.status='fail';out.reason='Required reviewed input unavailable';stop=v.stopOnFailure&&!def.continueOnError;emit();continue;}
    out.status='running';out.attempt=1;out.startedAt=new Date().toISOString();emit();
    const ac=new AbortController();
    let timer:ReturnType<typeof setTimeout>|undefined;
    let aborted=false;
    const abort=()=>{aborted=true;ac.abort();};
    if(opts.signal?.aborted)abort();
    else opts.signal?.addEventListener('abort',abort,{once:true});
    const timeLimit=def.timeout??60;
    const interrupted=new Promise<never>((_,reject)=>{
      const onAbort=()=>reject(new Error('provider interrupted'));
      if(ac.signal.aborted)onAbort();else ac.signal.addEventListener('abort',onAbort,{once:true});
      timer=setTimeout(abort,timeLimit*1000);
    });
    let captured:JsonMap=Object.create(null);
    try{
      const result=await Promise.race([Promise.resolve().then(()=>{if(ac.signal.aborted)throw new Error();return s.execute({project:v.project,stepId:def.id,inputs:prepared,signal:ac.signal});}),interrupted]);
      if(aborted)throw new Error();
      const envelope=keys(result,['pass','capture'],['pass']);
      if(typeof envelope.pass!=='boolean')throw new Error();
      if(!envelope.pass){out.status='fail';out.reason='Provider reported failure';}
      else{
        const raw=Object.keys(s.captures).length?json(envelope.capture):undefined;
        for(const [name,selector] of Object.entries(s.captures)){
          const value=readOwn(raw,selector);
          if(value===undefined||value===null)throw new Error();
          captured[name]=json(value);
        }
        // Validate size of current data and enforce atomic mapping before commit.
        map({...tctx.vars,...captured});
        map({...tctx.steps,[def.id]:captured});
        for(const [name,value] of Object.entries(captured))tctx.vars[name]=value;
        tctx.steps[def.id]=captured;
        out.status='pass';out.summary='Provider passed';
      }
    }catch{
      if(opts.signal?.aborted){cancelled=true;out.status='cancelled';out.reason='Provider aborted; completion not confirmed';}
      else{out.status='fail';out.reason=aborted?'Provider timeout; completion not confirmed':'Provider execution or reviewed capture failed';}
    }finally{
      if(timer)clearTimeout(timer);
      opts.signal?.removeEventListener('abort',abort);
      out.endedAt=new Date().toISOString();out.durationMs=Date.parse(out.endedAt)-Date.parse(out.startedAt);
      captured=Object.create(null);
    }
    if(out.status!=='pass')stop=aborted||cancelled||(v.stopOnFailure&&!def.continueOnError);
    emit();
  }
  run.state=cancelled||opts.signal?.aborted?'cancelled':run.steps.some(s=>s.status==='fail')||!run.steps.some(s=>s.status==='pass')?'fail':'pass';
  run.endedAt=new Date().toISOString();
  // The public record has always been detached from the private data.
  Object.keys(tctx.vars).forEach(k=>delete tctx.vars[k]);Object.keys(tctx.steps).forEach(k=>delete tctx.steps[k]);
  emit();
  return run;
}
