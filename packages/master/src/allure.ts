import fs from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {load} from 'js-yaml';
import type {RunRecord} from './types';
import {AllureCase,AllureStatus,AllureEvidenceEntry,writeAllure,allureReady,generateAllure} from '@synora-test/core/allure';
function safeLabel(v:unknown){return typeof v==='string'&&v.length<=100&&/^[\p{L}\p{N}][\p{L}\p{N} .,&()_-]*$/u.test(v)&&!/[0-9]{4,}|PRIVATE|SECRET|PASSWORD|TOKEN|CREDENTIAL|SENTINEL|OTP|BEARER|AUTHORIZATION/i.test(v)?v:undefined;}
function sourceDefinition(root:string|undefined,run:RunRecord){if(!root||!run.scenarioFile||!/^[-A-Za-z0-9_.]+\.ya?ml$/i.test(run.scenarioFile))return;const f=path.join(root,'scenarios',run.scenarioFile);try{const st=fs.lstatSync(f);if(!st.isFile()||st.nlink!==1||st.size>1024*1024||path.dirname(fs.realpathSync(f))!==fs.realpathSync(path.join(root,'scenarios')))return;const text=fs.readFileSync(f,'utf8');if(run.provenance?.reviewed&&createHash('sha256').update(text).digest('hex')!==run.provenance.scenarioSha256)return;const q=load(text,{json:false}) as any;if(q?.name!==run.scenarioName||!Array.isArray(q.steps))return;return q;}catch{return;}}
const toolLabels:Record<string,string>={api:'API',web:'WEB',database:'DB',mobile:'MOBILE',shell:'SHELL',http:'HTTP',wait:'WAIT',set:'SET'};
const validId=(id:string)=>/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/.test(id);
export const terminalMaster=(run:RunRecord)=>['pass','fail','cancelled'].includes(run.state);
function verdict(s:string):AllureStatus{return s==='pass'?'passed':s==='fail'?'failed':['cancelled','skip','disabled','pending'].includes(s)?'skipped':'broken';}
const safeEnv=(v:unknown)=>typeof v==='string'&&/^(dev|sit|uat|uat2|fat|staging|test|synthetic|qa|sandbox|local|preprod|prod|production)$/i.test(v)?v.toLowerCase():undefined;
const finite=(n:unknown)=>typeof n==='number'&&Number.isFinite(n)&&n>=0?n:undefined;
function jobAttachments(tool:string,status:AllureStatus,step:number,durationMs:number|undefined,atMs:number|undefined,attempts:number,deps:number[],summary:{passed:number;failed:number;skipped:number}):NonNullable<AllureCase['attachments']>{
 const operation=({API:'api',WEB:'web',DB:'db',MOBILE:'mobile',SHELL:'builtin',HTTP:'builtin',WAIT:'wait',SET:'set'} as Record<string,string>)[tool]??'execution';
 const job:AllureEvidenceEntry={step,operation,status,durationMs,atMs,category:'execution'};
 return [{kind:'execution-log',entries:[job,{category:'attempts',count:attempts}]},{kind:'evidence',entries:[job,{category:'attempts',count:attempts},...[...new Set(deps)].slice(0,100).map(n=>({category:'dependency',step:n})),{category:'passed',count:summary.passed},{category:'failed',count:summary.failed},{category:'skipped',count:summary.skipped}]}];
}
export function masterAllureCases(run:RunRecord,root?:string):AllureCase[]{
 const def=sourceDefinition(root,run),suite=safeLabel(def?.name)||'Master scenario';
 const totals=new Map<string,{passed:number;failed:number;skipped:number}>();for(const s of run.steps??[]){const t=totals.get(s.tool)??{passed:0,failed:0,skipped:0};const status=verdict(s.status);if(status==='passed')t.passed++;else if(status==='failed'||status==='broken')t.failed++;else t.skipped++;totals.set(s.tool,t);}
 const out:AllureCase[]=(Array.isArray(run.steps)?run.steps:[]).slice(0,9998).map((s,i)=>{
   const tool=Object.hasOwn(toolLabels,s.tool)?toolLabels[s.tool]:'Unknown tool';
   const durationMs=finite(s.durationMs),state=verdict(s.status),startMs=s.startedAt?finite(Date.parse(s.startedAt)):undefined;
   const attempts=Number.isInteger(s.attempt)&&s.attempt>0?Math.min(s.attempt,100):0;
   // One aggregate case per planned orchestration job. The final recorded verdict wins.
   // No outputs, reason, logs, resolved parameters, raw report URLs or child IDs cross boundary.
   const sd=def?.steps?.[i],name=sd?.id===s.id&&sd?.tool===s.tool&&(sd.name??sd.id)===s.name?safeLabel(sd.name??sd.id):undefined;
   const deps=Array.isArray(run.plan?.dataEdges)?run.plan.dataEdges.filter(e=>e.to===s.id).map(e=>run.steps.findIndex(x=>x.id===e.from)+1).filter(n=>n>0):[];
   const summary=totals.get(s.tool)!;
   return {name:name?`${i+1}. ${name} · ${tool}`:`Step ${i+1} · ${tool}`,id:`${createHash('sha256').update(run.scenarioFile??'inline').digest('hex').slice(0,16)}.step-${i+1}-${tool}`,suite,group:tool,status:state,durationMs,startMs,description:'Master orchestration job · '+tool,failureCategory:state==='failed'&&/^timeout [0-9.]+s$/.test(s.reason??'')?'timeout':state==='failed'?'execution':s.status==='cancelled'?'cancelled':undefined,parameters:[{name:'Tool',value:tool},{name:'Attempts',value:String(attempts)},{name:'Depends on step(s)',value:[...new Set(deps)].join(', ')||'None'},{name:'Tool passed',value:String(summary.passed)},{name:'Tool failed',value:String(summary.failed)},{name:'Tool skipped',value:String(summary.skipped)}],steps:attempts>0?[{name:'Execution · '+attempts+' attempt(s)',status:state,durationMs,startMs}]:[],attachments:jobAttachments(tool,state,i+1,durationMs,startMs,attempts,deps,summary)};
 });
 if(!out.length||run.state==='fail'&&!out.some(c=>c.status==='failed'||c.status==='broken')||run.state==='cancelled'&&!out.some(c=>c.status==='skipped')){
   const startMs=finite(Date.parse(run.startedAt)),durationMs=finite(Date.parse(run.endedAt??run.startedAt)-Date.parse(run.startedAt));
   out.push({name:'Scenario lifecycle',suite:'Master scenario',group:'Execution',status:run.state==='cancelled'?'skipped':run.state==='pass'&&out.length?'passed':'broken',startMs,durationMs,attachments:jobAttachments('master',run.state==='cancelled'?'skipped':run.state==='pass'&&out.length?'passed':'broken',0,durationMs,startMs,0,[],{passed:0,failed:0,skipped:0})});
 }
 return out;
}
export function exportMasterAllure(root:string,run:RunRecord){
 if(!terminalMaster(run)||!validId(run.id))return false;
 return allureReady(root,run.id)||writeAllure(root,run.id,'master',masterAllureCases(run,path.dirname(root)),{label:safeEnv(run.context?.vars?.env)??safeEnv(run.options?.vars?.env),runner:'Master Suite',platform:process.platform,node:process.versions.node});
}
export function masterAllurePath(root:string,run:RunRecord){return terminalMaster(run)&&validId(run.id)&&allureReady(root,run.id)?'/api/runs/'+encodeURIComponent(run.id)+'/allure':undefined;}
export async function regenerateMasterAllure(root:string,id:string){
 if(!validId(id))throw new Error('Invalid run ID');const f=path.join(root,id+'.json');
 const st=fs.lstatSync(f);if(!fs.lstatSync(root).isDirectory()||!st.isFile()||st.nlink!==1||st.size>32_000_000)throw new Error('Completed Master run unavailable');
 const run=JSON.parse(fs.readFileSync(f,'utf8')) as RunRecord;if(run.id!==id||!terminalMaster(run)||!exportMasterAllure(root,run))throw new Error('Completed Master run unavailable');return generateAllure(root,id,true);
}
