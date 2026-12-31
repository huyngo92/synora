import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {ROOT,RESULTS,PACKAGE_ROOT} from '../paths';
import type {Summary,Status} from './report';
import {manualAlias,manualTraceSchema,manualPlanSchema,ManualTrace,ManualPlan} from '../schema/manual';
import {CaseMediaKind,validMedia,MAX_VIDEO_BYTES,MAX_SCREEN_BYTES,MAX_REPORT_BYTES} from './case-evidence';

const uuidPattern=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const resultPattern=/^[a-f0-9-]{36}-result\.json$/;
const attachmentPattern=/^[a-f0-9-]{36}-attachment\.(png|mp4|txt|json)$/;
const allowedCommands=new Set(['launchApp','stopApp','back','hideKeyboard','tapOn','inputText','clearText','swipe','scrollUntilVisible','assertVisible','assertNotVisible','assertText','waitFor','runFlow','runScript','takeScreenshot']);
const commandLabels:Record<string,string>={launchApp:'Launch app',stopApp:'Stop app',back:'Navigate back',hideKeyboard:'Hide keyboard',tapOn:'Tap element',inputText:'Enter text (value hidden)',clearText:'Clear field',swipe:'Swipe screen',scrollUntilVisible:'Scroll to element',assertVisible:'Verify element visible',assertNotVisible:'Verify element hidden',assertText:'Verify expected text (value hidden)',waitFor:'Wait for element',runFlow:'Run nested flow',runScript:'Run approved helper',takeScreenshot:'Capture approved screenshot'};
const validId=(v:unknown)=>typeof v==='string'&&/^[A-Za-z][A-Za-z0-9_.-]{0,159}$/.test(v)?v:undefined;
const categories=new Set(['assertion','execution','configuration','timeout','cancelled','unavailable']);
const category=(value:unknown,status:Status)=>typeof value==='string'&&categories.has(value)?value:status==='failed'?'assertion':status==='cancelled'?'cancelled':status==='error'?'execution':'';
const safeStatus=(status:Status)=>status==='passed'?'passed':status==='failed'?'failed':status==='error'?'broken':'skipped';
const reason=(status:Status,failure?:unknown)=>failure==='unavailable'?'Blocked: required precondition unavailable; business assertion not executed':status==='failed'?'Assertion failed':status==='error'?'Configuration, driver or lifecycle error':status==='cancelled'?'Cancelled / not executed':'';
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
const time=(s:string|undefined)=>s&&Number.isFinite(Date.parse(s))?Date.parse(s):0;
export interface AllureEvidence {stepId?:string;file:string;kind?:CaseMediaKind}
function checkedRunDir(id:string){
  if(!uuidPattern.test(id))throw new Error('Invalid Allure run ID');
  const dir=path.join(RESULTS,id);
  if(!fs.lstatSync(RESULTS).isDirectory()||!fs.lstatSync(dir).isDirectory())throw new Error('Invalid Allure report directory');
  return dir;
}
function resultDir(id:string){const dir=path.join(checkedRunDir(id),'allure-results');if(!fs.lstatSync(dir).isDirectory())throw new Error('Allure results unavailable');return dir;}
export function allureLink(id:string){try{if(fs.readdirSync(resultDir(id)).some(f=>resultPattern.test(f)))return '/reports/'+id+'/allure.html';}catch{/* No generated results for older runs. */}return undefined;}
function plain(value:unknown,limit=200){return typeof value==='string'?value.replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,limit):'';}
const manualKey=(m:ManualTrace)=>m.workbook+' | Sheet '+m.sheet+' | Row '+m.row+' | No '+m.caseNo;
const md=(value:unknown)=>typeof value==='string'?value.replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]!)).replace(/[\\`*_{}\[\]()#!|]/g,'\\$&'):'';
function manualDescription(manual:ManualTrace|undefined,plan:ManualPlan|undefined,variantId:string){
  const lines:string[]=[];
  if(manual){
    lines.push('### Manual TestPlan reference','Manual testcase: No. '+manual.caseNo+' ('+manualAlias(manual.caseNo)+' · alias from No)', 'Workbook: '+md(manual.workbook),'Sheet: '+md(manual.sheet)+' · Row: '+manual.row,
      ...(manual.sourceId?['Source testcase ID: '+md(manual.sourceId)]:['Source testcase ID: not assigned in source; link by workbook / sheet / row / No.']),
      ...(manual.funcId?['BRS Func ID (not ADO ID): '+md(manual.funcId)]:[]),
      'Automation variant ID: '+md(variantId),'Manual summary: '+md(manual.title),'Variant scope: '+md(manual.variant.scope),'Coverage classification: '+manual.variant.coverage,
      '#### Preconditions / test data (manual source)',md(manual.precondition).replace(/\n/g,'  \n'),
      '#### Manual testcase steps',manual.steps.map((step,i)=>(i+1)+'. '+md(step)).join('\n'),
      '#### Manual expected results',manual.expected.map(v=>'- '+md(v).replace(/\n/g,'  \n  ')).join('\n'),
      '#### Automation step mapping (planned references, not execution verdicts)',
      manual.mapping.map(m=>'- '+m.automationStep+' · '+(m.manualSteps.length?'Manual '+m.manualSteps.join(', '):'Automation-only')+': '+md(m.comment)+'  \n  Expected: '+md(m.expected).replace(/\n/g,'  \n  ')).join('\n'),
      '#### Coverage limitations',manual.variant.limitations.map(v=>'- '+md(v)).join('\n'));
  }
  if(plan){
    lines.push('### Manual suite scope',md(plan.scope),'Distinct manual rows in scope: '+(plan.sourceCaseCount-plan.excluded.length)+' / '+plan.sourceCaseCount+'. Automation variants and device instances are not separate manual cases.',
      ...(plan.excluded.length?['Manual cases outside this suite:',plan.excluded.map(x=>'- '+manualAlias(x.caseNo)+' · Sheet '+md(plan.sheet)+' row '+x.row+' · '+md(x.reason)).join('\n')]:[]));
  }
  return lines;
}
function makeResult(summary:Summary,destination:string,evidence:AllureEvidence[],budget:{remaining:number},suite?:string,slot?:number,matrix?:Summary['matrix'],plan?:ManualPlan){
  const uuid=randomUUID(),start=time(summary.startedAt),stop=Math.max(start,time(summary.endedAt));
  const name=plain(summary.name)||'Mobile flow',flowId=plain(summary.flowId)||'unknown',device=plain(summary.device)||'unknown';
  const parsedManual=manualTraceSchema.safeParse(summary.manual),manual=parsedManual.success?parsedManual.data:undefined;
  const parsedPlan=manualPlanSchema.safeParse(plan??summary.manualPlan),scopePlan=parsedPlan.success?parsedPlan.data:undefined;
  const mappings=new Map(manual?.mapping.map(m=>[m.automationStep,m])??[]);
  const identity=flowId==='unknown'?name:flowId,attachments=new Map<string,{name:string;type:string;source:string}[]>();
  const caseMedia:{name:string;type:string;source:string}[]=[];
  const omitted:string[]=[];
  for(const item of evidence){
    const kind=item.kind;
    if(kind!==undefined&&kind!=='screenshot'&&kind!=='video')continue;
    if(kind==='screenshot'?item.file!=='case-screenshot.png':kind==='video'?item.file!=='case-recording.mp4':!item.stepId||!/^[0-9_]+-[A-Za-z0-9_-]{1,80}\.png$/.test(item.file))continue;
    try{
      const original=path.join(checkedRunDir(summary.runId),item.file);
      const stat=fs.lstatSync(original);const cap=kind==='video'?MAX_VIDEO_BYTES:MAX_SCREEN_BYTES;
      if(!stat.isFile()||stat.nlink!==1||stat.size>cap)throw new Error('Invalid media');
      if(stat.size>budget.remaining){if(kind)omitted.push(kind+': report size limit');continue;}
      const bytes=fs.readFileSync(original);
      if(kind?!validMedia(bytes,kind):!bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))throw new Error('Invalid media');
      const source=randomUUID()+'-attachment.'+(kind==='video'?'mp4':'png');fs.writeFileSync(path.join(destination,source),bytes,{mode:0o600,flag:'wx'});budget.remaining-=bytes.length;
      if(kind)caseMedia.push({name:kind==='video'?'Case screen recording':'Case final screenshot',type:kind==='video'?'video/mp4':'image/png',source});
      else {const recorded=attachments.get(item.stepId!)??[];recorded.push({name:'Approved screenshot',type:'image/png',source});attachments.set(item.stepId!,recorded);}
    }catch{if(kind)omitted.push(kind+': unavailable or invalid');/* Never affect verdict. */}
  }
  let cursor=start;
  const steps=summary.steps.map(step=>{
    const stepStart=step.startedAtMs!==undefined&&Number.isFinite(step.startedAtMs)?step.startedAtMs:cursor;
    const end=stepStart+Math.max(0,step.durationMs);cursor=end;
    const command=allowedCommands.has(step.command)?step.command:'step';
    const ref=validId(step.selectorRef),scope=validId(step.flowScope),failure=category(step.failureCategory,step.status),mapping=mappings.get(step.id);
    return {name:plain(step.id,40)+' · '+(commandLabels[command]??'Execute step')+(ref?' · '+ref:'')+(mapping?' · '+plain(mapping.comment,120):''),status:safeStatus(step.status),stage:'finished',start:stepStart,stop:end,
      parameters:[{name:'Command',value:command},...(ref?[{name:'Selector reference',value:ref}]:[]),...(scope?[{name:'Flow section',value:scope}]:[]),...(mapping?[{name:'Manual step reference',value:mapping.manualSteps.length?mapping.manualSteps.join(', '):'Automation-only'},{name:'Action / comment',value:mapping.comment},{name:'Expected',value:mapping.expected}]:[]),{name:'Duration (ms)',excluded:true,value:String(Math.max(0,step.durationMs))},...(failure?[{name:'Failure category',excluded:true,value:failure}]:[])],
      ...(step.status==='passed'?{}:{statusDetails:{message:reason(step.status,step.failureCategory)}}),attachments:attachments.get(step.id)??[]};
  });
  const attach=(name:string,ext:'txt'|'json',payload:string)=>{
    const source=randomUUID()+'-attachment.'+ext;
    fs.writeFileSync(path.join(destination,source),payload,{flag:'wx',mode:0o600});
    return {name,source,type:ext==='txt'?'text/plain':'application/json'};
  };
  // Reconstruct a factual lifecycle/command log from the typed summary, not raw Appium output.
  const lifecycle=summary.sessionLifecycle;
  const log=['RUN '+safeStatus(summary.status),'Duration (ms): '+(stop-start),
    ...(lifecycle?['Session opened: '+lifecycle.opened,'Session closed: '+lifecycle.closed,'Lease released: '+lifecycle.leaseReleased,...(lifecycle.appRestarted!==undefined?['Target app restarted: '+lifecycle.appRestarted]:[]),...(lifecycle.appStopped!==undefined?['Target app stopped: '+lifecycle.appStopped]:[]),...(lifecycle.uncertain?['Lifecycle status uncertain; lease retained']:[])]:['Session lifecycle: not recorded']),
    ...summary.steps.map((step,i)=>'STEP '+(i+1)+' '+(allowedCommands.has(step.command)?step.command:'step')+' '+safeStatus(step.status)+' '+Math.max(0,step.durationMs)+' ms'+(category(step.failureCategory,step.status)?' ['+category(step.failureCategory,step.status)+']':'')),
    'END '+safeStatus(summary.status)].join('\n')+'\n';
  const executionEnvironment={runner:'Synora Mobile',runtime:'Node.js '+process.versions.node,deviceProfile:validId(summary.device)??'unavailable',platform:summary.platform??'unavailable',environment:validId(summary.environment)??'unavailable',dataset:validId(summary.dataset)??'unavailable'};
  const approvedCount=[...attachments.values()].reduce((total,items)=>total+items.length,0);
  const evidenceInfo={approvedScreenshots:approvedCount,policy:approvedCount?'Approved screenshots attached to their steps':'No approved step screenshot recorded',...(summary.caseEvidence?{caseCapture:summary.caseEvidence,mediaAttached:caseMedia.map(a=>a.name),omitted,recordingScope:'Reviewed safe business segment only; authentication excluded; native recording limited to 180 seconds.'}:{}),steps:summary.steps.map((step,i)=>({step:i+1,command:allowedCommands.has(step.command)?step.command:'step',status:safeStatus(step.status),durationMs:Math.max(0,step.durationMs),failureCategory:category(step.failureCategory,step.status)||undefined,approvedScreenshots:attachments.get(step.id)?.length??0}))};
  // This is an execution timeline, not a page-source/browser trace. Actual
  // values, coordinates, credentials and resolved input are intentionally absent.
  const timeline={version:1,kind:'mobile-execution-timeline',case:{flowId,device,phase:summary.phase??'case',status:safeStatus(summary.status),start,stop},steps:steps.map((step,i)=>({ordinal:i+1,id:summary.steps[i].id,command:summary.steps[i].command,startMs:step.start,stopMs:step.stop,expected:mappings.get(summary.steps[i].id)?.expected??commandLabels[summary.steps[i].command]??'Execute step',actual:step.status==='passed'?'Step completed':step.status==='failed'?'Assertion not met':step.status==='skipped'?'Not completed':'Execution unavailable',status:step.status,failureCategory:category(summary.steps[i].failureCategory,summary.steps[i].status)||undefined})),recording:summary.caseEvidence??null};
  const caseAttachments=[attach('Execution timeline','json',JSON.stringify(timeline,null,2)),attach('Sanitized execution log','txt',log),attach('Execution environment','json',JSON.stringify(executionEnvironment,null,2)),attach('Evidence manifest','json',JSON.stringify(evidenceInfo,null,2)),...caseMedia,...(manual?[attach('Manual testcase reference','json',JSON.stringify({manualAlias:manualAlias(manual.caseNo),manualSourceKey:manualKey(manual),automationVariantId:flowId,manual,...(scopePlan?{manualPlan:scopePlan}:{})},null,2))]:[])];
  const status=safeStatus(summary.status),result={uuid,historyId:hash(identity+'\0'+device+(summary.environment||summary.dataset?'\0'+(summary.environment??'')+'\0'+(summary.dataset??''):'')+(slot===undefined?'':'\0'+slot)),testCaseId:hash(identity),
    fullName:identity,name,status,stage:'finished',start,stop,steps,attachments:caseAttachments,
    description:['Mobile scenario: '+name,'Flow ID: '+flowId,'Device profile: '+device,...(summary.group?['Group: '+plain(summary.group)]:[]),...(summary.platform?['Platform: '+summary.platform]:[]),'Executed steps: '+summary.steps.length+(summary.plannedSteps!==undefined?' / '+summary.plannedSteps:''),'Duration (ms): '+(stop-start),...(matrix?['Matrix: '+matrix.completed+' / '+matrix.planned+' completed; '+matrix.notRun+' not run']:[]),'Input values and resolved selectors are intentionally not shown.',...manualDescription(manual,scopePlan,flowId)].join('\n\n'),
    ...(status==='passed'?{}:{statusDetails:{message:reason(summary.status,summary.failureCategory)}}),
    labels:[{name:'framework',value:'Synora Mobile'},{name:'language',value:'TypeScript'},{name:'suite',value:plain(suite??'Mobile flow')},{name:'subSuite',value:device},
      ...(manual?[{name:'manualCase',value:manualAlias(manual.caseNo)},{name:'manualCaseKey',value:manualKey(manual)},{name:'manualWorkbook',value:manual.workbook},{name:'manualSheet',value:manual.sheet},{name:'manualRow',value:String(manual.row)},...(manual.sourceId?[{name:'manualSourceId',value:manual.sourceId}]:[])]:[]),...(summary.phase?[{name:'tag',value:'Suite '+summary.phase}]:[]),...(summary.platform?[{name:'feature',value:summary.platform}]:[]),...(summary.group?[{name:'story',value:plain(summary.group)}]:[])],
    parameters:[...(summary.engine?[{name:'Engine',excluded:true,value:summary.engine.name+'@'+summary.engine.version+' · '+summary.engine.mode}]:[]),{name:'Flow ID',value:flowId},{name:'Device profile',value:device},...(manual?[{name:'Manual testcase',excluded:true,value:manualAlias(manual.caseNo)+' (No '+manual.caseNo+')'},{name:'Manual workbook',excluded:true,value:manual.workbook},{name:'Manual sheet / row',excluded:true,value:manual.sheet+' / '+manual.row},{name:'Manual source key',excluded:true,value:manualKey(manual)},{name:'Coverage classification',excluded:true,value:manual.variant.coverage},...(manual.funcId?[{name:'BRS Func ID',excluded:true,value:manual.funcId}]:[]),...(manual.sourceId?[{name:'Source testcase ID',excluded:true,value:manual.sourceId}]:[])]:[]),...(summary.environment?[{name:'Environment',value:plain(summary.environment,64)}]:[]),...(summary.dataset?[{name:'Dataset',value:plain(summary.dataset,64)}]:[]),...(summary.platform?[{name:'Platform',value:summary.platform}]:[]),...(summary.group?[{name:'Scenario group',value:plain(summary.group)}]:[]),{name:'Executed steps',excluded:true,value:String(summary.steps.length)},...(summary.plannedSteps!==undefined?[{name:'Planned steps',excluded:true,value:String(summary.plannedSteps)}]:[]),...(status==='passed'?[]:[{name:'Failure category',excluded:true,value:category(summary.failureCategory,summary.status)}]),...(matrix?[{name:'Matrix planned',excluded:true,value:String(matrix.planned)},{name:'Matrix completed',excluded:true,value:String(matrix.completed)},{name:'Matrix not run',excluded:true,value:String(matrix.notRun)}]:[]),...(slot===undefined?[]:[{name:'Matrix position',value:String(slot)}]),...(summary.caseEvidence?[{name:'Case screenshot',excluded:true,value:summary.caseEvidence.screenshot},{name:'Case screen recording',excluded:true,value:summary.caseEvidence.video}]:[])],
  };
  fs.writeFileSync(path.join(destination,uuid+'-result.json'),JSON.stringify(result,null,2),{mode:0o600,flag:'wx'});
}
/** No credentials, resolved variables, raw logs, driver errors, page source, or session IDs enter Allure. */
export function exportAllure(summary:Summary,evidence:AllureEvidence[],children?:Summary[]){
  const dir=checkedRunDir(summary.runId),destination=path.join(dir,'allure-results');
  fs.mkdirSync(destination,{mode:0o700}); // unique run; don't merge pre-existing artifacts
  try{
    const budget={remaining:MAX_REPORT_BYTES-20_000_000};
    if(children?.length){
      children.forEach((child,index)=>makeResult(child,destination,child.allureEvidence??[],budget,summary.name,index+1,summary.matrix,summary.manualPlan));
      if(summary.status==='error'&&!children.some(c=>c.status==='error'))makeResult({...summary,steps:[]},destination,[],budget,summary.name,undefined,summary.matrix,summary.manualPlan);
    }else makeResult(summary,destination,evidence,budget);
    fs.writeFileSync(path.join(destination,'environment.properties'),'Runner=Synora Mobile\nReport=Allure 3\nRuntime=Node.js '+process.versions.node+'\n',{mode:0o600,flag:'wx'});
  }catch(error){fs.rmSync(destination,{recursive:true,force:true});throw error;}
  return allureLink(summary.runId);
}
function installedCli(){
  const root=path.resolve(path.dirname(require.resolve('allure')),'..');
  const pkg=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8'));
  const cli=path.join(root,'cli.js');
  if(pkg.name!=='allure'||!/^3\./.test(pkg.version)||!fs.statSync(cli).isFile())throw new Error('Allure 3 installation unavailable');
  return cli;
}
const command=promisify(execFile),pending=new Map<string,Promise<string>>();
async function generate(id:string,force:boolean){
  const dir=checkedRunDir(id),results=resultDir(id),target=path.join(dir,'allure.html');
  if(!force&&fs.existsSync(target)){if(!fs.lstatSync(target).isFile())throw new Error('Invalid Allure HTML path');return target;}
  const cli=installedCli(),temp=fs.mkdtempSync(path.join(dir,'.allure-build-'));
  try{
    // Validate all inputs and isolate generation from cwd config and environment providers.
    const input=path.join(temp,'allure-results'),output=path.join(temp,'out'),config=path.join(temp,'allurerc.json');fs.mkdirSync(input,{mode:0o700});
    let total=0,count=0;
    const entries=fs.readdirSync(results),referenced=new Set<string>();
    const checkRefs=(item:unknown)=>{
      if(!item||typeof item!=='object')throw new Error('Invalid Allure result');
      const node=item as {attachments?:unknown;steps?:unknown};
      if(node.attachments!==undefined){
        if(!Array.isArray(node.attachments))throw new Error('Invalid attachment references');
        for(const a of node.attachments){
          if(!a||typeof a.source!=='string'||!attachmentPattern.test(a.source)||!entries.includes(a.source))throw new Error('Invalid attachment source');
          const expected=a.source.endsWith('.png')?'image/png':a.source.endsWith('.mp4')?'video/mp4':a.source.endsWith('.txt')?'text/plain':'application/json';
          if(a.type!==expected||!['Approved screenshot','Case final screenshot','Case screen recording','Sanitized execution log','Execution environment','Evidence manifest','Manual testcase reference','Execution timeline'].includes(a.name))throw new Error('Invalid attachment type');
          if((a.name==='Case screen recording')!==(expected==='video/mp4')||a.name==='Case final screenshot'&&expected!=='image/png')throw new Error('Invalid media attachment type');
          referenced.add(a.source);
        }
      }
      if(node.steps!==undefined){if(!Array.isArray(node.steps))throw new Error('Invalid steps');for(const step of node.steps)checkRefs(step);}
    };
    for(const entry of entries){
      if(!resultPattern.test(entry)&&!attachmentPattern.test(entry)&&entry!=='environment.properties')throw new Error('Unexpected Allure result file');
      const source=path.join(results,entry),stat=fs.lstatSync(source);
      if(!stat.isFile()||stat.nlink!==1||stat.size>(entry.endsWith('.mp4')?MAX_VIDEO_BYTES:MAX_SCREEN_BYTES)||(total+=stat.size)>MAX_REPORT_BYTES)throw new Error('Invalid Allure result file');
      if(resultPattern.test(entry)){count++;checkRefs(JSON.parse(fs.readFileSync(source,'utf8')));}
    }
    for(const entry of entries){if(attachmentPattern.test(entry)&&!referenced.has(entry))throw new Error('Unreferenced attachment');
      const source=path.join(results,entry);
      if(entry.endsWith('.mp4')&&!validMedia(fs.readFileSync(source),'video'))throw new Error('Invalid video attachment');
      fs.copyFileSync(source,path.join(input,entry),fs.constants.COPYFILE_EXCL);
    }
    if(count===0)throw new Error('Allure results unavailable');
    fs.writeFileSync(config,'{}',{mode:0o600});
    // Do not inherit CRM secrets or integration/provider environment variables.
    await command(process.execPath,[cli,'awesome',input,'--config',config,'--cwd',temp,'--output',output,'--single-file','--report-name','Synora Mobile','--theme','light','--report-language','en'],{cwd:temp,env:{PATH:process.env.PATH??'',HOME:temp,TMPDIR:temp,GIT_CEILING_DIRECTORIES:dir,GIT_CONFIG_NOSYSTEM:'1',NO_COLOR:'1'},timeout:90_000,maxBuffer:1_000_000});
    const html=path.join(output,'index.html');if(!fs.lstatSync(html).isFile())throw new Error('Allure 3 did not produce index.html');
    fs.chmodSync(html,0o600);fs.renameSync(html,target);return target;
  }finally{fs.rmSync(temp,{recursive:true,force:true});}
}
export function generateAllure(id:string,force=false):Promise<string>{
  const existing=pending.get(id);if(existing)return existing;
  const promise=generate(id,force).catch(()=>{throw new Error('Allure 3 generation failed. Check local Node >=22.18.0, npm dependencies and results. The original HTML report is unchanged.');}).finally(()=>pending.delete(id));
  pending.set(id,promise);return promise;
}
