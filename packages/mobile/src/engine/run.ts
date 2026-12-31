import {randomUUID} from 'node:crypto';
import {Profile,Catalog,Vars} from '../schema/model';
import {appiumFactory} from '../platform/appium';
import {DriverFactory,DriverFacade} from '../session/driver';
import {acquire,Lease} from '../session/lease';
import {prepare,PreparedRun,assertPreparedProvider} from './prepare';
import {MobileProvider,providerState,resolveProviderDataset,assertProviderTarget,profileBinding,assertReviewedProvider} from '../provider';
import {businessData} from '../data/datasets';
import {delay} from './errors';
import {Report,Summary,Status,FailureCategory,engineProvenance} from '../reports/report';
import {CaseEvidence,caseMediaPolicy,credentialPattern,MAX_VIDEO_SECONDS} from '../reports/case-evidence';
import {AssertionFailure,PreconditionUnavailable,Cancelled,Timeout,check} from './errors';
import {execute,SuiteSessionContext,CommandContext} from '../commands/registry';
import {ProgressSink,createProgressPlan,emitProgress,progressResult,now,terminalProgress} from './progress';
import {safeStepNotice,safeStepFailure,commandNotice} from './step-diagnostics';
export interface RunOptions {provider?:MobileProvider;
  /** Internal suite boundaries: standalone provider flows use both configured boundaries. */
  providerBoundary?:{restartBefore:boolean;stopAfter:boolean;stopOnFailure:boolean};
  phase?:'setup'|'teardown';suiteRunId?:string;suiteCaseKey?:string;caseEvidence?:boolean;progressKey?:string;onProgress?:ProgressSink;suiteSession?:SuiteSessionContext;file:string;device:string;environment?:string;dataset?:string;group?:string;profile:Profile;values:Vars;catalog:Catalog;signal?:AbortSignal;factory?:DriverFactory;lease?:()=>Lease;runId?:string;prepared?:PreparedRun;onEvent?:(line:string)=>void;onSession?:(active:boolean,tag?:string)=>void;beforeStep?:(id:string,command:string,signal:AbortSignal)=>Promise<void>;}
export function safeError(e:unknown):string{
  if(e instanceof AssertionFailure||e instanceof PreconditionUnavailable||e instanceof Cancelled||e instanceof Timeout)return safeStepFailure(failureCategory(e,true),e.message)!;
  // Driver errors can contain credentials, selectors, UI text, or page source.
  return 'Configuration, driver or lifecycle error; inspect local setup without exposing raw driver logs';
}
function verdict(e:unknown):Status{return e instanceof Cancelled?'cancelled':e instanceof AssertionFailure?'failed':'error';}
function failureCategory(e:unknown,execution:boolean):FailureCategory{return e instanceof Cancelled?'cancelled':e instanceof Timeout?'timeout':e instanceof AssertionFailure?'assertion':e instanceof PreconditionUnavailable?'unavailable':execution?'execution':'configuration';}
async function boundedLifecycle(action:()=>Promise<void>,timeoutMs:number,onUncertain:()=>void){
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
    await Promise.race([
      Promise.resolve().then(action),
      new Promise<never>((_,reject)=>{timer=setTimeout(()=>{onUncertain();reject(new Timeout('Provider lifecycle action timed out'));},timeoutMs);})
    ]);
  }finally{if(timer)clearTimeout(timer);}
}
export async function runFlow(o:RunOptions):Promise<Summary>{
  const signal=o.signal??new AbortController().signal;
  const summary:Summary={runId:o.runId??randomUUID(),engine:engineProvenance(!!o.provider),suiteRunId:o.suiteRunId,suiteCaseKey:o.suiteCaseKey,phase:o.phase,name:'Mobile flow',flowId:'unknown',device:o.device,platform:o.profile.platform,environment:o.environment,dataset:o.dataset,group:o.group,sessionLifecycle:{opened:false,closed:false,leaseReleased:false},status:'running',startedAt:new Date().toISOString(),sourceHash:'',steps:[]};
  const report=new Report(summary);let driver:DriverFacade|undefined;let lease:Lease|undefined;let caseEvidence:CaseEvidence|undefined;
  let owner:ReturnType<typeof providerState>;let lifecycleUncertain=false;
  const markUncertain=()=>{lifecycleUncertain=true;summary.sessionLifecycle!.uncertain=true;};
  const boundary=o.providerBoundary??{restartBefore:true,stopAfter:true,stopOnFailure:true};
  const emit=(line:string)=>{report.event({line});o.onEvent?.(line);};
  const key=o.progressKey??'1.1';const progress=(event:Parameters<ProgressSink>[0])=>emitProgress(o.onProgress,event);
  const notifySession=(active:boolean,tag?:string)=>{try{o.onSession?.(active,active&&typeof tag==='string'&&/^[a-f0-9]{8}$/.test(tag)?tag:undefined);}catch{/* Observers cannot alter driver/lease lifecycle. */}};
  try{
    owner=providerState(o.provider);
    if(owner&&!o.factory)assertReviewedProvider(o.provider);
    if(owner){assertProviderTarget(o.provider,o.device,o.profile,o.environment);o={...o,profile:Object.freeze({...o.profile})};}
    const boundProfile=owner?profileBinding(o.profile):undefined;
    if(o.providerBoundary&&!owner)throw new Error('Provider lifecycle requires explicit provider');
    // Suite plans already bind their dataset during preflight. For a standalone
    // owner run, resolve the explicitly named dataset before acquiring a lease.
    const values=owner?.resolveDataset&&o.dataset&&!o.prepared?{...o.values,...businessData(o.values,resolveProviderDataset(o.provider!,o.environment,o.dataset))}:o.values;
    const prepared=o.prepared??prepare(o.file,o.profile,values,o.catalog,true,o.provider);
    assertPreparedProvider(prepared,o.provider,o.profile);
    if(owner||o.phase||credentialPattern.test(prepared.id+' '+prepared.name+' '+o.file)||prepared.steps.some(i=>i.caseMediaUnsafe||credentialPattern.test(JSON.stringify(i.step))||credentialPattern.test(i.flowScope??''))){prepared.sensitive=true;prepared.allowEvidence=false;}
    if(o.dataset){prepared.sensitive=true;prepared.allowEvidence=false;}
    summary.manual=prepared.manual;summary.name=prepared.name;summary.flowId=prepared.id;summary.sourceHash=prepared.sourceHash;summary.plannedSteps=prepared.steps.length;
    if(!o.progressKey){progress({kind:'plan',cases:[createProgressPlan({device:o.device,platform:o.profile.platform,key,ordinal:1,total:1,prepared,group:o.group})]});progress({kind:'case-start',key,at:now()});}
    check(signal);lease=(o.lease??(()=>acquire(o.profile)))();
    try{
      if(owner)await boundedLifecycle(async()=>{const next=await (o.factory??appiumFactory)(o.profile);if(!lifecycleUncertain)driver=next;},owner.lifecycle.timeoutMs,markUncertain);
      else driver=await (o.factory??appiumFactory)(o.profile);
      if(!driver)throw new Error('No confirmed driver');summary.sessionLifecycle!.opened=true;
    }
    catch(e){if(owner){lifecycleUncertain=true;summary.sessionLifecycle!.uncertain=true;}throw e;}
    const attach=(next:DriverFacade)=>{
      if(next.appId!==o.profile.appId||next.platform!==o.profile.platform)throw new Error('Driver target mismatch');
      next.setSessionObserver?.(notifySession);notifySession(true,next.sessionTag);
    };
    attach(driver);check(signal);
    let replaced=false;
    const replaceSession=async()=>{
      if(!owner?.lifecycle.allowSessionReplacement||o.phase!=='setup'||replaced||!driver||lifecycleUncertain)throw new Error('Session replacement not allowed');
      replaced=true;check(signal);assertProviderTarget(o.provider,o.device,o.profile,o.environment);
      if(profileBinding(o.profile)!==boundProfile)throw new Error('Provider target changed');
      try{
        await boundedLifecycle(()=>driver!.close(),owner.lifecycle.timeoutMs,markUncertain);notifySession(false);
        driver=undefined;check(signal);
        // Creating the replacement is also an uncertain operation until its identity is confirmed.
        await boundedLifecycle(async()=>{const next=await (o.factory??appiumFactory)(o.profile);if(!lifecycleUncertain){driver=next;attach(next);}},owner.lifecycle.timeoutMs,markUncertain);
        summary.sessionLifecycle!.sessionReplaced=true;return driver!;
      }catch(e){markUncertain();throw e;}
    };
    const verify=async(kind:'verifyAuthenticated'|'verifyLoggedOut')=>{
      const hook=owner?.lifecycle[kind];if(!hook)return;
      let verified:unknown;
      await boundedLifecycle(async()=>{try{verified=await hook(Object.freeze({driver:driver!,catalog:o.catalog,signal,deadline:Date.now()+owner!.lifecycle.timeoutMs}));}catch{verified=false;}},owner!.lifecycle.timeoutMs,markUncertain);
      if(verified!==true)throw new PreconditionUnavailable('Provider lifecycle verification unavailable');
      if(kind==='verifyAuthenticated'){summary.sessionLifecycle!.authenticated=true;if(o.suiteSession)o.suiteSession.established=true;}
      else{summary.sessionLifecycle!.loggedOut=true;if(o.suiteSession)o.suiteSession.established=false;}
    };
    if(owner?.lifecycle.restartBefore&&boundary.restartBefore){
      summary.sessionLifecycle!.appRestarted=false;
      if(driver.appId!==o.profile.appId||driver.platform!==o.profile.platform)throw new Error('Provider lifecycle target mismatch');
      const timeout=()=>{lifecycleUncertain=true;summary.sessionLifecycle!.uncertain=true;};
      emit('APP lifecycle: terminate target app before run');
      await boundedLifecycle(()=>driver!.terminate(),owner.lifecycle.timeoutMs,timeout);
      check(signal);await delay(500,signal);
      await boundedLifecycle(()=>driver!.activate(),owner.lifecycle.timeoutMs,timeout);
      summary.sessionLifecycle!.appRestarted=true;emit('APP lifecycle: fresh app launch confirmed');check(signal);
    }
    const evidencePolicy=caseMediaPolicy(o,prepared);caseEvidence=new CaseEvidence(evidencePolicy,report,o,driver,prepared);
    if(['synthetic','reviewed','provider-reviewed'].includes(evidencePolicy))await caseEvidence.begin();
    const deadline=Date.now()+30*60_000;
    for(const item of prepared.steps){
      check(signal,deadline);
      const command=Object.keys(item.step)[0];progress({kind:'step-start',key,id:item.id,at:now()});await o.beforeStep?.(item.id,command,signal);check(signal,deadline);
      const t=Date.now();emit('STEP '+item.id+' '+command);
      const notice=(line:string)=>{const message=safeStepNotice(line);if(message){emit(message);progress({kind:'step-note',key,id:item.id,at:now(),message});}};
      notice(commandNotice(command));await caseEvidence.before(item);
      try{
        const context:CommandContext={driver:driver!,catalog:o.catalog,data:item.data,suiteSession:o.suiteSession,provider:o.provider,signal,deadline:Math.min(deadline,Date.now()+item.timeoutMs),notice,
          evidence:async name=>{if(!prepared.allowEvidence||item.data.hasResolvedSecret||!await caseEvidence!.canCaptureStep()){notice('Evidence suppressed by policy');return;}try{const bytes=await driver!.screenshot();if(await caseEvidence!.canCaptureStep())report.screenshot(item.id.replace(/\./g,'_')+'-'+name,bytes,item.id);}catch{emit('Step evidence unavailable');}}};
        if(owner?.lifecycle.allowSessionReplacement&&o.phase==='setup')context.replaceSession=async()=>{const next=await replaceSession();context.driver=next;return next;};
        let active=true;const replacement=context.replaceSession;
        if(replacement)context.replaceSession=async()=>{if(!active)throw new Error('Session replacement command is no longer active');return replacement();};
        try{await execute(context,item.step);}finally{active=false;}
        await caseEvidence.after(item);
        summary.steps.push({id:item.id,command,selectorRef:item.selectorRef,flowScope:item.flowScope,status:'passed',startedAtMs:t,durationMs:Date.now()-t});
        emit('PASS '+item.id);progress({kind:'step-end',key,id:item.id,status:'passed',at:now(),durationMs:Date.now()-t});
      }catch(e){
        const status=verdict(e) as 'failed'|'error'|'cancelled';
        summary.steps.push({id:item.id,command,selectorRef:item.selectorRef,flowScope:item.flowScope,failureCategory:failureCategory(e,true),status,startedAtMs:t,durationMs:Date.now()-t,error:safeError(e)});
        emit(status.toUpperCase()+' '+item.id);progress({kind:'step-end',key,id:item.id,status,at:now(),durationMs:Date.now()-t,failureDetail:safeStepFailure(failureCategory(e,true),safeError(e))});
        if(status==='failed'&&item.onFailure==='screenshot'&&prepared.allowEvidence&&!item.data.hasResolvedSecret&&!signal.aborted&&await caseEvidence.canCaptureStep()){
          try{const bytes=await driver.screenshot();if(await caseEvidence.canCaptureStep())report.screenshot(item.id.replace(/\./g,'_')+'-failure',bytes,item.id);}catch{emit('Failure evidence unavailable');}
        }
        throw e;
      }
    }
    if(o.phase==='setup')await verify('verifyAuthenticated');
    if(o.phase==='teardown')await verify('verifyLoggedOut');
    summary.status='passed';
  }catch(e){summary.status=verdict(e);summary.failureCategory=failureCategory(e,!!driver);summary.error=safeError(e);emit(summary.status.toUpperCase());}
  finally{
    if(caseEvidence){try{await caseEvidence.finish(summary.status);}catch{emit('Case evidence unavailable');}}
    else if(o.caseEvidence)summary.caseEvidence={screenshot:'not-started',video:'not-started',limitSeconds:MAX_VIDEO_SECONDS};
    if(driver&&owner?.lifecycle.stopAfter&&!lifecycleUncertain&&(boundary.stopAfter||boundary.stopOnFailure&&summary.status!=='passed'||summary.status==='cancelled')){
      try{
        summary.sessionLifecycle!.appStopped=false;
        if(driver.appId!==o.profile.appId||driver.platform!==o.profile.platform)throw new Error('Provider lifecycle target mismatch');
        await boundedLifecycle(()=>driver!.terminate(),owner.lifecycle.timeoutMs,()=>{lifecycleUncertain=true;summary.sessionLifecycle!.uncertain=true;});
        summary.sessionLifecycle!.appStopped=true;emit('APP lifecycle: target app stopped at run boundary');
      }catch(e){summary.status='error';summary.failureCategory=failureCategory(e,true);summary.error='Provider app stop could not be confirmed';}
    }
    let closed=!driver&&!lifecycleUncertain;
    // A timed-out app operation may still be executing in the remote driver.
    // Do not race close/release, and never let a second run own this device.
    try{if(driver&&!lifecycleUncertain){if(owner)await boundedLifecycle(()=>driver!.close(),owner.lifecycle.timeoutMs,markUncertain);else await driver.close();closed=true;summary.sessionLifecycle!.closed=true;}}catch{if(owner)markUncertain();summary.status='error';summary.failureCategory='execution';summary.error='Appium session cleanup failed; lease retained for manual recovery';}
    finally{notifySession(false);if(closed&&lease){lease.release();summary.sessionLifecycle!.leaseReleased=true;}}
    report.finish();
    if(owner?.onOutcome){try{void Promise.resolve(owner.onOutcome(Object.freeze({runId:summary.runId,status:summary.status,failureCategory:summary.failureCategory,steps:summary.steps.length,media:summary.caseEvidence?.screenshot==='captured'?'reviewed-screenshot':'suppressed'}))).catch(()=>{});}catch{/* Private observers cannot alter the normalized verdict. */}}
    if(!o.progressKey){progress(progressResult(key,summary));progress({kind:'finish',status:terminalProgress(summary.status),at:now()});}
  }
  return summary;
}
