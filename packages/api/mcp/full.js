import fs from 'node:fs';
import Model from '../src/model.js';

const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const collectionIdPattern=/^[A-Za-z0-9_-]{1,500}$/;
const states=new Set(['queued','running','done','error']);
const fields=['totalRequests','passCount','failCount','errorCount','passRate','totalDuration'];
const object=(properties,required)=>({type:'object',properties,required,additionalProperties:false});
const string=(maxLength)=>({type:'string',minLength:1,maxLength});
const runId={type:'string',pattern:uuid.source};
const strict=(a,keys,required)=>{
  if(!a||typeof a!=='object'||Array.isArray(a)||Object.keys(a).some(k=>!keys.includes(k))||required.some(k=>!Object.hasOwn(a,k)))throw Error('Invalid API Full tool arguments');
};
function metric(x,max=1_000_000_000){return Number.isFinite(x)&&x>=0&&x<=max?x:undefined;}
function safeStatus(raw,expectedId){
  if(!raw||typeof raw!=='object'||!uuid.test(raw.id)||raw.id!==expectedId||!states.has(raw.status))throw Error('Invalid API status response');
  const result={runId:raw.id,status:raw.status};
  if(raw.cancelled===true)result.cancelled=true;
  if(raw.interrupted===true)result.interrupted=true;
  const queuePosition=metric(raw.queuePosition,100);
  if(queuePosition!==undefined&&Number.isInteger(queuePosition))result.queuePosition=queuePosition;
  if(raw.exitCode===null||Number.isInteger(raw.exitCode)&&raw.exitCode>=-255&&raw.exitCode<=255)result.exitCode=raw.exitCode;
  const summary={};
  if(raw.summary&&typeof raw.summary==='object'){
    for(const field of fields){const n=metric(raw.summary[field],field==='passRate'?100:1_000_000_000);if(n!==undefined)summary[field]=n}
  }
  if(Object.keys(summary).length)result.summary=summary;
  return result;
}

export function createFullTools({projectRoot,policy,request}={}){
  if(!policy||policy.enabled!==true||!Object.hasOwn(policy,'environment')||typeof policy.environment!=='string'||policy.environment.length>100||/[\x00-\x1f\x7f]/.test(policy.environment)||typeof request!=='function')throw Error('Valid operator API Full policy required');
  const root=fs.realpathSync(projectRoot);Model.safe(root,root,'dir');
  const environment=policy.environment;
  if(environment===''&&policy.allowNoEnvironment!==true)throw Error('Explicit operator allowNoEnvironment required');
  const maxIterations=policy.maxIterations===undefined?100:policy.maxIterations;
  if(!Number.isInteger(maxIterations)||maxIterations<1||maxIterations>10000)throw Error('Invalid API policy iteration limit');
  const owned=new Set(),maxOwnedRuns=1000;
  const runKeys=['collectionId','taskFilter','dataFilePath','iterationCount','parallel'];
  const runSchema=object({
    collectionId:{type:'string',pattern:collectionIdPattern.source},
    taskFilter:string(400),dataFilePath:string(400),
    iterationCount:{type:'integer',minimum:1,maximum:maxIterations},parallel:{type:'boolean'}
  },['collectionId']);
  const idSchema=object({runId},['runId']);
  function requireOwned(args){
    strict(args,['runId'],['runId']);
    if(typeof args.runId!=='string'||!uuid.test(args.runId)||!owned.has(args.runId))throw Error('Run not owned by this API Full session');
    return args.runId;
  }
  function prepare(args){
    strict(args,runKeys,['collectionId']);
    if(typeof args.collectionId!=='string'||!collectionIdPattern.test(args.collectionId))throw Error('Invalid collection');
    for(const key of ['taskFilter','dataFilePath'])if(Object.hasOwn(args,key)&&(typeof args[key]!=='string'||!args[key]||args[key].length>400||/[\x00-\x1f\x7f]/.test(args[key])))throw Error('Invalid collection scope');
    if(Object.hasOwn(args,'parallel')&&typeof args.parallel!=='boolean')throw Error('Invalid parallel flag');
    if(Object.hasOwn(args,'iterationCount')&&(!Number.isInteger(args.iterationCount)||args.iterationCount<1||args.iterationCount>maxIterations))throw Error('Iteration count exceeds approval limit');
    // A data-driven run must specify the intended number of iterations instead of
    // silently consuming an arbitrarily long file.
    if(args.dataFilePath&&!Object.hasOwn(args,'iterationCount'))throw Error('Explicit iteration count required with dataset');
    if(!args.dataFilePath&&(Object.hasOwn(args,'iterationCount')||args.parallel===true))throw Error('Select dataset for iterations or parallel');
    const collection=Model.listCollections(root).find(c=>c.id===args.collectionId);
    if(!collection)throw Error('Approved project collection unavailable');
    const config={collectionId:args.collectionId,environment,insecure:false};
    for(const key of runKeys.slice(1))if(Object.hasOwn(args,key))config[key]=args[key];
    // Native preflight checks active state, exact environment, scope, dataset and
    // the safe collection tree without reading environment contents or executing.
    try{Model.argsFor(root,collection,config,'report.json')}catch{throw Error('Invalid approved collection, environment, scope or dataset')}
    return config;
  }
  return [
    {name:'api_full_run',description:'Run an existing collection or selected task through the operator-approved local API Studio and pinned environment. May modify test environment data. Datasets need an explicit bounded iteration count.',inputSchema:runSchema,annotations:{readOnlyHint:false,destructiveHint:true},async handler(args){
      if(owned.size>=maxOwnedRuns)throw Error('Session run ownership limit reached');
      const config=prepare(args);
      let raw;try{raw=await request('POST','/api/ai/full/run',config)}catch{throw Error('API Studio run submission outcome unknown; inspect local Studio before retrying')}
      if(!raw||typeof raw.id!=='string'||!uuid.test(raw.id))throw Error('API Studio run submission outcome unknown; inspect local Studio');
      owned.add(raw.id);return safeStatus(raw,raw.id);
    }},
    {name:'api_full_status',description:'Get normalized progress and result counts for an API run launched by this Full session. No raw responses, logs or credentials.',inputSchema:idSchema,annotations:{readOnlyHint:true},async handler(args){
      const id=requireOwned(args);
      try{return safeStatus(await request('GET','/api/ai/full/run/'+id+'/status'),id)}catch{throw Error('API Studio status unavailable')}
    }},
    {name:'api_full_cancel',description:'Cancel a queued/running API test launched by this Full session. Does not roll back changes already made.',inputSchema:idSchema,annotations:{readOnlyHint:false,destructiveHint:true},async handler(args){
      const id=requireOwned(args);
      let raw;try{raw=await request('DELETE','/api/ai/full/run/'+id)}catch{throw Error('API Studio cancellation outcome unknown; inspect local Studio')}
      if(raw?.ok!==true)throw Error('API Studio cancellation not confirmed');
      return {runId:id,cancelRequested:true};
    }}
  ];
}
