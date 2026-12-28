import {randomUUID} from 'node:crypto';
import {Profile,Catalog,Vars} from '../schema/model';
import {appiumFactory} from '../platform/appium';
import {DriverFactory,DriverFacade} from '../session/driver';
import {acquire,Lease} from '../session/lease';
import {prepare,PreparedRun} from './prepare';
import {Report,Summary,Status,FailureCategory} from '../reports/report';
import {CaseEvidence,caseMediaPolicy,MAX_VIDEO_SECONDS} from '../reports/case-evidence';
import {AssertionFailure,PreconditionUnavailable,Cancelled,Timeout,check} from './errors';
import {execute,SuiteSessionContext} from '../commands/registry';
import {ProgressSink,createProgressPlan,emitProgress,progressResult,now,terminalProgress} from './progress';
import {safeStepNotice,safeStepFailure,commandNotice} from './step-diagnostics';
export interface RunOptions {suiteRunId?:string;suiteCaseKey?:string;caseEvidence?:boolean;progressKey?:string;onProgress?:ProgressSink;suiteSession?:SuiteSessionContext;file:string;device:string;environment?:string;dataset?:string;group?:string;profile:Profile;values:Vars;catalog:Catalog;signal?:AbortSignal;factory?:DriverFactory;lease?:()=>Lease;runId?:string;prepared?:PreparedRun;onEvent?:(line:string)=>void;onSession?:(active:boolean,tag?:string)=>void;beforeStep?:(id:string,command:string,signal:AbortSignal)=>Promise<void>;}
export function safeError(e:unknown):string{
  if(e instanceof AssertionFailure||e instanceof PreconditionUnavailable||e instanceof Cancelled||e instanceof Timeout)return safeStepFailure(failureCategory(e,true),e.message)!;
  // Driver errors can contain credentials, selectors, UI text, or page source.
  return 'Configuration, driver or lifecycle error; inspect local setup without exposing raw driver logs';
}
function verdict(e:unknown):Status{return e instanceof Cancelled?'cancelled':e instanceof AssertionFailure?'failed':'error';}
function failureCategory(e:unknown,execution:boolean):FailureCategory{return e instanceof Cancelled?'cancelled':e instanceof Timeout?'timeout':e instanceof AssertionFailure?'assertion':e instanceof PreconditionUnavailable?'unavailable':execution?'execution':'configuration';}
export async function runFlow(o:RunOptions):Promise<Summary>{
  const signal=o.signal??new AbortController().signal;
  const summary:Summary={runId:o.runId??randomUUID(),suiteRunId:o.suiteRunId,suiteCaseKey:o.suiteCaseKey,name:'Mobile flow',flowId:'unknown',device:o.device,platform:o.profile.platform,environment:o.environment,dataset:o.dataset,group:o.group,sessionLifecycle:{opened:false,closed:false,leaseReleased:false},status:'running',startedAt:new Date().toISOString(),sourceHash:'',steps:[]};
  const report=new Report(summary);let driver:DriverFacade|undefined;let lease:Lease|undefined;let caseEvidence:CaseEvidence|undefined;
  const emit=(line:string)=>{report.event({line});o.onEvent?.(line);};
  const key=o.progressKey??'1.1';const progress=(event:Parameters<ProgressSink>[0])=>emitProgress(o.onProgress,event);
  const notifySession=(active:boolean,tag?:string)=>{try{o.onSession?.(active,active&&typeof tag==='string'&&/^[a-f0-9]{8}$/.test(tag)?tag:undefined);}catch{/* Observers cannot alter driver/lease lifecycle. */}};
  try{
    const prepared=o.prepared??prepare(o.file,o.profile,o.values,o.catalog);
    if(o.dataset){prepared.sensitive=true;prepared.allowEvidence=false;}
    summary.manual=prepared.manual;summary.name=prepared.name;summary.flowId=prepared.id;summary.sourceHash=prepared.sourceHash;summary.plannedSteps=prepared.steps.length;
    if(!o.progressKey){progress({kind:'plan',cases:[createProgressPlan({device:o.device,platform:o.profile.platform,key,ordinal:1,total:1,prepared,group:o.group})]});progress({kind:'case-start',key,at:now()});}
    check(signal);lease=(o.lease??(()=>acquire(o.profile)))();
    driver=await (o.factory??appiumFactory)(o.profile);summary.sessionLifecycle!.opened=true;
    driver.setSessionObserver?.(notifySession);notifySession(true,driver.sessionTag);check(signal);
    const evidencePolicy=caseMediaPolicy(o,prepared);caseEvidence=new CaseEvidence(evidencePolicy,report,o,driver,prepared);
    if(['synthetic','reviewed'].includes(evidencePolicy))await caseEvidence.begin();
    const deadline=Date.now()+30*60_000;
    for(const item of prepared.steps){
      check(signal,deadline);
      const command=Object.keys(item.step)[0];progress({kind:'step-start',key,id:item.id,at:now()});await o.beforeStep?.(item.id,command,signal);check(signal,deadline);
      const t=Date.now();emit('STEP '+item.id+' '+command);
      const notice=(line:string)=>{const message=safeStepNotice(line);if(message){emit(message);progress({kind:'step-note',key,id:item.id,at:now(),message});}};
      notice(commandNotice(command));await caseEvidence.before(item);
      try{
        await execute({driver,catalog:o.catalog,data:item.data,suiteSession:o.suiteSession,signal,deadline:Math.min(deadline,Date.now()+item.timeoutMs),notice,
          evidence:async name=>{if(!prepared.allowEvidence||item.data.hasResolvedSecret){notice('Evidence suppressed by policy');return;}report.screenshot(item.id.replace(/\./g,'_')+'-'+name,await driver!.screenshot(),item.id);}},item.step);
        await caseEvidence.after(item);
        summary.steps.push({id:item.id,command,selectorRef:item.selectorRef,flowScope:item.flowScope,status:'passed',startedAtMs:t,durationMs:Date.now()-t});
        emit('PASS '+item.id);progress({kind:'step-end',key,id:item.id,status:'passed',at:now(),durationMs:Date.now()-t});
      }catch(e){
        const status=verdict(e) as 'failed'|'error'|'cancelled';
        summary.steps.push({id:item.id,command,selectorRef:item.selectorRef,flowScope:item.flowScope,failureCategory:failureCategory(e,true),status,startedAtMs:t,durationMs:Date.now()-t,error:safeError(e)});
        emit(status.toUpperCase()+' '+item.id);progress({kind:'step-end',key,id:item.id,status,at:now(),durationMs:Date.now()-t,failureDetail:safeStepFailure(failureCategory(e,true),safeError(e))});
        if(status==='failed'&&item.onFailure==='screenshot'&&prepared.allowEvidence&&!item.data.hasResolvedSecret&&!signal.aborted){
          try{report.screenshot(item.id.replace(/\./g,'_')+'-failure',await driver.screenshot(),item.id);}catch{emit('Failure evidence unavailable');}
        }
        throw e;
      }
    }
    summary.status='passed';
  }catch(e){summary.status=verdict(e);summary.failureCategory=failureCategory(e,!!driver);summary.error=safeError(e);emit(summary.status.toUpperCase());}
  finally{
    if(caseEvidence){try{await caseEvidence.finish(summary.status);}catch{emit('Case evidence unavailable');}}
    else if(o.caseEvidence)summary.caseEvidence={screenshot:'not-started',video:'not-started',limitSeconds:MAX_VIDEO_SECONDS};
    let closed=!driver;
    try{if(driver){await driver.close();closed=true;summary.sessionLifecycle!.closed=true;}}catch{summary.status='error';summary.failureCategory='execution';summary.error='Appium session cleanup failed; lease retained for manual recovery';}
    finally{notifySession(false);if(closed&&lease){lease.release();summary.sessionLifecycle!.leaseReleased=true;}}
    report.finish();
    if(!o.progressKey){progress(progressResult(key,summary));progress({kind:'finish',status:terminalProgress(summary.status),at:now()});}
  }
  return summary;
}
