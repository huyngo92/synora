const assert=require('node:assert/strict'),test=require('node:test'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{createHash}=require('node:crypto'),{pathToFileURL}=require('node:url');
const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'synora-mobile-full-')));
process.env.SYNORA_PROJECT_ROOT=root;
function file(name,body){const target=path.join(root,name);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,body);}
const flow='version: 1\nid: demo\nname: Demo feature\n---\n- assertVisible:\n    accessibilityId: demo-label\n';
file('flows/demo.yml',flow);
file('flows/nested/another.yml',flow.replace('id: demo','id: another'));
file('flows/private-secret.yml',flow);
function suite(env,devices=['demo-android'],active=true){
 return 'version: 1\nname: Demo suite\nactive: '+active+'\nconfig:\n'+(env?'  environment: '+env+'\n':'')+'  devices: ['+devices.join(', ')+']\n  maxParallel: 1\ngroups:\n  - name: Example\n    flows:\n      - id: first\n        file: flows/demo.yml\n';
}
file('suites/synthetic/example.yml',suite('synthetic'));
file('suites/synthetic/matrix.yml',suite('synthetic',['demo-android','demo-ios']));
file('suites/other/other.yml',suite('other'));
file('suites/unbound.yml',suite());
file('suites/synthetic/inactive.yml',suite('synthetic',['demo-android'],false));
file('configs/devices.local.yml','version: 1\ndevices:\n  demo-android:\n    platform: android\n    udid: synthetic-android\n    appId: example.synthetic.android\n    systemPort: 8221\n  demo-ios:\n    platform: ios\n    udid: synthetic-ios\n    appId: example.synthetic.ios\n    wdaLocalPort: 8210\n    mjpegServerPort: 8211\n  placeholder:\n    platform: android\n    udid: REPLACE_UDID\n    appId: REPLACE_APP_ID\n');
file('configs/environments.local.yml','version: 1\nenvironments:\n  synthetic: {}\n  other: {}\n');
test.after(()=>fs.rmSync(root,{recursive:true,force:true}));
const {createApp}=require('../dist/tools/src/server');
const {profile}=require('../dist/src/data/resolve');
async function withStudio(t,{gate}={}){
 const observed=[];
 const app=createApp({run:async opts=>{
   observed.push({device:opts.device,env:opts.environment,caseEvidence:opts.caseEvidence,sourceHash:opts.prepared?.sourceHash});
   if(gate&&observed.length===1)await gate;
   const now=new Date().toISOString();
   return {runId:opts.runId,name:'Synthetic fixture',flowId:'demo',device:opts.device,environment:opts.environment,status:'passed',startedAt:now,endedAt:now,sourceHash:'fixture-only',steps:[{id:'1',command:'assertVisible',status:'passed',durationMs:1}],error:'raw fixture diagnostic must not be returned'};
 }});
 const server=app.listen(0,'127.0.0.1');
 await new Promise(r=>server.once('listening',r));t.after(()=>new Promise(r=>server.close(r)));
 const origin='http://127.0.0.1:'+server.address().port;
 const policy={enabled:true,studioOrigin:origin,environment:'synthetic',devices:['demo-android'],aiToken:require('node:crypto').randomBytes(32).toString('hex')};
 const folder=path.join(root,'.local');fs.mkdirSync(folder,{mode:0o700,recursive:true});
 const policyFile=path.join(folder,'synora.ai.full.local.json');
 function writePolicy(mobile){fs.writeFileSync(policyFile,JSON.stringify({version:1,projectRoot:root,environment:'synthetic',approvedTestEnvironment:true,fullAccessApproved:true,allConfiguredTargetsAreTest:true,maxRuns:20,engines:{mobile}}),{mode:0o600});fs.chmodSync(policyFile,0o600);}
 writePolicy(policy);
 const prior=process.env.SYNORA_AI_FULL_POLICY;process.env.SYNORA_AI_FULL_POLICY=policyFile;
 t.after(()=>{if(prior===undefined)delete process.env.SYNORA_AI_FULL_POLICY;else process.env.SYNORA_AI_FULL_POLICY=prior;});
 async function raw(method,route,body,token=policy.aiToken){
   return fetch(origin+route,{method,headers:{...(token?{'X-Synora-AI-Token':token}:{}),...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 }
 async function request(method,route,body){
   const r=await raw(method,route,body);if(!r.ok)throw Error('Fixture request rejected');return r.json();
 }
 const {createFullTools}=await import(pathToFileURL(path.resolve(__dirname,'../mcp/full.js')).href);
 const tools=p=>Object.fromEntries(createFullTools({projectRoot:root,policy:p??policy,request}).map(x=>[x.name.replace('mobile_full_',''),x.handler]));
 return {request,raw,policy,tools,observed,origin,writePolicy};
}
test('Mobile Full Access actual Studio routing and native fake-run bridge: identity, exact scope, safe status, own runs only',async t=>{
 const f=await withStudio(t),tools=f.tools();
 const identity=await f.request('GET','/api/ai/identity');
 assert.deepEqual(identity,{engine:'mobile',projectFingerprint:createHash('sha256').update(root).digest('hex')});
 assert.notEqual((await f.raw('GET','/api/ai/full/list',undefined,null)).status,200);
 assert.notEqual((await f.raw('POST','/api/ai/full/run',{flow:'demo.yml',device:'demo-android',env:'synthetic'},'invalid')).status,202);
 const list=await tools.list({});
 assert.deepEqual(list.devices,[{id:'demo-android',platform:'android'}]);
 assert.ok(list.flows.includes('demo.yml')&&!list.flows.includes('private-secret.yml'));
 assert.deepEqual(list.suites.map(x=>x.id).sort(),['suites/synthetic/example.yml','suites/synthetic/matrix.yml']);
 assert.ok(list.suites.every(x=>x.environment==='synthetic'&&x.devices.length===1&&x.caseIds.includes('first')));
 const flowRun=await tools.run({flow:'demo.yml',device:'demo-android'});
 let state;
 for(let i=0;i<100;i++){state=await tools.status({runId:flowRun.runId});if(state.status==='passed')break;await new Promise(r=>setTimeout(r,10));}
 assert.equal(state.status,'passed');assert.equal(state.counts.passed,1);assert.equal(state.kind,'flow');
 assert.ok(!JSON.stringify(state).includes('raw fixture diagnostic'));
 assert.deepEqual(await tools.cancel({runId:flowRun.runId}),{runId:flowRun.runId,cancelRequested:true});
 assert.equal(f.observed.length,1);assert.equal(f.observed[0].caseEvidence,false);assert.equal(f.observed[0].env,'synthetic');assert.ok(f.observed[0].sourceHash);
 const other=f.tools();await assert.rejects(other.status({runId:flowRun.runId}));await assert.rejects(other.cancel({runId:flowRun.runId}));
 const suiteRun=await tools.run({suite:'suites/synthetic/example.yml',devices:['demo-android'],selectedCaseIds:['first']});
 for(let i=0;i<100;i++){state=await tools.status({runId:suiteRun.runId});if(state.status==='passed')break;await new Promise(r=>setTimeout(r,10));}
 assert.equal(state.status,'passed');assert.equal(state.kind,'suite');assert.equal(state.counts.passed,1);
 const ordinary=await f.request('POST','/api/run',{flow:'demo.yml',device:'demo-android',env:'synthetic'});
 assert.notEqual((await f.raw('GET','/api/ai/full/run/'+ordinary.runId+'/status')).status,200);
 assert.notEqual((await f.raw('DELETE','/api/ai/full/run/'+ordinary.runId)).status,200);
});
test('Mobile Full Access rejects scope, injection and implicit selection before any native run; all devices opt-in explicit',async t=>{
 const f=await withStudio(t),tools=f.tools();
 for(const bad of [
  {flow:'demo.yml',device:'demo-ios'},
  {flow:'demo.yml',device:'placeholder'},
  {flow:'demo.yml',device:'demo-android',data:{value:'forbidden'}},
  {flow:'demo.yml',device:'demo-android',env:'other'},
  {flow:'demo.yml',devices:['demo-android']},
  {flow:'private-secret.yml',device:'demo-android'},
  {flow:'../demo.yml',device:'demo-android'},
  {suite:'suites/other/other.yml',device:'demo-android'},
  {suite:'suites/unbound.yml',device:'demo-android'},
  {suite:'suites/synthetic/inactive.yml',device:'demo-android'},
  {suite:'suites/synthetic/example.yml'},
  {suite:'suites/synthetic/example.yml',device:'demo-android',selectedCaseIds:['missing']}
 ])await assert.rejects(tools.run(bad));
 for(const invalid of [
  {flow:'demo.yml',device:'demo-android',env:'synthetic',data:{value:'forbidden'}},
  {flow:'demo.yml',env:'synthetic'},
  {suite:'suites/other/other.yml',device:'demo-android',env:'synthetic'},
  {flow:'demo.yml',device:'demo-android',env:'other'},
  {flow:'demo.yml',device:'demo-ios',env:'synthetic'},
  {suite:'suites/unbound.yml',device:'demo-android',env:'synthetic'},
  {suite:'suites/synthetic/example.yml',device:'demo-ios',env:'synthetic'},
  {flow:'private-secret.yml',device:'demo-android',env:'synthetic'},
  {flow:'demo.yml',device:'placeholder',env:'synthetic'},
  {flow:'demo.yml',device:'demo-android',env:'synthetic',caseEvidence:true}
 ])assert.notEqual((await f.raw('POST','/api/ai/full/run',invalid)).status,202);
 assert.equal(f.observed.length,0);
 const {devices,...p}=f.policy;const all=f.tools({...p,allowAllDevices:true});
 f.writePolicy({...p,allowAllDevices:true});
 assert.equal((await all.list({})).devices.length,2);
 assert.throws(()=>f.tools({...f.policy,allowAllDevices:true}));assert.throws(()=>f.tools({...p}));assert.throws(()=>f.tools({...f.policy,environment:'production'}));
});

test('queued Mobile Full Access job is cancelled before native execution when operator revokes scope',async t=>{
 let release;const gate=new Promise(r=>release=r);
 const f=await withStudio(t,{gate}),tools=f.tools();
 t.after(()=>release());
 try{
   const first=await tools.run({flow:'demo.yml',device:'demo-android'});
   const queued=await tools.run({flow:'demo.yml',device:'demo-android'});
   assert.equal((await tools.status({runId:queued.runId})).status,'queued');
   f.writePolicy({...f.policy,devices:['demo-ios']});
   release();
   let state;
   for(let i=0;i<100;i++){state=await f.request('GET','/api/run/'+queued.runId+'/status');if(state.status==='cancelled')break;await new Promise(r=>setTimeout(r,10));}
   assert.equal(state.status,'cancelled');assert.equal(f.observed.length,1);
   assert.notEqual((await f.raw('GET','/api/ai/full/run/'+first.runId+'/status')).status,200);
 }finally{release();}
});

// Keep this last so existing generic Full Access fixture tests execute without helper state.
test('a Studio with registered project helpers denies Full Access before queuing any action',async t=>{
 const {registerHelper}=require('../dist/src/commands/registry');let actions=0;registerHelper('sample.privateHelper',async()=>{actions++;});
 const f=await withStudio(t);
 const response=await f.raw('POST','/api/ai/full/run',{flow:'demo.yml',device:'demo-android',env:'synthetic'});
 assert.equal(response.status,403);assert.equal(actions,0);assert.equal(f.observed.length,0);
});
