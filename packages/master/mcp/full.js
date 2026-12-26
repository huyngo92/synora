/** Full Access bridge. Only the root gateway may supply the protected
 * request transport and operator-local policy. No direct HTTP or run files. */
const FILE=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,110}\.ya?ml$/i;
const ID=/^[A-Za-z0-9_-]{1,100}$/;
const HASH=/^[a-f0-9]{64}$/;
const ENV=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const PROD=/(?:^|[._-])(?:prod(?:uction)?|prd|live)(?:\d+)?(?:$|[._-])/i;
const STATES=new Set(['queued','running','pass','fail','cancelled']);
const COUNTS=['pending','running','pass','fail','skip','disabled','cancelled'];
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.getPrototypeOf(v)===Object.prototype;
const strict=(v,keys)=>object(v)&&Object.keys(v).every(k=>keys.includes(k));
const schema=(properties={},required=[])=>({type:'object',properties,required,additionalProperties:false});
const idSpec={type:'string',pattern:ID.source};
const deny=()=>{throw Error('Master Full Access request rejected');};
function safeList(value){
  if(!object(value)||!Array.isArray(value.scenarios)||value.scenarios.length>500)deny();
  return {scenarios:value.scenarios.map(x=>{
    if(!object(x)||typeof x.file!=='string'||!FILE.test(x.file)||typeof x.sha256!=='string'||!HASH.test(x.sha256)||
      !Array.isArray(x.stepIds)||!x.stepIds.length||x.stepIds.length>500||x.stepIds.some(id=>typeof id!=='string'||!ID.test(id)))deny();
    return {file:x.file,sha256:x.sha256,stepIds:[...x.stepIds]};
  })};
}
function summary(v,expected){
  if(!object(v)||typeof v.id!=='string'||!ID.test(v.id)||(expected&&v.id!==expected)||!STATES.has(v.state)||
     !object(v.counts)||!Number.isInteger(v.totalSteps)||v.totalSteps<0||v.totalSteps>500)deny();
  const counts={};
  for(const k of COUNTS){const n=v.counts[k]??0;if(!Number.isInteger(n)||n<0||n>500)deny();counts[k]=n;}
  if(Object.values(counts).reduce((a,b)=>a+b,0)!==v.totalSteps)deny();
  return {runId:v.id,state:v.state,totalSteps:v.totalSteps,counts};
}
export function createFullTools({projectRoot,policy,request}={}){
  if(typeof projectRoot!=='string'||typeof request!=='function'||!object(policy)||policy.enabled!==true||
     policy.isolatedWorkflowProjectApproved!==true||typeof policy.aiToken!=='string'||!HASH.test(policy.aiToken)||typeof policy.environment!=='string'||!ENV.test(policy.environment)||PROD.test(policy.environment)||
     typeof policy.studioOrigin!=='string'||!/^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}$/.test(policy.studioOrigin)||
     Number(policy.studioOrigin.split(':').at(-1))<1024||Number(policy.studioOrigin.split(':').at(-1))>65535)deny();
  const env=policy.environment,owned=new Set();
  const ownedId=id=>{if(typeof id!=='string'||!ID.test(id)||!owned.has(id))deny();return id;};
  return [
    {name:'master_full_list',readOnly:true,description:'List eligible saved Master scenario filenames, hashes and enabled step ids for operator-selected test environment. No YAML or raw values.',inputSchema:schema(),handler:async args=>{
      if(!strict(args,[]))deny();return safeList(await request('POST','/api/ai/full/list',{environment:env}));
    }},
    {name:'master_full_run',readOnly:false,description:'Run an exact saved Master scenario on the approved isolated test project via native Studio. This can mutate test data. No raw YAML or target/data overrides; choose a filename and hash from master_full_list.',inputSchema:schema({
      file:{type:'string',pattern:FILE.source},expectedSha256:{type:'string',pattern:HASH.source},
      only:{type:'array',minItems:1,maxItems:100,uniqueItems:true,items:idSpec}
    },['file','expectedSha256']),handler:async args=>{
      if(!strict(args,['file','expectedSha256','only'])||typeof args.file!=='string'||!FILE.test(args.file)||
         typeof args.expectedSha256!=='string'||!HASH.test(args.expectedSha256)||owned.size>=200||
         (args.only!==undefined&&(!Array.isArray(args.only)||!args.only.length||args.only.length>100||
           args.only.some(x=>typeof x!=='string'||!ID.test(x))||new Set(args.only).size!==args.only.length)))deny();
      const r=summary(await request('POST','/api/ai/full/run',{file:args.file,expectedSha256:args.expectedSha256,environment:env,...(args.only?{only:args.only}:{})}));
      if(owned.has(r.runId))deny();owned.add(r.runId);return r;
    }},
    {name:'master_full_status',readOnly:true,description:'Return bounded aggregate status of a Master Full Access run created in this MCP session. No reports, variables, rows or logs.',inputSchema:schema({runId:idSpec},['runId']),handler:async args=>{
      if(!strict(args,['runId']))deny();const id=ownedId(args.runId);
      return summary(await request('GET','/api/ai/full/run/'+id+'/status'),id);
    }},
    {name:'master_full_cancel',readOnly:false,description:'Request native cancellation of a Master Full Access run created in this MCP session. Cancellation is not a rollback.',inputSchema:schema({runId:idSpec},['runId']),handler:async args=>{
      if(!strict(args,['runId']))deny();const id=ownedId(args.runId);
      const r=await request('DELETE','/api/ai/full/run/'+id);if(!object(r)||r.id!==id||typeof r.cancelRequested!=='boolean')deny();
      return {runId:id,cancelRequested:r.cancelRequested};
    }}
  ];
}
