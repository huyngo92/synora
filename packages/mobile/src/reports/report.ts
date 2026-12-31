import fs from 'node:fs';
import path from 'node:path';
import {RESULTS} from '../paths';
import {AllureEvidence,exportAllure} from './allure';
import type {ManualTrace,ManualPlan} from '../schema/manual';
import {CaseEvidenceMeta,CaseMediaKind,mediaBytes} from './case-evidence';
import {renderMobileReport} from './html-report';
export type EngineProvenance=Readonly<{name:'@synora-test/mobile';version:string;mode:'generic'|'owner-provider'}>;
export function engineProvenance(provider=false):EngineProvenance{return Object.freeze({name:'@synora-test/mobile',version:require('../../../package.json').version,mode:provider?'owner-provider':'generic'});}
export type Status='queued'|'running'|'passed'|'failed'|'error'|'cancelled';
export type FailureCategory='assertion'|'execution'|'configuration'|'timeout'|'cancelled'|'unavailable';
export interface StepResult {id:string;command:string;status:'passed'|'failed'|'error'|'cancelled';durationMs:number;startedAtMs?:number;selectorRef?:string;flowScope?:string;failureCategory?:FailureCategory;error?:string}
export interface SuiteCaseReport {key:string;runId:string;device:string;flowId:string;status:Status;completed:boolean;phase?:'setup'|'teardown'}
export interface Summary {runId:string;engine?:EngineProvenance;selection?:{selectedCaseIds?:string[];selectedUser?:string;devices:string[];role?:string;core?:string};suiteRunId?:string;suiteCaseKey?:string;phase?:'setup'|'teardown';suiteChildren?:SuiteCaseReport[];name:string;flowId:string;device:string;status:Status;startedAt:string;endedAt?:string;sourceHash:string;steps:StepResult[];failureCategory?:FailureCategory;group?:string;sessionLifecycle?:{opened:boolean;closed:boolean;leaseReleased:boolean;appRestarted?:boolean;appStopped?:boolean;uncertain?:boolean;sessionReplaced?:boolean;authenticated?:boolean;loggedOut?:boolean};plannedSteps?:number;matrix?:{planned:number;completed:number;notRun:number};error?:string;reportHtmlPath?:string;platform?:'android'|'ios';environment?:string;dataset?:string;allureReportPath?:string;allureEvidence?:AllureEvidence[];caseEvidence?:CaseEvidenceMeta;manual?:ManualTrace;manualPlan?:ManualPlan}
const esc=(s:unknown)=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
export class Report {
  readonly dir:string;
  private readonly evidence:AllureEvidence[]=[];
  constructor(readonly summary:Summary){
    if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(summary.runId))throw new Error('Invalid report run ID');
    fs.mkdirSync(RESULTS,{recursive:true,mode:0o700});
    if(!fs.lstatSync(RESULTS).isDirectory())throw new Error('Invalid results root');
    this.dir=path.join(RESULTS,summary.runId);fs.mkdirSync(this.dir,{mode:0o700});
    summary.engine=summary.engine??engineProvenance();
    fs.writeFileSync(path.join(this.dir,'engine.json'),JSON.stringify(summary.engine),{mode:0o400,flag:'wx'});
  }
  event(event:Record<string,unknown>){fs.appendFileSync(path.join(this.dir,'events.jsonl'),JSON.stringify({ts:new Date().toISOString(),...event})+'\n',{mode:0o600});}
  screenshot(name:string,base64:string,stepId?:string){fs.writeFileSync(path.join(this.dir,name+'.png'),mediaBytes(base64,'screenshot'),{mode:0o600,flag:'wx'});if(stepId)this.evidence.push({stepId,file:name+'.png'});}
  caseMedia(kind:CaseMediaKind,base64:string){
    const file=kind==='screenshot'?'case-screenshot.png':'case-recording.mp4';
    const dir=fs.lstatSync(this.dir);if(!fs.lstatSync(RESULTS).isDirectory()||!dir.isDirectory()||(dir.mode&0o077)!==0)throw new Error('Private report directory required');
    const bytes=mediaBytes(base64,kind);fs.writeFileSync(path.join(this.dir,file),bytes,{mode:0o600,flag:'wx'});
    this.evidence.push({file,kind});
  }
  finish(children?:Summary[]){
    const s=this.summary;s.endedAt=new Date().toISOString();s.reportHtmlPath='/reports/'+s.runId+'/report.html';
    const failures=s.steps.filter(t=>t.status==='failed').length+(s.status==='failed'&&!s.steps.some(t=>t.status==='failed')?1:0);
    const errors=s.steps.filter(t=>t.status==='error').length+(s.status==='error'&&!s.steps.some(t=>t.status==='error')?1:0);
    const extra=Number((s.status==='error'||s.status==='failed')&&!s.steps.some(t=>t.status===s.status));
    const cases=s.steps.map(t=>'<testcase name="'+esc(t.id+' '+t.command)+'" time="'+t.durationMs/1000+'">'+(t.status==='failed'?'<failure message="'+esc(t.error)+'"/>':t.status==='error'?'<error message="'+esc(t.error)+'"/>':t.status==='cancelled'?'<skipped/>':'')+'</testcase>').join('');
    const additional=extra?'<testcase name="run lifecycle"><'+(s.status==='error'?'error':'failure')+' message="'+esc(s.error)+'"/></testcase>':'';
    const junit='<?xml version="1.0" encoding="UTF-8"?><testsuite name="'+esc(s.name)+'" tests="'+(s.steps.length+extra)+'" failures="'+failures+'" errors="'+errors+'" skipped="'+s.steps.filter(t=>t.status==='cancelled').length+'">'+cases+additional+'</testsuite>';
    fs.writeFileSync(path.join(this.dir,'junit.xml'),junit,{mode:0o600});
    s.allureEvidence=this.evidence;
    // A suite owns the Allure launch. Case directories retain only diagnostics and original media; the suite exports copies once.
    if(!s.suiteRunId){try{s.allureReportPath=exportAllure(s,this.evidence,children);}catch{this.event({line:'Allure results unavailable; original report preserved'});}}
    fs.writeFileSync(path.join(this.dir,'report.html'),renderMobileReport(s,children,{allureAvailable:Boolean(s.allureReportPath)}),{mode:0o600});
    fs.writeFileSync(path.join(this.dir,'summary.json'),JSON.stringify(s,null,2),{mode:0o600});
  }
}
