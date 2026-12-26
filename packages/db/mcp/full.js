// A separate pre-approved, dedicated-test Studio execution bridge.
// Only the gateway supplies the private policy and identity-verifying transport.
const idPattern=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const assetPattern=/^[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/;
const environmentPattern=/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
const productionTag=/(?:^|[._-])(?:prod(?:uction)?[0-9]*|live[0-9]*)(?:$|[._-])/i;
const schema=(properties,required)=>({type:'object',properties,required,additionalProperties:false});
const asset={type:'string',minLength:1,maxLength:200,pattern:assetPattern.source};
const id={type:'string',pattern:idPattern.source};
const validAsset=(s,ext)=>typeof s==='string'&&s===s.trim()&&s.length<=200&&assetPattern.test(s)&&ext.test(s)&&s.split('/').every(x=>x!=='.'&&x!=='..');
const count=x=>Number.isInteger(x)&&x>=0&&x<=1000;
const ownedLimit=1000;
function safeSummary(response){
 if(!response||typeof response.runId!=='string'||response.runId!==response.runId.trim()||!idPattern.test(response.runId)||!['queued','running','done','error'].includes(response.status)||typeof response.cancelled!=='boolean'||
   !['selectedCount','totalCount','completedCount','passCount','failCount'].every(k=>count(response[k]))||
   response.selectedCount>response.totalCount||response.completedCount>response.selectedCount||response.passCount+response.failCount!==response.completedCount)throw Error('Invalid DB Studio status');
 const result={runId:response.runId,status:response.status,cancelled:response.cancelled};
 for(const k of ['selectedCount','totalCount','completedCount','passCount','failCount'])result[k]=response[k];
 if(Number.isInteger(response.exitCode)&&response.exitCode>=0&&response.exitCode<=255)result.exitCode=response.exitCode;
 if(Number.isInteger(response.queuePosition)&&response.queuePosition>=1&&response.queuePosition<=100000)result.queuePosition=response.queuePosition;
 return result;
}
export function createFullTools({projectRoot,policy,request}={}){
 if(policy?.enabled!==true)return [];
 // The transport is not constructed here: the gateway verifies the real project identity,
 // uses the private approved origin, and bounds all JSON. No URL/path/method overrides accepted from AI.
 if(typeof projectRoot!=='string'||typeof request!=='function'||typeof policy.studioOrigin!=='string'||
   !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(policy.studioOrigin)||
   Number(new URL(policy.studioOrigin).port||80)>65535||
   typeof policy.aiToken!=='string'||!(/^[a-f0-9]{64}$/).test(policy.aiToken)||
   typeof policy.environment!=='string'||policy.environment!==policy.environment.trim()||!environmentPattern.test(policy.environment)||productionTag.test(policy.environment))throw Error('Invalid DB Full Access operator policy');
 const environment=policy.environment;
 const owned=new Set();let pending=0;
 function own(runId){if(typeof runId!=='string'||!idPattern.test(runId)||!owned.has(runId))throw Error('Run not owned by this MCP session');return runId;}
 function exactArgs(args,allowed){if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).some(k=>!allowed.includes(k)))throw Error('Invalid DB Full Access arguments');}
 return [
  {name:'db_full_list',description:'List active DB Studio suites explicitly assigned only to this owner-approved test environment. Returns suite IDs and script counts only.',
   inputSchema:schema({},[]),handler:async args=>{exactArgs(args,[]);const result=await request('POST','/api/ai/full/list',{environment});
    if(!result||!Array.isArray(result.suites)||result.suites.length>100||typeof result.truncated!=='boolean'||
      result.suites.some(s=>!validAsset(s.suiteId,/\.ya?ml$/i)||!count(s.scriptCount)||s.scriptCount<1))throw Error('Invalid DB Studio suite list');
    return {suites:result.suites.map(s=>({suiteId:s.suiteId,scriptCount:s.scriptCount})),truncated:result.truncated};}},
  {name:'db_full_run',description:'FULL ACCESS: enqueue an explicitly environment-labelled native DB Studio suite on the owner-approved dedicated test project. Executes configured SQL including writes where the normal runner allows them. Omit scriptIds to run the entire suite. No environment, connection, SQL, dataset or variable override.',
   inputSchema:schema({suiteId:{...asset,description:'Existing suite ID relative to the suites folder'},scriptIds:{type:'array',minItems:1,maxItems:1000,uniqueItems:true,items:asset,description:'Optional existing script IDs, relative to scripts folder'}},['suiteId']),
   handler:async args=>{
    exactArgs(args,['suiteId','scriptIds']);
    if(!validAsset(args.suiteId,/\.ya?ml$/i)||args.scriptIds!==undefined&&(!Array.isArray(args.scriptIds)||!args.scriptIds.length||args.scriptIds.length>1000||
      new Set(args.scriptIds).size!==args.scriptIds.length||args.scriptIds.some(s=>!validAsset(s,/\.(sql|json)$/i)||/\.data\.json$/i.test(s))))throw Error('Invalid DB Full Access suite selection');
    if(owned.size+pending>=ownedLimit)throw Error('MCP session run limit reached');
    const body={suiteId:args.suiteId,environment};
    if(args.scriptIds!==undefined)body.scriptIds=args.scriptIds.slice();
    pending++;try{const result=safeSummary(await request('POST','/api/ai/full/run',body));owned.add(result.runId);return result;}finally{pending--;}
   }},
  {name:'db_full_status',description:'Return bounded counts and status for a DB run submitted by this MCP session; never returns queries, rows, logs or connection details.',
   inputSchema:schema({runId:id},['runId']),handler:async args=>{exactArgs(args,['runId']);const runId=own(args.runId);
    const result=safeSummary(await request('GET','/api/ai/full/run/'+runId+'/status'));
    if(result.runId!==runId)throw Error('Unexpected DB Studio run');return result;}},
  {name:'db_full_cancel',description:'Request cooperative cancellation of this MCP session’s DB run. Previously committed statements are not undone.',
   inputSchema:schema({runId:id},['runId']),handler:async args=>{exactArgs(args,['runId']);const runId=own(args.runId);
    const result=safeSummary(await request('DELETE','/api/ai/full/run/'+runId));
    if(result.runId!==runId)throw Error('Unexpected DB Studio run');return result;}}
 ];
}
