/** Shared CLI/Studio entrypoint for validated native and owner-registered provider runs. */
import {buildPlan,selectPlan,startRun,saveRun,RunOptions,RunDependencies,RunHandle,makeRunId} from './engine';
import {buildProviderPlan,runWithProviders,ProviderScenario,ProviderRunOptions} from './providers';
import {reviewedEntry,checkReviewedNative,validateReviewedOverrides,registeredProviders} from './reviewed';
import {MASTER_DIR} from './tools';
import type {Plan,RunRecord} from './types';
export function prepareExecution(opts:Omit<RunOptions,'emit'>):{plan:Plan;provider?:ProviderRunOptions;digest?:string}{
  const pinned=reviewedEntry(opts.scenarioFile,opts.scenario);
  if(pinned?.entry.providerReview){
    const scenario=opts.scenario as unknown as ProviderScenario;
    const provider={project:MASTER_DIR,scenario,review:pinned.entry.providerReview,providers:registeredProviders()};
    const plan=buildProviderPlan(provider);
    // Provider graph captures are reviewed as a whole: no partial graph selection.
    validateReviewedOverrides(opts.only,opts.toolOverrides,opts.varOverrides,pinned.entry,scenario.steps.filter(s=>s.enabled!==false).map(s=>s.id));
    if(opts.only!==undefined&&opts.only.length!==scenario.steps.filter(s=>s.enabled!==false).length)throw Error('Provider graph requires all enabled steps');
    return {plan,provider,digest:pinned.sha256};
  }
  const digest=checkReviewedNative(opts.scenarioFile,opts.scenario,opts.only,opts.toolOverrides,opts.varOverrides);
  const plan=selectPlan(buildPlan(opts.scenario,opts.toolOverrides),opts.only);
  if(digest&&plan.steps.some(s=>s.disabledReason?.includes('(global)')&&(!opts.only||opts.only.includes(s.id))))throw Error('Reviewed tool disabled in local settings');
  if(plan.errors.length)throw Error(plan.errors.join('; '));
  return {plan,digest};
}
export function executeMasterRun(opts:RunOptions,deps?:RunDependencies):RunHandle{
  const prepared=prepareExecution(opts);
  if(!prepared.provider)return startRun(opts,deps);
  if(deps)throw Error('Provider overrides are not supported');
  const controller=new AbortController();
  const id=opts.id??makeRunId(), startedAt=new Date().toISOString();
  const plan=prepared.plan;
  const run:RunRecord={id,scenarioName:plan.scenarioName,scenarioFile:opts.scenarioFile,startedAt,queuedAt:opts.queuedAt,trigger:opts.trigger,state:'running',plan,steps:plan.steps.map(s=>({id:s.id,name:s.name,tool:s.tool,status:s.enabled?'pending':'disabled',attempt:0,outputs:{},lines:[]})),context:{vars:{},steps:{}},data:[],log:[],provenance:{engine:'providers',scenarioSha256:prepared.digest!,selectedSteps:plan.steps.filter(s=>s.enabled).map(s=>s.id),reviewed:true}};
  const update=(snapshot:RunRecord)=>{
    run.steps=snapshot.steps;run.state=snapshot.state==='pass'&&plan.steps.some((s,i)=>s.enabled&&snapshot.steps[i].status!=='pass')?'fail':snapshot.state;run.endedAt=snapshot.endedAt;
    opts.emit({type:'snapshot',run:structuredClone(run)});
  };
  const done=runWithProviders({...prepared.provider,signal:controller.signal,onEvent:update}).then(snapshot=>{
    update(snapshot);
    // Strict graph must complete every enabled step, not just one.
    if(run.state==='pass'&&plan.steps.some((s,i)=>s.enabled&&run.steps[i].status!=='pass'))run.state='fail';
    saveRun(run);
    return run;
  },()=>{
    run.state='fail';run.endedAt=new Date().toISOString();
    for(const step of run.steps)if(step.status==='pending'||step.status==='running')step.status='fail';
    saveRun(run);return run;
  });
  return {run,done,cancel:()=>controller.abort()};
}
