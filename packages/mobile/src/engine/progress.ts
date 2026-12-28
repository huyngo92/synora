import type {PreparedRun} from './prepare';
import type {Platform} from '../schema/model';
import type {Status,Summary} from '../reports/report';
import {manualAlias} from '../schema/manual';
import {safeStepNotice,safeStepFailure,isSafeStepFailure} from './step-diagnostics';
export type ProgressStatus='queued'|'running'|'passed'|'failed'|'error'|'cancelled'|'not-run';
export type ProgressCounts={total:number;queued:number;running:number;passed:number;failed:number;error:number;cancelled:number;notRun:number;completed:number};
export interface ProgressStep {id:string;index:number;total:number;command:string;description:string;selectorRef?:string;helper?:string;flowScope?:string;manualSteps?:number[];manualAction?:string;manualExpected?:string;status:ProgressStatus;startedAt?:string;endedAt?:string;durationMs?:number;notices?:{at:string;message:string}[];failureDetail?:string}
export interface ProgressCase {key:string;id:string;name:string;group?:string;phase?:'setup'|'teardown';manualReference?:string;ordinal:number;total:number;status:ProgressStatus;startedAt?:string;endedAt?:string;stepIndex?:number;stepTotal:number;currentStep?:ProgressStep;steps:ProgressStep[]}
export interface ProgressDevice {id:string;platform:Platform;status:ProgressStatus;counts:ProgressCounts;currentCaseKey?:string;cases:ProgressCase[]}
export interface ProgressSnapshot {version:1;updatedAt:string;counts:ProgressCounts;devices:ProgressDevice[]}
export interface ProgressPlan {device:string;platform:Platform;test:ProgressCase}
type TerminalStatus='passed'|'failed'|'error'|'cancelled';
interface EndStep {id:string;status:TerminalStatus;startedAtMs?:number;durationMs?:number;failureDetail?:string}
export type ProgressEvent =
  | {kind:'plan';cases:ProgressPlan[]}
  | {kind:'case-start';key:string;at:string}
  | {kind:'step-start';key:string;id:string;at:string}
  | {kind:'step-note';key:string;id:string;at:string;message:string}
  | {kind:'step-end';key:string;id:string;status:TerminalStatus;at:string;durationMs?:number;failureDetail?:string}
  | {kind:'case-end';key:string;status:TerminalStatus;at:string;startedAt?:string;steps?:EndStep[]}
  | {kind:'finish';status:TerminalStatus;at:string};
export type ProgressSink=(event:ProgressEvent)=>void;
export const now=()=>new Date().toISOString();
const validAt=(at:unknown):at is string=>typeof at==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(at)&&Number.isFinite(Date.parse(at))&&new Date(at).toISOString()===at;
const statuses=new Set<string>(['passed','failed','error','cancelled']);
const terminal=(s:ProgressStatus):s is TerminalStatus=>statuses.has(s);
export function terminalProgress(status:Status):TerminalStatus {return statuses.has(status)?status as TerminalStatus:'error';}
// Only static, bounded authored metadata. Never interpolate a field, XPath, selector value or helper argument.
const risky=/(?:\$\{|https?:\/\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}|\d{6,}|(?:password|passwd|secret|token|pat|otp|pin)\s*[:=]|(?:eyJ|ghp_|github_pat_|sk-)[A-Za-z0-9_-]{8,}|[A-Za-z0-9+/=_-]{45,})/i;
const privateKey=/(?:PASSWORD|PASSWD|TOKEN|SECRET|PIN|OTP|USER|ACCOUNT|CIF|ID_NUMBER|(?:^|_)ID(?:_|$))/i;
function protectedValues(prepared?:PreparedRun):string[]{
  if(!prepared)return [];
  return Object.entries(prepared.data.values).filter(([k,v])=>privateKey.test(k)&&typeof v==='string'&&v.trim().length>=4).map(([,v])=>v.trim()).filter(v=>!v.startsWith('${'));
}
function safeLabel(s:unknown,fallback:string,privateValues:string[]=[],limit=200):string{
  if(typeof s!=='string')return fallback;
  const value=s.normalize('NFC').trim();
  if(!value||value.length>limit||/[\u0000-\u001f\u007f]/.test(value)||risky.test(value)||privateValues.some(v=>value.toLowerCase().includes(v.toLowerCase())))return fallback;
  return value;
}
const safeKey=(s:unknown,privateValues:string[]=[]):string|undefined=>typeof s==='string'&&/^[A-Za-z][A-Za-z0-9_.-]{0,159}$/.test(s)&&safeLabel(s,'',privateValues)?s:undefined;
const verbs:Record<string,string>={launchApp:'Launch application',stopApp:'Stop application',back:'Go back',hideKeyboard:'Hide keyboard',tapOn:'Tap',inputText:'Enter text',clearText:'Clear text',swipe:'Swipe',scrollUntilVisible:'Scroll to element',assertVisible:'Assert visible',assertNotVisible:'Assert hidden',assertText:'Assert text',waitFor:'Wait for element',runScript:'Run helper',takeScreenshot:'Capture screenshot'};
export function createProgressPlan(options:{device:string;platform:Platform;key:string;ordinal:number;total:number;prepared?:PreparedRun;id?:string;name?:string;group?:string;phase?:'setup'|'teardown'}):ProgressPlan{
  const {device,platform,key,ordinal,total,prepared,phase}=options;const secret=protectedValues(prepared);
  const id=safeKey(prepared?.id??options.id,secret)??'CASE-'+ordinal;
  const name=safeLabel(prepared?.name??options.name,id,secret),group=options.group?safeLabel(options.group,'',secret)||undefined:undefined;
  const stepTotal=prepared?.steps.length??0;
  const trace=prepared?.manual,manualReference=trace?safeLabel(manualAlias(trace.caseNo)+' · Sheet '+trace.sheet+' · Row '+trace.row,'',secret)||undefined:undefined;
  const mappings=new Map(trace?.mapping.map(m=>[m.automationStep,m])??[]);
  const steps:ProgressStep[]=(prepared?.steps??[]).map((s,i)=>{
    const command=Object.keys(s.step)[0],selectorRef=safeKey(s.selectorRef,secret),helper=safeKey(s.helperName,secret),flowScope=safeKey(s.flowScope,secret);
    const m=mappings.get(s.id);
    return {id:s.id,index:i+1,total:stepTotal,command,...(m?{manualSteps:m.manualSteps,manualAction:safeLabel(m.comment,'',secret,400)||undefined,manualExpected:safeLabel(m.expected,'',secret,400)||undefined}:{}),description:verbs[command]+((selectorRef||helper)?' · '+(selectorRef||helper):''),selectorRef,helper,flowScope,status:'queued'};
  });
  return {device,platform,test:{key,id,name,group,phase,manualReference,ordinal,total,status:'queued',stepTotal,steps}};
}
export function progressCount(cases:ProgressCase[]):ProgressCounts{
  const result:ProgressCounts={total:cases.length,queued:0,running:0,passed:0,failed:0,error:0,cancelled:0,notRun:0,completed:0};
  for(const c of cases){if(c.status==='not-run')result.notRun++;else result[c.status]++;if(terminal(c.status))result.completed++;}return result;
}
export function emitProgress(sink:ProgressSink|undefined,event:ProgressEvent){try{sink?.(event);}catch{/* Observer must not change execution. */}}
export function progressResult(key:string,summary:Summary):ProgressEvent{
  return {kind:'case-end',key,status:terminalProgress(summary.status),at:summary.endedAt??now(),startedAt:summary.startedAt,steps:summary.steps.filter(s=>statuses.has(s.status)).map(s=>({id:s.id,status:s.status as TerminalStatus,startedAtMs:s.startedAtMs,durationMs:s.durationMs,failureDetail:safeStepFailure(s.failureCategory,s.error)}))};
}
// A Studio run retains a plan and only the safe progress state; no PreparedRun, scope, credentials or driver data.
export class ProgressTracker {
  private plans:ProgressPlan[]=[];private byKey=new Map<string,ProgressPlan>();private stepMaps=new Map<string,Map<string,ProgressStep>>();private changed=now();
  constructor(plan:ProgressPlan[]=[]){this.setPlan(plan);}
  private setPlan(plans:ProgressPlan[]){this.plans=plans;this.byKey=new Map(plans.map(p=>[p.test.key,p]));this.stepMaps=new Map(plans.map(p=>[p.test.key,new Map(p.test.steps.map(s=>[s.id,s]))]));this.changed=now();}
  apply(event:ProgressEvent){
    if(event.kind==='plan'){this.setPlan(event.cases);return;}
    if(!validAt(event.at))return;
    if(event.kind!=='step-note')this.changed=event.at;
    if(event.kind==='finish'){
      for(const {test:c} of this.plans){
        if(c.status==='queued'){c.status='not-run';for(const s of c.steps)if(s.status==='queued')s.status='not-run';}
        else if(c.status==='running')this.close(c,event.status==='cancelled'?'cancelled':'error',event.at);
      }return;
    }
    const c=this.byKey.get(event.key)?.test;if(!c)return;
    if(event.kind==='case-start'){if(c.status==='queued'){c.status='running';c.startedAt=event.at;}return;}
    if(event.kind==='case-end'){
      if(validAt(event.startedAt))c.startedAt??=event.startedAt;
      for(const result of event.steps??[]){const s=this.stepMaps.get(event.key)?.get(result.id);if(!s)continue;
        if(typeof result.startedAtMs==='number'&&Number.isFinite(new Date(result.startedAtMs).getTime()))s.startedAt??=new Date(result.startedAtMs).toISOString();
        if(typeof result.durationMs==='number'&&Number.isFinite(result.durationMs))s.durationMs=result.durationMs;
        s.status=result.status;s.endedAt??=event.at;if(isSafeStepFailure(result.failureDetail))s.failureDetail=result.failureDetail;
        if((c.stepIndex??0)<=s.index){c.stepIndex=s.index;c.currentStep=s;}
      }
      this.close(c,event.status,event.at);return;
    }
    const s=this.stepMaps.get(event.key)?.get(event.id);if(!s||terminal(c.status)||c.status==='not-run')return;
    if(event.kind==='step-note'){
      if(s.status!=='running'||!safeStepNotice(event.message))return;
      this.changed=event.at;
      const notices=s.notices??=[];if(notices.at(-1)?.message!==event.message){notices.push({at:event.at,message:event.message});if(notices.length>48)notices.shift();}return;
    }
    c.status='running';c.startedAt??=event.at;c.stepIndex=s.index;c.currentStep=s;
    if(event.kind==='step-start'){s.status='running';s.startedAt=event.at;}
    else{s.status=event.status;s.endedAt=event.at;s.durationMs=event.durationMs;if(isSafeStepFailure(event.failureDetail))s.failureDetail=event.failureDetail;}
  }
  private close(c:ProgressCase,status:TerminalStatus,at:string){
    c.status=status;c.endedAt=at;
    for(const s of c.steps){if(s.status==='queued')s.status='not-run';else if(s.status==='running'){s.status=status==='passed'?'error':status;s.endedAt=at;}}
  }
  snapshot():ProgressSnapshot{
    const grouped=new Map<string,ProgressDevice>();
    for(const p of this.plans){let d=grouped.get(p.device);if(!d){d={id:p.device,platform:p.platform,status:'queued',counts:progressCount([]),cases:[]};grouped.set(p.device,d);}d.cases.push(p.test);}
    for(const d of grouped.values()){
      const q=progressCount(d.cases);d.counts=q;d.currentCaseKey=d.cases.find(c=>c.status==='running')?.key;
      d.status=q.running?'running':q.queued?(q.completed?'running':'queued'):q.error?'error':q.failed?'failed':q.cancelled?'cancelled':q.passed&&q.notRun===0?'passed':'not-run';
    }
    return {version:1,updatedAt:this.changed,counts:progressCount(this.plans.map(p=>p.test)),devices:[...grouped.values()]};
  }
}
