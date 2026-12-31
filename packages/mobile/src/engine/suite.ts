import pathUtil from "node:path";
import {randomUUID,createHash} from 'node:crypto';
import {loadSuite,resolveSuiteFlow,loadCatalog,loadFlow} from '../schema/load';
import {FLOWS,suitePath} from '../paths';
import {environment,profile} from '../data/resolve';
import {businessData,datasetValues} from '../data/datasets';
import {runFlow,RunOptions} from './run';
import {Vars,Profile,Catalog,Suite,selectionId,selectedSuiteCaseIds,suiteCaseId} from '../schema/model';
import {Report,Summary,Status,engineProvenance} from '../reports/report';
import {prepare} from './prepare';
import {matrixResources} from '../session/lease';
import {AppiumServerError} from '../platform/appium-server';
import type {AccountDependencies} from '../auth/user-catalog';
import {MobileProvider,providerState,resolveProviderDataset,resolveProviderAccount,resolveProviderAuth,assertProviderTarget,profileBinding,assertReviewedProvider} from '../provider';
import {ProgressSink,createProgressPlan,emitProgress,progressResult,now,terminalProgress} from './progress';
export interface SuiteOptions {provider?:MobileProvider;selectedUser?:string;selectedCaseIds?:string[];expectedSuiteFingerprint?:string;caseEvidence?:boolean;onProgress?:ProgressSink;device?:string;devices?:string[];env?:string;dataset?:string;data?:Vars;signal?:AbortSignal;onEvent?:(s:string)=>void;onSession?:(device:string,active:boolean,tag?:string)=>void;runId?:string;parallelLimit?:number;withServers?:(profiles:Profile[],run:()=>Promise<void>)=>Promise<void>}
interface SuiteDependencies {profile:(name:string)=>Profile;environment:(name?:string)=>Vars;catalog:()=>Catalog;dataset?:typeof datasetValues;authProfile?:(name:string)=>Vars;accountCatalog?:AccountDependencies['catalog'];run:(opts:RunOptions)=>Promise<Summary>}
type SuiteJob=RunOptions&{phase?:'setup'|'teardown';prepared:ReturnType<typeof prepare>};
const defaults:SuiteDependencies={profile,environment,catalog:loadCatalog,run:runFlow};
export function suiteSelection(suite:Suite,opts:SuiteOptions={}){
  if(opts.selectedUser&&!suite.config.account)throw new Error('User selection requires a catalog-scoped suite');
  if(suite.config.environment&&opts.env&&suite.config.environment!==opts.env)throw new Error('Suite environment mismatch');
  if(opts.device&&opts.devices)throw new Error('Choose one device or a selected matrix');
  const devices=opts.device?[opts.device]:opts.devices??suite.config.devices;
  if(!devices.length||new Set(devices).size!==devices.length||devices.some(d=>!suite.config.devices.includes(d)))throw new Error('Device is not assigned to this suite or selected more than once');
  const env=suite.config.environment??opts.env;
  const dataset=opts.dataset??suite.config.dataset;
  if(env)selectionId.parse(env);if(dataset)selectionId.parse(dataset);
  if((dataset||suite.config.datasets)&&!env)throw new Error('Suite dataset requires environment');
  if(suite.config.datasets&&(!dataset||!suite.config.datasets.includes(dataset)))throw new Error('Select a dataset allowed by this suite');
  return {env,dataset,devices};
}
export interface SuiteCaseDescriptor {id:string;flowId?:string;name:string;file?:string;group:string;enabled:boolean;disabledReason?:string;manualNo?:number;manualType?:string;manualRow?:number}
function suiteEntries(file:string,suite:Suite){
  const path=suitePath(file),items=suite.groups.flatMap(group=>group.flows.map(item=>{
    const target=resolveSuiteFlow(path,item.file),header=loadFlow(target).header;
    return {group:group.name,item,target,header};
  }));
  const counts=new Map<string,number>();for(const x of items)counts.set(x.header.id,(counts.get(x.header.id)??0)+1);
  const occurrences=new Map<string,number>(),seen=new Set<string>();
  return items.map(x=>{
    // Existing suites can repeat the same flow with different data. Never select by row index alone.
    const signature=createHash('sha256').update(JSON.stringify([x.group,x.item.file,x.item.dataset,x.item.data])).digest('hex').slice(0,20);
    const occurrence=(occurrences.get(signature)??0)+1;occurrences.set(signature,occurrence);
    const id=x.item.id??(counts.get(x.header.id)===1&&suiteCaseId.safeParse(x.header.id).success?x.header.id:`case-${signature}-${occurrence}`);
    if(seen.has(id))throw new Error('Duplicate suite case ID');seen.add(id);
    const enabled=suite.active&&x.item.enabled!==false;
    const descriptor:SuiteCaseDescriptor={id,flowId:x.header.id,name:x.header.name,file:pathUtil.relative(FLOWS,x.target).split(pathUtil.sep).join('/'),group:x.group,enabled,disabledReason:enabled?undefined:x.item.disabledReason??(!suite.active?'Suite inactive; pending device verification':'Case disabled'),manualNo:x.header.manual?.caseNo,manualRow:x.header.manual?.row,manualType:x.item.manualType};
    return {...x,descriptor};
  });
}
export function suiteCaseDescriptors(file:string,suite=loadSuite(file)):SuiteCaseDescriptor[]{
  const entries=suiteEntries(file,suite).map(x=>x.descriptor),seen=new Set(entries.map(x=>x.id));
  for(const x of suite.manualPlan?.excluded??[]){const id=`manual-${x.caseNo}`;if(seen.has(id))throw new Error('Duplicate manual case ID');entries.push({id,name:`Manual TC${String(x.caseNo).padStart(2,'0')}`,group:'Manual / not in automated scope',enabled:false,disabledReason:x.reason,manualNo:x.caseNo,manualRow:x.row,manualType:x.manualType});}
  return entries;
}
// Resolve and validate the entire matrix before any driver session starts.
export function prepareSuite(file:string,opts:SuiteOptions={},deps:SuiteDependencies=defaults){
  const owner=providerState(opts.provider);if(owner&&deps.run===runFlow)assertReviewedProvider(opts.provider);const path=suitePath(file),suite=loadSuite(path,opts.provider);
  const {env,dataset,devices:selected}=suiteSelection(suite,opts);
  if(owner?.reviewTarget&&suite.config.account&&(!suite.lifecycle||!owner.lifecycle.verifyAuthenticated||!owner.lifecycle.verifyLoggedOut))throw new Error('Account-bound reviewed suite requires verified login and logout lifecycle');
  const entries=suiteEntries(path,suite);
  // Inactive suites can be validated offline by existing CLI/tests, but never executed.
  const enabled=entries.filter(x=>x.item.enabled!==false);
  const explicit=opts.selectedCaseIds===undefined?undefined:selectedSuiteCaseIds.parse(opts.selectedCaseIds);
  if(explicit&&(!suite.active||explicit.some(id=>!enabled.some(x=>x.descriptor.id===id))))throw new Error('Unknown or disabled suite case selection');
  const chosen=enabled.filter(x=>!explicit||explicit.includes(x.descriptor.id));
  if(!chosen.length)throw new Error('Select at least one enabled suite case');
  const selectedCaseIds=chosen.map(x=>x.descriptor.id);
  const selectedProfiles=selected.map(device=>{const p=deps.profile(device);assertProviderTarget(opts.provider,device,p,env);return {device,p};});
  matrixResources(selectedProfiles.map(x=>x.p));
  const catalog=deps.catalog(),base=deps.environment(env);
  const getDataset=owner?.resolveDataset?(environment:string|undefined,id:string)=>resolveProviderDataset(opts.provider!,environment,id):deps.dataset??datasetValues;
  const data=new Map<string,Vars>();
  const choose=(id:string|undefined)=>{if(!id)return {};if(!data.has(id))data.set(id,businessData(base,getDataset(env,id)));return data.get(id)!;};
  choose(dataset);
  const runData=businessData(base,opts.data);
  // Bind exactly the selected dataset(s) to the selected catalog user before any profile/device acquisition.
  for(const x of chosen)choose(x.item.dataset??dataset);
  if((suite.config.account||suite.lifecycle?.authProfile)&&!env)throw new Error('Project authentication requires an environment');
  const selectedAccount=suite.config.account?resolveProviderAccount(opts.provider!,{
    environment:env!,account:suite.config.account,requestedUser:opts.selectedUser,authProfile:suite.lifecycle?.authProfile,
    datasets:[...data].map(([id,values])=>({id,values}))
  }):undefined;
  const profileAuth=suite.lifecycle?.authProfile&&owner?.resolveAuthProfile?resolveProviderAuth(opts.provider!,{environment:env!,authProfile:suite.lifecycle.authProfile,accountId:selectedAccount?.id}):undefined;
  const overlap=(left:Vars|undefined,right:Vars|undefined)=>Object.keys(left??{}).some(key=>Object.hasOwn(right??{},key));
  if(overlap(selectedAccount?.values,profileAuth))throw new Error('Conflicting account and authentication provider values');
  const auth={...selectedAccount?.values,...profileAuth};
  if(owner){
    if(overlap(auth,base)||overlap(auth,runData)||[...data.values()].some(v=>overlap(auth,v)||overlap(runData,v)))throw new Error('Provider-bound data cannot be overridden');
    for(const {item} of chosen){const values=choose(item.dataset??dataset);if(overlap(item.data,auth)||overlap(item.data,values))throw new Error('Provider-bound data cannot be overridden');}
  }

  function applyBoundaries(jobs:SuiteJob[]):SuiteJob[]{
    if(owner)for(let i=0;i<jobs.length;i++){
      const job=jobs[i];
      job.providerBoundary={restartBefore:i===0,stopAfter:i===jobs.length-1,stopOnFailure:job.phase==='setup'||(suite.config.failFast&&!job.phase&&!suite.lifecycle)||i===jobs.length-1};
    }
    return jobs;
  }
  const jobs=selectedProfiles.map(({device,p}):SuiteJob[]=>{
    const suiteSession=suite.lifecycle?.authProfile?{authProfile:suite.lifecycle.authProfile,credentialSubmitted:false,established:false}:undefined;
    const cases:SuiteJob[]=chosen.map(({group,item,target:file})=>{
      const selectedDataset=item.dataset??dataset;
      const values={...base,...choose(selectedDataset),...businessData(base,item.data),...runData,...auth};
      const prepared=prepare(file,p,values,catalog,true,opts.provider);
      if(selectedDataset||owner){prepared.sensitive=true;prepared.allowEvidence=false;}
      return {provider:opts.provider,file,device,profile:p,values,catalog,prepared,environment:env,dataset:selectedDataset,group,suiteSession};
    });
    if(!suite.lifecycle)return applyBoundaries(cases);
    const hook=(phase:'setup'|'teardown'):SuiteJob=>{
      const file=resolveSuiteFlow(path,suite.lifecycle![phase].file),values={...base,...choose(dataset),...runData,...auth};
      const prepared=prepare(file,p,values,catalog,true,opts.provider);if(dataset||owner){prepared.sensitive=true;prepared.allowEvidence=false;}
      return {provider:opts.provider,file,device,profile:p,values,catalog,prepared,environment:env,dataset,group:phase==='setup'?'Suite setup':'Suite teardown',phase,suiteSession};
    };
    return applyBoundaries([hook('setup'),...cases,hook('teardown')]);
  });
  const fingerprint=createHash('sha256').update(JSON.stringify([suite.config,suite.lifecycle,selectedAccount?.id,selectedAccount?.bindingFingerprint,owner?selectedProfiles.map(({device,p})=>[device,profileBinding(p)]):undefined,owner?[...data]:undefined,chosen.map(x=>[x.descriptor.id,x.group,x.item]),jobs.map(j=>j.map(x=>[x.prepared.id,x.prepared.sourceHash,x.dataset,x.phase]))])).digest('hex');
  if(opts.expectedSuiteFingerprint&&opts.expectedSuiteFingerprint!==fingerprint)throw new Error('Suite plan changed after submission; select cases again');
  return {suite,jobs,environment:env,dataset,selectedCaseIds,selectedUser:selectedAccount?.id,fingerprint};
}
export function suiteProgressPlan(jobs:SuiteJob[][]){return jobs.flatMap((job,deviceIndex)=>job.map((flow,flowIndex)=>createProgressPlan({device:flow.device,platform:flow.profile.platform,key:`${deviceIndex+1}.${flowIndex+1}`,ordinal:flowIndex+1,total:job.length,prepared:flow.prepared,group:flow.group,phase:flow.phase})));}
export async function runSuite(file:string,opts:SuiteOptions={},deps:SuiteDependencies=defaults){
  providerState(opts.provider);const path=suitePath(file),suite=loadSuite(path,opts.provider);
  if(!suite.active)throw new Error('Suite inactive; validate on real devices before enabling');
  const aggregate:Summary={runId:opts.runId??randomUUID(),engine:engineProvenance(!!opts.provider),name:suite.name,manualPlan:suite.manualPlan,flowId:'suite',device:opts.device??'matrix',status:'running',startedAt:new Date().toISOString(),sourceHash:'',steps:[]};
  const report=new Report(aggregate);const summaries:Summary[]=[];const matrix=new Map<string,Summary>();
  let planned=0,halted=false,index=0;
  const emit=(message:string)=>{report.event({line:message});opts.onEvent?.(message);};
  const progress=(event:Parameters<ProgressSink>[0])=>emitProgress(opts.onProgress,event);
  try{
    const prepared=prepareSuite(path,opts,deps),{jobs}=prepared;aggregate.environment=prepared.environment;aggregate.dataset=prepared.dataset;aggregate.selection={selectedCaseIds:prepared.selectedCaseIds,selectedUser:prepared.selectedUser,devices:jobs.map(j=>j[0].device),role:suite.config.account?.role,core:suite.config.account?.core};planned=jobs.reduce((n,j)=>n+j.length,0);
    progress({kind:'plan',cases:suiteProgressPlan(jobs)});
    const indexed=jobs.map((job,deviceIndex)=>job.map((flow,flowIndex)=>({flow,deviceIndex,flowIndex})));
    const finished:Array<{deviceIndex:number;flowIndex:number;result:Summary}>=[];
    for(const item of indexed.flat()){const t=new Date().toISOString();matrix.set(item.deviceIndex+':'+item.flowIndex,{runId:randomUUID(),suiteRunId:aggregate.runId,phase:item.flow.phase,suiteCaseKey:((item.deviceIndex+1)+'.'+(item.flowIndex+1)),name:item.flow.prepared.name,manual:item.flow.prepared.manual,flowId:item.flow.prepared.id,device:item.flow.device,platform:item.flow.profile.platform,environment:item.flow.environment,dataset:item.flow.dataset,group:item.flow.group,plannedSteps:item.flow.prepared.steps.length,failureCategory:'cancelled',status:'cancelled',startedAt:t,endedAt:t,sourceHash:'',steps:[]});}
    type Indexed=typeof indexed[number][number];
    async function runItem(item:Indexed):Promise<Summary>{
      let result:Summary;
      const progressKey=`${item.deviceIndex+1}.${item.flowIndex+1}`;progress({kind:'case-start',key:progressKey,at:now()});
      try{result=await deps.run({...item.flow,runId:matrix.get(item.deviceIndex+':'+item.flowIndex)!.runId,suiteRunId:aggregate.runId,suiteCaseKey:progressKey,caseEvidence:!item.flow.phase&&opts.caseEvidence,progressKey,onProgress:opts.onProgress,signal:opts.signal,onSession:(active,tag)=>opts.onSession?.(item.flow.device,active,tag),onEvent:msg=>emit('['+(item.deviceIndex+1)+'.'+(item.flowIndex+1)+'] '+msg)});}
      catch{result={runId:randomUUID(),name:item.flow.prepared.name,manual:item.flow.prepared.manual,flowId:item.flow.prepared.id,device:item.flow.device,group:item.flow.group,platform:item.flow.profile.platform,environment:item.flow.environment,dataset:item.flow.dataset,failureCategory:'execution',status:'error',startedAt:new Date().toISOString(),sourceHash:'',steps:[],error:'Flow infrastructure error'};}
      result.phase=item.flow.phase;result.suiteRunId=aggregate.runId;result.suiteCaseKey=progressKey;result.manual??=item.flow.prepared.manual;result.group??=item.flow.group;result.plannedSteps??=item.flow.prepared.steps.length;
      finished.push({...item,result});matrix.set(item.deviceIndex+':'+item.flowIndex,result);progress(progressResult(progressKey,result));
      return result;
    }
    async function worker(){
      while(index<indexed.length&&!halted&&!opts.signal?.aborted){
        const job=indexed[index++],setup=job.find(i=>i.flow.phase==='setup'),teardown=job.find(i=>i.flow.phase==='teardown');
        let setupPassed=!setup,laneUncertain=false;
        try{
          if(setup){const result=await runItem(setup);laneUncertain=result.sessionLifecycle?.uncertain===true||result.sessionLifecycle?.appRestarted===false;setupPassed=result.status==='passed'&&!laneUncertain;if(!setupPassed){if(suite.config.failFast)halted=true;continue;}}
          for(const item of job){
            if(item.flow.phase)continue;
            if(halted||opts.signal?.aborted)break;
            const result=await runItem(item);
            if(result.sessionLifecycle?.uncertain||result.sessionLifecycle?.appRestarted===false){laneUncertain=true;if(suite.config.failFast)halted=true;break;}
            if(suite.config.failFast&&result.status!=='passed'){halted=true;break;}
          }
        }finally{
          // Logout only after successful setup for this exact device/account; assertion failures do not suppress cleanup.
          // Explicit cancellation/failed setup must never launch new UI actions.
          if(teardown&&setupPassed&&!laneUncertain&&!opts.signal?.aborted){const result=await runItem(teardown);if(suite.config.failFast&&result.status!=='passed')halted=true;}
        }
      }
    }
    const execute=async()=>{
      await Promise.all(Array.from({length:Math.min(indexed.length,suite.config.maxParallel,opts.parallelLimit??Infinity)},()=>worker()));
      finished.sort((a,b)=>a.deviceIndex-b.deviceIndex||a.flowIndex-b.flowIndex);
      summaries.push(...finished.map(i=>i.result));
      aggregate.status=opts.signal?.aborted?'cancelled':summaries.some(s=>s.status==='error')?'error':summaries.some(s=>s.status==='failed')?'failed':summaries.some(s=>s.status==='cancelled')?'cancelled':summaries.length===planned?'passed':'error';
      if(aggregate.status==='error'&&summaries.some(s=>s.failureCategory==='unavailable')&&summaries.filter(s=>s.status==='error').every(s=>s.failureCategory==='unavailable')){aggregate.failureCategory='unavailable';aggregate.error='One or more business scenarios were blocked by unavailable preconditions; review case details';}
      aggregate.steps=finished.map(({deviceIndex,flowIndex,result:s})=>({id:`${deviceIndex+1}.${flowIndex+1}`,command:s.flowId,status:s.status as 'passed'|'failed'|'error'|'cancelled',durationMs:s.endedAt?Date.parse(s.endedAt)-Date.parse(s.startedAt):0,error:s.error,failureCategory:s.failureCategory}));
    };
    for(const job of jobs)assertProviderTarget(opts.provider,job[0].device,job[0].profile,job[0].environment);
    if(opts.withServers)await opts.withServers(jobs.map(job=>job[0].profile),execute);else await execute();
  }catch(error){
    aggregate.status=error instanceof AppiumServerError?'error':opts.signal?.aborted?'cancelled':'error';
    aggregate.failureCategory=opts.signal?.aborted?'cancelled':error instanceof AppiumServerError?'execution':'configuration';
    aggregate.error=error instanceof AppiumServerError?error.message:opts.signal?.aborted?'Run cancelled':'Suite preflight failed; check every selected device, port, flow and environment';
    emit(aggregate.error);
  }
  finally{progress({kind:'finish',status:terminalProgress(aggregate.status),at:now()});aggregate.matrix={planned,completed:summaries.length,notRun:Math.max(0,planned-summaries.length)};const finishedIds=new Set(summaries.map(s=>s.runId));aggregate.suiteChildren=[...matrix.values()].map(s=>({key:s.suiteCaseKey!,runId:s.runId,device:s.device,flowId:s.flowId,status:s.status,completed:finishedIds.has(s.runId),...(s.group==='Suite setup'?{phase:'setup' as const}:s.group==='Suite teardown'?{phase:'teardown' as const}:{})}));report.finish([...matrix.values()]);}
  return {runId:aggregate.runId,engine:aggregate.engine,name:suite.name,environment:aggregate.environment,dataset:aggregate.dataset,selection:aggregate.selection,status:aggregate.status as Status,reportHtmlPath:aggregate.reportHtmlPath,allureReportPath:aggregate.allureReportPath,planned,completed:summaries.length,notRun:Math.max(0,planned-summaries.length),suiteChildren:aggregate.suiteChildren,summaries,error:aggregate.error};
}
