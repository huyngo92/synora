'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http'),{spawnSync}=require('node:child_process');
const {makeServer}=require('../src/server');
const {setTimeout:sleep}=require('node:timers/promises');

async function prepare(t){
  const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'api-full-')),dir=path.join(root,'automation','demo');
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(path.join(dir,'environments'),{recursive:true});
  fs.writeFileSync(path.join(dir,'bruno.json'),JSON.stringify({version:'1',name:'Demo fixture',type:'collection'}));
  fs.writeFileSync(path.join(dir,'submit.bru'),[
    'meta {','  name: Submit fixture','  type: http','  seq: 1','}',
    'post {','  url: {{baseUrl}}/submit','  body: json','  auth: none','}',
    'body:json {','  {"label": "sample"}','}',
    'assert {','  res.status: eq 201','}',''
  ].join('\n'));
  fs.writeFileSync(path.join(dir,'dataset.json'),'[{"fixture":"sample"}]');
  fs.writeFileSync(path.join(dir,'environments','synthetic.bru'),'vars {\n  baseUrl: http://127.0.0.1:1\n}\n');
  fs.writeFileSync(path.join(dir,'environments','other.bru'),'vars {\n  baseUrl: http://127.0.0.1:1\n}\n');
  const collectionId=Buffer.from('automation/demo').toString('base64url');
  const {createFullTools}=await import('@synora-test/api/mcp/full');
  return {root,dir,collectionId,createFullTools};
}
async function listen(t,server){
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>new Promise(r=>{server.closeAllConnections();server.close(r)}));
  return 'http://127.0.0.1:'+server.address().port;
}
async function guardedStudio(t,root,options={}){
  let app;
  const origin=await listen(t,http.createServer((q,r)=>app(q,r)));
  const token=crypto.randomBytes(32).toString('hex');
  const engine={enabled:true,studioOrigin:origin,environment:'synthetic',maxIterations:2,aiToken:token};
  const policy={version:1,projectRoot:root,environment:'synthetic',approvedTestEnvironment:true,fullAccessApproved:true,allConfiguredTargetsAreTest:true,maxRuns:20,engines:{api:engine}};
  const file=path.join(root,'synora.ai.local.json');
  fs.writeFileSync(file,JSON.stringify(policy),{mode:0o600,flag:'wx'});
  const prior=process.env.SYNORA_AI_FULL_POLICY;process.env.SYNORA_AI_FULL_POLICY=file;
  t.after(()=>{if(prior===undefined)delete process.env.SYNORA_AI_FULL_POLICY;else process.env.SYNORA_AI_FULL_POLICY=prior});
  app=makeServer({project:root,...options}).app;
  return {origin,token,request:bridge(origin,token),policy:engine};
}
function toolsFor(createFullTools,root,policy,request){
  const defs=createFullTools({projectRoot:root,policy,request});
  assert.equal(defs.length,3);
  const lookup=name=>defs.find(t=>t.name===name);
  return (name,args)=>lookup(name).handler(args);
}
function bridge(origin,token){
  return async (method,route,body)=>{
    const response=await fetch(origin+route,{method,headers:{'content-type':'application/json',...(token?{'X-Synora-AI-Token':token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    if(!response.ok)throw Error('HTTP failure');
    return response.json();
  };
}
test('API Full validates operator environment, bounded scope/iterations and run ownership before transport',async t=>{
  const {root,collectionId,createFullTools}=await prepare(t),requests=[];
  const request=async (method,route,body)=>{requests.push({method,route,body});return {id:'12345678-1234-4234-8234-123456789abc',status:'queued',collectionName:'PRIVATE_SENTINEL',summary:{errorCount:0,rawBody:'PRIVATE_SENTINEL'}}};
  const policy={enabled:true,studioOrigin:'http://127.0.0.1:7733',environment:'synthetic',maxIterations:5};
  assert.throws(()=>createFullTools({projectRoot:root,policy:{...policy,enabled:false},request}));
  assert.throws(()=>createFullTools({projectRoot:root,policy:{...policy,environment:undefined},request}));
  assert.throws(()=>createFullTools({projectRoot:root,policy:{...policy,environment:''},request}));
  const invoke=toolsFor(createFullTools,root,policy,request);
  const bad=[
    {collectionId,environment:'other'},{collectionId,insecure:true},{collectionId,envVars:{token:'secret'}},
    {collectionId,taskFilter:'../escape.bru'},{collectionId,dataFilePath:'dataset.json'},
    {collectionId,dataFilePath:'../escape.json',iterationCount:1},{collectionId,dataFilePath:'dataset.json',iterationCount:6},
    {collectionId,iterationCount:1},{collectionId,parallel:true},{collectionId,parallel:'true'},
    {collectionId:'unknown'}
  ];
  for(const args of bad)await assert.rejects(invoke('api_full_run',args));
  const foreign='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  await assert.rejects(invoke('api_full_status',{runId:foreign}));
  await assert.rejects(invoke('api_full_cancel',{runId:foreign}));
  await assert.rejects(invoke('api_full_status',{runId:'../escape'}));
  assert.deepEqual(requests,[]);
  const result=await invoke('api_full_run',{collectionId,taskFilter:'submit.bru',dataFilePath:'dataset.json',iterationCount:2,parallel:true});
  assert.deepEqual(requests[0],{method:'POST',route:'/api/ai/full/run',body:{collectionId,environment:'synthetic',insecure:false,taskFilter:'submit.bru',dataFilePath:'dataset.json',iterationCount:2,parallel:true}});
  assert.ok(!JSON.stringify(result).includes('PRIVATE_SENTINEL'));
  assert.deepEqual(result,{runId:'12345678-1234-4234-8234-123456789abc',status:'queued',summary:{errorCount:0}});
});
test('API Full actual Studio identity, cancellation, and scoped status without running queued fixture',async t=>{
  const {root,collectionId,createFullTools}=await prepare(t);
  const {origin,request,policy}=await guardedStudio(t,root,{maxParallel:0});
  const identity=await bridge(origin)('GET','/api/ai/identity');
  assert.deepEqual(identity,{engine:'api',projectFingerprint:crypto.createHash('sha256').update(fs.realpathSync(root)).digest('hex')});
  const validBody={collectionId,environment:'synthetic',insecure:false};
  await assert.rejects(bridge(origin)('POST','/api/ai/full/run',validBody));
  await assert.rejects(bridge(origin,crypto.randomBytes(32).toString('hex'))('POST','/api/ai/full/run',validBody));
  await assert.rejects(request('POST','/api/ai/full/run',{collectionId,environment:'other',insecure:false}));
  await assert.rejects(request('POST','/api/ai/full/run',{collectionId,environment:'synthetic',insecure:true}));
  await assert.rejects(request('POST','/api/ai/full/run',{collectionId,environment:'synthetic',insecure:false,envVars:{token:'secret'}}));
  await assert.rejects(request('POST','/api/ai/full/run',{collectionId,environment:'synthetic',insecure:false,dataFilePath:'dataset.json',iterationCount:3}));
  await assert.rejects(request('POST','/api/ai/full/run',{collectionId,insecure:false}));
  const ordinary=await request('POST','/api/run',{collectionId,environment:'synthetic',taskFilter:'submit.bru'});
  await assert.rejects(request('GET','/api/ai/full/run/'+ordinary.id+'/status'));
  await assert.rejects(request('DELETE','/api/ai/full/run/'+ordinary.id));
  await request('DELETE','/api/run/'+ordinary.id);
  await assert.rejects(request('POST','/api/ai/full/run',{...validBody,maxIterations:100}));
  const first=toolsFor(createFullTools,root,policy,request),second=toolsFor(createFullTools,root,policy,request);
  const queued=await first('api_full_run',{collectionId,taskFilter:'submit.bru'});
  assert.equal(queued.status,'queued');
  await assert.rejects(bridge(origin)('GET','/api/ai/full/run/'+queued.runId+'/status'));
  await assert.rejects(bridge(origin)('DELETE','/api/ai/full/run/'+queued.runId));
  await assert.rejects(second('api_full_status',{runId:queued.runId}));
  await assert.rejects(second('api_full_cancel',{runId:queued.runId}));
  assert.equal((await first('api_full_status',{runId:queued.runId})).status,'queued');
  assert.equal((await first('api_full_cancel',{runId:queued.runId})).cancelRequested,true);
  const cancelled=await first('api_full_status',{runId:queued.runId});
  assert.equal(cancelled.status,'error');assert.equal(cancelled.cancelled,true);
});
test('API Full executes a real Bruno POST against synthetic loopback through approved Studio and pinned environment',{timeout:60000},async t=>{
  if(spawnSync('bru',['--version'],{timeout:15000}).status!==0){t.skip('Bruno CLI unavailable');return}
  const {root,dir,collectionId,createFullTools}=await prepare(t),seen=[];
  const target=await listen(t,http.createServer((q,r)=>{
    seen.push({method:q.method,url:q.url});q.resume();q.once('end',()=>{r.writeHead(201,{'content-type':'application/json'});r.end('{"private":"SYNTHETIC_PRIVATE_SENTINEL"}')});
  }));
  fs.writeFileSync(path.join(dir,'environments','synthetic.bru'),'vars {\n  baseUrl: '+target+'\n}\n');
  const {request,policy}=await guardedStudio(t,root);
  const invoke=toolsFor(createFullTools,root,policy,request);
  const launched=await invoke('api_full_run',{collectionId,taskFilter:'submit.bru'});
  let result=launched;
  for(let i=0;i<160&&['queued','running'].includes(result.status);i++){await sleep(250);result=await invoke('api_full_status',{runId:launched.runId})}
  assert.equal(result.status,'done');assert.equal(result.exitCode,0);
  assert.equal(result.summary.passCount,1);assert.equal(result.summary.failCount,0);
  assert.deepEqual(seen,[{method:'POST',url:'/submit'}]);
  assert.ok(!JSON.stringify(result).includes('SYNTHETIC_PRIVATE_SENTINEL'));
  assert.ok(!JSON.stringify(result).includes(root));
});
