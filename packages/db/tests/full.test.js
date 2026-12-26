'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto'),net=require('node:net');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const ready=server=>new Promise((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});
async function freePort(){const probe=net.createServer().listen(0,'127.0.0.1');await ready(probe);const port=probe.address().port;await new Promise(r=>probe.close(r));return port;}
function makeProject(){
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'synora-db-full-')));
 for(const dir of ['scripts','suites'])fs.mkdirSync(path.join(root,dir));
 const config={defaultConnection:'fixture',connections:{fixture:{driver:'postgres',env:{},allowWrite:true}}};
 fs.writeFileSync(path.join(root,'synora.db.json'),JSON.stringify(config));
 fs.writeFileSync(path.join(root,'scripts/write.sql'),'INSERT INTO synthetic_fixture(id) VALUES (1);');
 fs.writeFileSync(path.join(root,'scripts/read.sql'),'SELECT id FROM synthetic_fixture;');
 for(const [name,env] of [['allowed','env: [qa-isolated]\n'],['missing',''],['mixed','env: [qa-isolated, other]\n'],['other','env: other\n'],['revocable','env: qa-isolated\n'],['inactive','env: qa-isolated\nactive: false\n']])
  fs.writeFileSync(path.join(root,'suites',name+'.yml'),'name: Synthetic fixture\n'+env+'scripts:\n  - path: scripts/write.sql\n  - path: scripts/read.sql\n');
 return root;
}
test('Full Access actual native Studio boundary: exact environment, selected mock DML, aggregate only, own runs and cancellation',{timeout:100000},async()=>{
 const root=makeProject();let server,release,executions=[],commits=0;const originalPolicyEnv=process.env.SYNORA_AI_FULL_POLICY;const gate=new Promise(r=>release=r);
 try{
  const port=await freePort(),origin='http://127.0.0.1:'+port,aiToken=crypto.randomBytes(32).toString('hex');
  const policy={enabled:true,studioOrigin:origin,environment:'qa-isolated',aiToken};
  const policyPath=path.join(root,'synora.ai.local.json');
  fs.writeFileSync(policyPath,JSON.stringify({version:1,projectRoot:root,environment:'qa',approvedTestEnvironment:true,fullAccessApproved:true,allConfiguredTargetsAreTest:true,maxRuns:20,engines:{db:policy}}),{mode:0o600});
  process.env.SYNORA_AI_FULL_POLICY=policyPath;
  const {studio}=require('../src/studio');
  const {app}=studio(root,{connect:async()=>({execute:async stmt=>{executions.push(stmt);await gate;return {rows:[{sensitive:'NEVER_RETURN_RAW_VALUE'}]};},commit:async()=>{commits++},rollback:async()=>{},close:async()=>{}})});
  server=app.listen(port,'127.0.0.1');await ready(server);
  const fingerprint=crypto.createHash('sha256').update(root,'utf8').digest('hex');
  const identity=await (await fetch(origin+'/api/ai/identity')).json();
  assert.deepEqual(identity,{engine:'db',projectFingerprint:fingerprint});
  const unauthorized=await fetch(origin+'/api/ai/full/list',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({environment:'qa-isolated'})});
  assert.equal(unauthorized.ok,false);
  const wrongToken=await fetch(origin+'/api/ai/full/list',{method:'POST',headers:{'content-type':'application/json','X-Synora-AI-Token':crypto.randomBytes(32).toString('hex')},body:JSON.stringify({environment:'qa-isolated'})});
  assert.equal(wrongToken.ok,false);
  const wrongScope=await fetch(origin+'/api/ai/full/list',{method:'POST',headers:{'content-type':'application/json','X-Synora-AI-Token':aiToken},body:JSON.stringify({environment:'other'})});
  assert.equal(wrongScope.ok,false);
  const request=async(method,route,body)=>{
   assert.deepEqual(await (await fetch(origin+'/api/ai/identity')).json(),identity);
   const r=await fetch(origin+route,{method,headers:{'X-Synora-AI-Token':aiToken,...(body?{'content-type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
   if(!r.ok)throw Error('Rejected by Studio');return r.json();
  };
  const {createFullTools}=await import('../mcp/full.js');
  const get=tools=>Object.fromEntries(tools.map(t=>[t.name,t.handler]));
  const tools=get(createFullTools({projectRoot:root,policy,request}));
  assert.deepEqual(await tools.db_full_list({}),{suites:[{suiteId:'allowed.yml',scriptCount:2},{suiteId:'revocable.yml',scriptCount:2}],truncated:false});
  assert.throws(()=>createFullTools({projectRoot:root,policy:{...policy,environment:'prod'},request}));
  for(const suiteId of ['missing.yml','mixed.yml','other.yml','inactive.yml'])await assert.rejects(tools.db_full_run({suiteId}));
  await assert.rejects(tools.db_full_run({suiteId:'allowed.yml',environment:'other'}));
  await assert.rejects(tools.db_full_run({suiteId:'allowed.yml',scriptIds:[]}));
  await assert.rejects(tools.db_full_run({suiteId:'allowed.yml',scriptIds:['unknown.sql']}));
  assert.equal(executions.length,0);
  const first=await tools.db_full_run({suiteId:'allowed.yml',scriptIds:['write.sql']});
  assert.equal(first.selectedCount,1);assert.ok(first.runId);
  const second=await tools.db_full_run({suiteId:'allowed.yml',scriptIds:['read.sql']});
  assert.equal(second.status,'queued');
  const otherSession=get(createFullTools({projectRoot:root,policy,request}));
  await assert.rejects(otherSession.db_full_status({runId:first.runId}));
  await assert.rejects(otherSession.db_full_cancel({runId:first.runId}));
  const cancelled=await tools.db_full_cancel({runId:second.runId});
  assert.equal(cancelled.cancelled,true);assert.equal(cancelled.status,'error');
  const revocable=await tools.db_full_run({suiteId:'revocable.yml',scriptIds:['read.sql']});assert.equal(revocable.status,'queued');
  const revPath=path.join(root,'suites/revocable.yml');fs.writeFileSync(revPath,fs.readFileSync(revPath,'utf8').replace('env: qa-isolated','env: other'));
  release();
  let done;
  for(let i=0;i<400;i++){done=await tools.db_full_status({runId:first.runId});if(['done','error'].includes(done.status))break;await sleep(100);}
  assert.equal(done.status,'done');assert.equal(done.passCount,1);assert.equal(done.completedCount,1);assert.equal(done.failCount,0);
  let revoked;for(let i=0;i<100;i++){revoked=await tools.db_full_status({runId:revocable.runId});if(['done','error'].includes(revoked.status))break;await sleep(100);}
  assert.equal(revoked.status,'error');assert.equal(revoked.completedCount,0);
  assert.deepEqual(executions,['INSERT INTO synthetic_fixture(id) VALUES (1)']);assert.equal(commits,1);
  const text=JSON.stringify(done);assert.doesNotMatch(text,/NEVER_RETURN_RAW_VALUE|INSERT|synthetic_fixture|fixturedb|scriptResults/);
 }finally{if(originalPolicyEnv===undefined)delete process.env.SYNORA_AI_FULL_POLICY;else process.env.SYNORA_AI_FULL_POLICY=originalPolicyEnv;release?.();server?.closeAllConnections();await new Promise(r=>server?server.close(r):r());fs.rmSync(root,{recursive:true,force:true});}
});
test('Full Access denies wrong origin or disabled policy before calling transport',async()=>{
 const {createFullTools}=await import('../mcp/full.js');
 const request=async()=>{throw Error('unexpected request')};
 assert.deepEqual(createFullTools({projectRoot:'/test',policy:{enabled:false},request}),[]);
 for(const studioOrigin of ['http://localhost:7735','https://127.0.0.1:7735','http://127.0.0.1:7735/extra','http://127.0.0.1:99999','http://example.test:7735']){
  assert.throws(()=>createFullTools({projectRoot:'/test',policy:{enabled:true,studioOrigin,environment:'qa',aiToken:crypto.randomBytes(32).toString('hex')},request}));
 }
});

test('revoking private policy stops further script boundaries and queued DB runs; previously committed fixture remains',{timeout:100000},async()=>{
 const root=makeProject(),originalPolicyEnv=process.env.SYNORA_AI_FULL_POLICY;let server,release,executions=[],commits=0;const gate=new Promise(r=>release=r);
 try{
  const port=await freePort(),origin='http://127.0.0.1:'+port,aiToken=crypto.randomBytes(32).toString('hex');
  const policy={enabled:true,studioOrigin:origin,environment:'qa-isolated',aiToken},policyPath=path.join(root,'synora.ai.local.json');
  fs.writeFileSync(policyPath,JSON.stringify({version:1,projectRoot:root,environment:'qa',approvedTestEnvironment:true,fullAccessApproved:true,allConfiguredTargetsAreTest:true,maxRuns:20,engines:{db:policy}}),{mode:0o600});
  process.env.SYNORA_AI_FULL_POLICY=policyPath;
  const {app,store}=require('../src/studio').studio(root,{connect:async()=>({execute:async stmt=>{executions.push(stmt);await gate;return {affected:1};},commit:async()=>{commits++},rollback:async()=>{},close:async()=>{}})});
  server=app.listen(port,'127.0.0.1');await ready(server);
  async function submit(){const r=await fetch(origin+'/api/ai/full/run',{method:'POST',headers:{'content-type':'application/json','X-Synora-AI-Token':aiToken},body:JSON.stringify({suiteId:'allowed.yml',environment:'qa-isolated'})});assert.equal(r.status,200);return r.json();}
  const active=await submit();
  for(let i=0;i<100&&!executions.length;i++)await sleep(20);
  assert.equal(executions.length,1);
  const queued=await submit();assert.equal(queued.status,'queued');
  fs.unlinkSync(policyPath);release();
  for(let i=0;i<200;i++){if([active,queued].every(x=>['done','error'].includes(store.get(x.runId).status.status)))break;await sleep(25);}
  const a=store.get(active.runId),q=store.get(queued.runId);
  assert.equal(a.status.status,'error');assert.equal(a.status.scriptResults.length,1);
  assert.equal(q.status.status,'error');assert.equal(q.status.scriptResults.length,0);
  assert.equal(executions.length,1);assert.equal(commits,1);
  assert.equal(a.aiFullApproval,undefined);assert.equal(q.aiFullApproval,undefined);
  assert.ok(!fs.readFileSync(path.join(root,'.synora/db/reports/history.json'),'utf8').includes(aiToken));
 }finally{if(originalPolicyEnv===undefined)delete process.env.SYNORA_AI_FULL_POLICY;else process.env.SYNORA_AI_FULL_POLICY=originalPolicyEnv;release?.();server?.closeAllConnections();await new Promise(r=>server?server.close(r):r());fs.rmSync(root,{recursive:true,force:true});}
});
