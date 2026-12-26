/**
 * Operator-approved native Mobile Studio execution bridge.
 * Root gateway owns the immutable policy, identity verification and run budget.
 * This adapter exposes only eligible artifact/profile identifiers and bounded
 * status counts; actual app interactions are performed by the native runner.
 */
const own=(o,k)=>Object.hasOwn(o,k);
const allowed=(o,keys)=>!!o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).every(k=>keys.includes(k));
const blocked=()=>{throw Error('Mobile Full Access selection rejected');};
const liveName=/(?:^|[-_.])(?:prod(?:uction)?|live)(?:$|[-_.]|\d)/i;
const smallId=x=>typeof x==='string'&&/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(x);
const profileId=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,159}$/.test(x);
const part=x=>/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(x)&&!/(?:^|[._-])(?:draft|local|private|secrets?|credentials?|auth-secrets?|tokens?|passwords?|backup)(?:[._-]|$)/i.test(x);
const yamlId=x=>typeof x==='string'&&x.length<=240&&/\.ya?ml$/.test(x)&&x.split('/').every(part);
const flowId=x=>yamlId(x)&&!x.toLowerCase().startsWith('suites/')&&!x.toLowerCase().startsWith('common/legacy/');
const suiteId=x=>yamlId(x)&&x.startsWith('suites/');
const caseId=x=>typeof x==='string'&&/^[A-Za-z0-9_.:/-]{1,200}$/.test(x);
const runId=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(x);
const statusNames=new Set(['queued','running','passed','failed','error','cancelled']);
const schema=(properties,required=[])=>({type:'object',properties,required,additionalProperties:false});
const text=(max)=>({type:'string',minLength:1,maxLength:max});
const array=(items,max)=>({type:'array',items,minItems:1,maxItems:max,uniqueItems:true});
function cfg(p){
  if(!allowed(p,['enabled','studioOrigin','environment','devices','allowAllDevices','aiToken'])||
    p.enabled!==true||typeof p.studioOrigin!=='string'||!/^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}$/.test(p.studioOrigin)||
    Number(p.studioOrigin.split(':').at(-1))<1024||Number(p.studioOrigin.split(':').at(-1))>65535||
    !smallId(p.environment)||liveName.test(p.environment)||typeof p.aiToken!=='string'||!/^[0-9a-f]{64}$/.test(p.aiToken))blocked();
  const all=p.allowAllDevices===true;
  if(all){
    if(own(p,'devices'))blocked();
  }else if(!Array.isArray(p.devices)||!p.devices.length||p.devices.length>100||
    !p.devices.every(profileId)||new Set(p.devices).size!==p.devices.length||own(p,'allowAllDevices')&&p.allowAllDevices!==false)blocked();
  return {environment:p.environment,allowed:all?null:new Set(p.devices)};
}
function listIds(xs,check,max){
  if(!Array.isArray(xs)||xs.length>max||!xs.every(check)||new Set(xs).size!==xs.length)blocked();
  return xs;
}
function safeList(raw,p){
  if(!raw||!Array.isArray(raw.devices)||!Array.isArray(raw.flows)||!Array.isArray(raw.suites)||
    raw.devices.length>500||raw.flows.length>5000||raw.suites.length>1000)blocked();
  const envs=listIds(raw.environments,smallId,500);
  if(!envs.includes(p.environment))blocked();
  const deviceRows=raw.devices.map(x=>{
    if(!x||!profileId(x.id)||!['android','ios'].includes(x.platform))blocked();
    return {id:x.id,platform:x.platform};
  });
  if(new Set(deviceRows.map(x=>x.id)).size!==deviceRows.length)blocked();
  const devices=deviceRows.filter(x=>!p.allowed||p.allowed.has(x.id));
  const ids=new Set(devices.map(x=>x.id));
  const flows=listIds(raw.flows.map(x=>x?.id),flowId,5000);
  const suites=raw.suites.map(x=>{
    if(!x||!suiteId(x.id)||!smallId(x.environment))blocked();
    const declared=listIds(x.devices,profileId,100);
    const enabled=listIds(x.caseIds,caseId,1000);
    return {id:x.id,environment:x.environment,devices:declared.filter(d=>ids.has(d)),caseIds:enabled};
  }).filter(x=>x.environment===p.environment&&x.devices.length>0&&x.caseIds.length>0);
  if(new Set(suites.map(s=>s.id)).size!==suites.length)blocked();
  return {environment:p.environment,devices,flows,suites};
}
function safeStatus(raw,id){
  if(!raw||raw.runId!==id||!statusNames.has(raw.status)||!['flow','suite'].includes(raw.kind)||!raw.counts||typeof raw.counts!=='object')blocked();
  const counts={};
  for(const k of ['total','queued','running','passed','failed','error','cancelled','notRun','completed']){
    const n=raw.counts[k];
    if(!Number.isInteger(n)||n<0||n>1_000_000)blocked();
    counts[k]=n;
  }
  return {runId:id,kind:raw.kind,status:raw.status,counts};
}
export function createFullTools({projectRoot,policy,request}={}){
  if(typeof projectRoot!=='string'||typeof request!=='function')blocked();
  const p=cfg(policy),owned=new Set();
  const list=async()=>safeList(await request('GET','/api/ai/full/list'),p);
  function requireOwned(id){if(!runId(id)||!owned.has(id))blocked();return id;}
  async function run(args){
    if(!allowed(args,['flow','suite','device','devices','selectedCaseIds'])||
      Boolean(args.flow)===Boolean(args.suite)||Boolean(args.device)===Boolean(args.devices)||
      args.flow!==undefined&&!flowId(args.flow)||args.suite!==undefined&&!suiteId(args.suite)||
      args.device!==undefined&&!profileId(args.device))blocked();
    const requested=args.device?[args.device]:listIds(args.devices,profileId,8);
    const selected=args.selectedCaseIds===undefined?undefined:listIds(args.selectedCaseIds,caseId,1000);
    if(args.flow&&(args.devices||selected))blocked();
    const info=await list(),eligible=new Set(info.devices.map(x=>x.id));
    if(requested.some(d=>!eligible.has(d)))blocked();
    if(args.flow&&!info.flows.includes(args.flow))blocked();
    if(args.suite){
      const s=info.suites.find(x=>x.id===args.suite);
      if(!s||requested.some(d=>!s.devices.includes(d))||selected?.some(c=>!s.caseIds.includes(c)))blocked();
    }
    if(owned.size>=200)blocked();
    // Never forward arbitrary input, env values, credentials, dataset/user
    // selection, debug toggles or evidence controls from AI arguments.
    const body={...(args.flow?{flow:args.flow}:{suite:args.suite}),...(args.device?{device:args.device}:{devices:requested}),env:p.environment,...(selected?{selectedCaseIds:selected}:{})};
    const raw=await request('POST','/api/ai/full/run',body);
    if(!raw||!runId(raw.runId)||owned.has(raw.runId))blocked();
    owned.add(raw.runId);
    return {runId:raw.runId,status:'queued',environment:p.environment,deviceCount:requested.length};
  }
  return [
    {name:'mobile_full_list',readOnly:true,description:'List eligible configured test devices, published flow IDs and active declared suites for the approved Mobile Full Access environment. No source, account or report data.',inputSchema:schema({}),handler:list},
    {name:'mobile_full_run',readOnly:false,description:'Queue a native Mobile flow or suite on explicitly selected, preapproved test devices and the operator environment. Full app interactions MAY change test data. No AI data, credential, dataset or user overrides.',inputSchema:schema({flow:text(240),suite:text(240),device:text(160),devices:array(text(160),8),selectedCaseIds:array(text(200),1000)}),handler:run},
    {name:'mobile_full_status',readOnly:true,description:'Read bounded native run status/counts for a run submitted by this Full Access bridge session. No raw logs or evidence.',inputSchema:schema({runId:text(36)},['runId']),handler:async ({runId:id})=>safeStatus(await request('GET','/api/ai/full/run/'+requireOwned(id)+'/status'),id)},
    {name:'mobile_full_cancel',readOnly:false,description:'Request cancellation only for a native run submitted by this Full Access bridge session. Completed app actions are not rolled back.',inputSchema:schema({runId:text(36)},['runId']),handler:async ({runId:id})=>{const r=await request('DELETE','/api/ai/full/run/'+requireOwned(id));if(r?.ok!==true)blocked();return {runId:id,cancelRequested:true};}}
  ];
}
