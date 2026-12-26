import {z} from 'zod/v3';
import {isDeepStrictEqual} from 'node:util';
import {Catalog,Header,Profile,Step,header} from '../schema/model';
import {parseFlow} from '../schema/load';
import {stageAiDraft} from '../mcp/review';
import {isStaticAiSelector} from '../selectors/resolve';

const id=z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,79}$/);
const label=z.string().min(1).max(160).refine(s=>!/[\x00-\x1f]|\$\{|https?:\/\//i.test(s));
const refs=z.array(id).min(1).max(64);
export const policySchema=z.object({
  version:z.literal(1),
  screens:z.array(z.object({id,refs,actions:z.array(z.object({id,ref:id,to:id,description:label}).strict()).max(12)}).strict()).min(1).max(20),
  goals:z.array(z.object({id,screen:id,ref:id,description:label}).strict()).min(1).max(12)
}).strict();
export type Policy=z.infer<typeof policySchema>;
export type Choice={id:string;description:string};
export type NavigationHint={id:string;destination:string;remainingTaps:number};
export type RoutingMode='adaptive'|'goal-reachable';
export type Decision={request:string;goal?:string;screen?:string;visibleRefs?:string[];choices:Choice[];navigation?:{targetScreen:string;actions:NavigationHint[]}};
export type Planner=(decision:Decision,signal:AbortSignal)=>Promise<unknown>;
export interface Recording {
  inspect():Promise<unknown>;
  action(step:Step):Promise<unknown>;
  draft(metadata:Header):Promise<string>;
  close():Promise<void>;
}
export type DenialReason='policy-denied'|'request-denied'|'model-refused'|'invalid-decision';
export class AuthoringDenied extends Error {
  constructor(readonly reason:DenialReason){super('AI authoring '+reason);this.name='AuthoringDenied';}
}
const deny=(reason:DenialReason='policy-denied')=>new AuthoringDenied(reason);
const unique=(values:string[])=>new Set(values).size===values.length;
const signature=(values:string[])=>JSON.stringify([...values].sort());
export function validatePolicy(raw:unknown):Policy {
  const p=policySchema.parse(raw);
  if(!unique(p.screens.map(s=>s.id))||!unique(p.screens.map(s=>signature(s.refs)))||
    !unique(p.goals.map(g=>g.id))||p.goals.some(g=>g.id==='refuse'))throw deny();
  for(const s of p.screens){
    if(!unique(s.refs)||!unique(s.actions.map(a=>a.id)))throw deny();
    for(const a of s.actions)if(a.id==='refuse'||a.id==='finish'||!s.refs.includes(a.ref)||!p.screens.some(t=>t.id===a.to)||a.to===s.id)throw deny();
  }
  for(const g of p.goals)if(!p.screens.some(s=>s.id===g.screen&&s.refs.includes(g.ref)))throw deny();
  return p;
}
export function validateCatalog(p:Policy,catalog:Catalog,profile:Profile):Catalog{
  // Review the explicit policy reference set, not every human-authored migration locator.
  const reviewed=new Set(p.screens.flatMap(s=>s.refs));
  if(reviewed.size>64)throw deny();
  const locators=new Set<string>(),scoped:Catalog=Object.create(null);
  for(const ref of reviewed){
    if(!Object.hasOwn(catalog,ref)||/^legacy[._]/i.test(ref))throw deny();
    const entry=catalog[ref],selector=entry[profile.platform]??entry.common;
    if(!isStaticAiSelector(selector))throw deny();
    const key=JSON.stringify(selector);if(locators.has(key))throw deny();locators.add(key);
    scoped[ref]=entry;
  }
  return scoped;
}
export function validateRequest(request:string){
  // Operator must supply synthetic-only intent. This guard is not a PII detector.
  if(typeof request!=='string'||!request.trim()||request.length>600||/[\x00-\x1f]|\$\{|https?:\/\/|\b(?:password|secret|token|credential|api[_ -]?key|otp|pin)\b|mật khẩu|mã pin|[\w.+-]+@[\w.-]+\.[a-z]{2,}/iu.test(request))throw deny('request-denied');
  return request.trim();
}
async function choose(planner:Planner,d:Decision,signal:AbortSignal){
  signal.throwIfAborted();
  const r=z.object({choice:id}).strict().safeParse(await planner(d,signal));
  signal.throwIfAborted();
  if(!r.success||!d.choices.some(c=>c.id===r.data.choice))throw deny('invalid-decision');
  if(r.data.choice==='refuse')throw deny('model-refused');
  return r.data.choice;
}
// Calculate reachability only from the independently reviewed graph. Exclude visited
// screens and reserve a step for the terminal assertion. No model-generated edges.
export function reachableActions(p:Policy,current:Policy['screens'][number],target:string,visited:ReadonlySet<string>,budget:number):NavigationHint[]{
  const blocked=new Set([...visited,current.id]);
  const distance=(start:string):number|undefined=>{
    if(blocked.has(start))return undefined;
    const queue=[{screen:start,taps:0}],seen=new Set(blocked);
    seen.add(start);
    for(let i=0;i<queue.length;i++){
      const next=queue[i];
      if(next.screen===target)return next.taps;
      for(const edge of p.screens.find(s=>s.id===next.screen)?.actions??[]){
        if(!seen.has(edge.to)){seen.add(edge.to);queue.push({screen:edge.to,taps:next.taps+1});}
      }
    }
    return undefined;
  };
  return current.actions.flatMap(a=>{
    const remainingTaps=distance(a.to);
    return remainingTaps!==undefined&&remainingTaps+2<=budget?[{id:a.id,destination:a.to,remainingTaps}]:[];
  });
}
export async function author(opts:{request:string;policy:unknown;planner:Planner;open:(signal:AbortSignal)=>Promise<Recording>;file:string;signal?:AbortSignal;stage?:typeof stageAiDraft;routing?:RoutingMode}){
  const p=validatePolicy(opts.policy),request=validateRequest(opts.request);
  if(opts.routing!==undefined&&opts.routing!=='adaptive'&&opts.routing!=='goal-reachable')throw deny();
  if(!/^[A-Za-z0-9][A-Za-z0-9._-]{0,100}\.ya?ml$/.test(opts.file)||/\.draft\.ya?ml$/i.test(opts.file))throw deny();
  const signal=AbortSignal.any([AbortSignal.timeout(180000),...(opts.signal?[opts.signal]:[])]);
  const refusal={id:'refuse',description:'Cannot safely satisfy request'};
  const goalId=await choose(opts.planner,{request,choices:[...p.goals.map(({id,description})=>({id,description})),refusal]},signal);
  const goal=p.goals.find(g=>g.id===goalId)!;
  const metadata=header.parse({version:1,id:'AI-'+opts.file.replace(/\.ya?ml$/i,''),name:'Reviewed AI navigation draft',config:{onFailure:'none'}});
  const steps:Step[]=[];const visited=new Set<string>();const screens:string[]=[];
  signal.throwIfAborted();
  const recording=await opts.open(signal);
  let yaml:string|undefined;
  try{
    let expected:string|undefined;
    for(let i=0;i<10;i++){
      signal.throwIfAborted();
      const observed=z.object({visibleRefs:refs}).strict().safeParse(await recording.inspect());
      if(!observed.success||!unique(observed.data.visibleRefs))throw deny();
      const current=p.screens.find(s=>signature(s.refs)===signature(observed.data.visibleRefs));
      if(!current||(expected&&current.id!==expected)||visited.has(current.id))throw deny();
      screens.push(current.id);visited.add(current.id);
      // The independently verified terminal screen triggers a mandatory assertion.
      // The model chooses the goal and every navigation action, never the pass verdict.
      const reached=current.id===goal.screen;
      const hints=opts.routing==='goal-reachable'&&!reached?reachableActions(p,current,goal.screen,visited,10-i):undefined;
      const choices:Choice[]=current.actions.filter(a=>!visited.has(a.to)&&(!hints||hints.some(h=>h.id===a.id))).map(({id,description})=>({id,description}));
      if(!reached&&!choices.length)throw deny();
      const selected=reached?undefined:await choose(opts.planner,{request,goal:goal.description,screen:current.id,visibleRefs:[...current.refs].sort(),choices:[...choices,refusal],...(hints?{navigation:{targetScreen:goal.screen,actions:hints}}:{})},signal);
      const action=selected===undefined?undefined:current.actions.find(a=>a.id===selected)!;
      // Re-observe after inference to reject stale screens before any action.
      const fresh=z.object({visibleRefs:refs}).strict().safeParse(await recording.inspect());
      signal.throwIfAborted();
      if(!fresh.success||signature(fresh.data.visibleRefs)!==signature(current.refs))throw deny();
      const step:Step=action?{tapOn:{ref:action.ref}}:{assertVisible:{ref:goal.ref}};
      const receipt=await recording.action(step);steps.push(step);
      if(!isDeepStrictEqual(receipt,{steps:steps.length}))throw deny();
      signal.throwIfAborted();
      if(!action){
        yaml=await recording.draft(metadata);
        const parsed=parseFlow(yaml);
        if(!isDeepStrictEqual(parsed,{header:metadata,steps}))throw deny();
        break;
      }
      expected=action.to;
    }
    if(!yaml)throw deny();
  }finally{await recording.close();}
  signal.throwIfAborted();
  (opts.stage??stageAiDraft)(opts.file,yaml);
  return {staged:true,file:opts.file,steps:steps.length,screens};
}
