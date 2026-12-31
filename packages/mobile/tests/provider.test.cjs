const assert=require('node:assert/strict'),test=require('node:test'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const project=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'synora-mobile-provider-')));
process.env.SYNORA_PROJECT_ROOT=project;
const {createMobileProvider,runSuite,runFlow,prepareSuite,AssertionFailure}=require('../dist/src/provider-api');
const {prepare}=require('../dist/src/engine/prepare');
const {loadSuite}=require('../dist/src/schema/load');
const {profileSchema}=require('../dist/src/schema/model');
const {hasHelper,registerHelper}=require('../dist/src/commands/registry');
const device=profileSchema.parse({platform:'android',udid:'example-serial',appId:'sample.mobile',systemPort:8201,allowEvidence:true});
const selected='user-'+'a'.repeat(32),other='user-'+'b'.repeat(32);
const binding='c'.repeat(64),secret='synthetic-private-marker-a9d8f',privateFixture='synthetic-fixture-marker-b7ce';
const suite='suites/synthetic/owner.yml';
function file(name,body){const p=path.join(project,name);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,body);return p;}
function flow(name,steps){return file('flows/'+name+'.yml','version: 1\nid: '+name+'\nname: '+name+' fixture\n---\n'+steps+'\n');}
const setup=flow('setup','- runScript:\n    name: project.login\n    params: {key: "\${PRIVATE_AUTH}"}');
const scenario=flow('scenario','- runScript:\n    name: project.business\n    params: {fixture: "\${FIXTURE}"}\n- takeScreenshot: denied');
flow('finish','- runScript:\n    name: project.logout');
flow('unknown','- runScript:\n    name: project.unknown');
flow('nested','- runFlow:\n    file: scenario.yml\n    data: {FIXTURE: changed}');
const standalone=flow('standalone','- runScript:\n    name: project.business\n    params: {fixture: "\${FIXTURE}"}');
const failure=flow('failure','- runScript:\n    name: project.fail');
file(suite,'version: 1\nname: Owner local suite\nconfig:\n  account: {role: TESTER, core: sample}\n  environment: synthetic\n  dataset: fixture\n  datasets: [fixture]\n  devices: [demo]\nlifecycle:\n  authProfile: login\n  setup: {file: flows/setup.yml}\n  teardown: {file: flows/finish.yml}\ngroups:\n  - name: Example\n    flows:\n      - file: flows/scenario.yml\n');
function driver(calls){return {platform:'android',appId:device.appId,find:async()=>[],input:async()=>{},terminate:async()=>calls.push('terminate'),activate:async()=>calls.push('activate'),screenshot:async()=>{calls.push('screenshot');throw Error('Must not capture')},startCaseRecording:async()=>calls.push('record'),stopCaseRecording:async()=>calls.push('stop-record'),close:async()=>calls.push('close')};}
function deps(calls){return {profile:()=>device,environment:()=>({BASE_URL:'http://localhost.invalid'}),catalog:()=>({}),run:o=>runFlow({...o,lease:()=>({release(){calls.push('release')}}),factory:async()=>{calls.push('open');return driver(calls)}})};}
function owner(calls,outcomes=[],extra={}){
 return createMobileProvider({
  resolveDataset:({environment,id})=>{assert.equal(environment,'synthetic');assert.equal(id,'fixture');return {FIXTURE:privateFixture}},
  resolveAccount:({requestedUser,environment,account,authProfile,datasets})=>{
   assert.equal(requestedUser,selected);assert.equal(environment,'synthetic');assert.equal(account.role,'TESTER');assert.equal(authProfile,'login');assert.equal(datasets[0].values.FIXTURE,privateFixture);
   return {id:selected,bindingFingerprint:binding,values:{PRIVATE_ACCOUNT:secret}};
  },
  resolveAuthProfile:({environment,authProfile,accountId})=>{assert.equal(environment,'synthetic');assert.equal(authProfile,'login');assert.equal(accountId,selected);return {PRIVATE_AUTH:secret}},
  helpers:{
   'project.login':{validate:p=>assert.equal(p.key,secret),execute:async(c,p)=>{assert.equal(p.key,secret);assert.equal(c.data.values.PRIVATE_ACCOUNT,secret);c.suiteSession.established=true;calls.push('login')}},
   'project.business':{execute:async(c,p)=>{assert.equal(p.fixture,privateFixture);if(c.suiteSession)assert.equal(c.suiteSession.established,true);calls.push('business')}},
   'project.logout':{execute:async c=>{assert.equal(c.suiteSession.established,true);calls.push('logout')}},
   'project.fail':{execute:async()=>{throw Error(secret)}}
  },
  lifecycle:{restartBefore:true,stopAfter:true,timeoutMs:1000},onOutcome:o=>outcomes.push(o),...extra
 });
}
function reportDoesNotContain(runId,values){
 const root=path.join(project,'test-results',runId);
 function visit(d){for(const e of fs.readdirSync(d,{withFileTypes:true})){const p=path.join(d,e.name);if(e.isDirectory())visit(p);else if(/\.(?:json|html|jsonl|xml|txt)$/.test(p)){const data=fs.readFileSync(p,'utf8');for(const val of values)assert.ok(!data.includes(val),'Private value in '+e.name);}}}
 visit(root);
}
test('owner-local account, dataset and scoped helpers execute real suite runner; evidence/secret values never enter reports',async()=>{
 const calls=[],outcomes=[],p=owner(calls,outcomes);
 const result=await runSuite(suite,{provider:p,selectedUser:selected,caseEvidence:true},deps(calls));
 assert.equal(result.status,'passed');assert.equal(result.completed,3);
 assert.deepEqual(calls,['open','terminate','activate','login','close','release','open','business','close','release','open','logout','terminate','close','release']);
 assert.equal(result.selection.selectedUser,selected);
 assert.equal(result.summaries[0].sessionLifecycle.appRestarted,true);
 assert.equal(result.summaries[2].sessionLifecycle.appStopped,true);
 assert.equal(result.summaries[1].caseEvidence.screenshot,'policy');
 assert.equal(result.summaries[1].caseEvidence.video,'policy');
 assert.equal(outcomes.length,3);assert.ok(outcomes.every(x=>x.media==='suppressed'));
 assert.ok(!hasHelper('project.login'),'Owner helper leaked into global registry');
 for(const s of result.summaries)reportDoesNotContain(s.runId,[secret,privateFixture]);
 reportDoesNotContain(result.runId,[secret,privateFixture]);
});
test('unbranded handles, mismatched account, nested bound-value changes and AI/MCP preparation fail before acquiring device',async()=>{
 let opens=0;const p=owner([]);
 assert.throws(()=>loadSuite(suite),/unsupported/);
 assert.throws(()=>prepareSuite(suite,{provider:{},selectedUser:selected},deps([])),/Invalid mobile provider handle/);
 assert.throws(()=>prepare(standalone,device,{FIXTURE:privateFixture},{},false,p),/AI\/MCP/);
 assert.throws(()=>prepareFlowNested(),/Nested flow cannot replace/);
 function prepareFlowNested(){return prepare(path.join(project,'flows/nested.yml'),device,{FIXTURE:privateFixture},{},true,p);}
 const fake=owner([],[],{resolveAccount:()=>({id:other,bindingFingerprint:binding,values:{PRIVATE_ACCOUNT:secret}})});
 const result=await runSuite(suite,{provider:fake,selectedUser:selected},{...deps([]),run:async()=>{opens++;throw Error('not allowed')}});
 assert.equal(result.status,'error');assert.equal(opens,0);assert.equal(result.failureCategory,undefined);
});
test('standalone owner dataset is resolved and provider plan is unusable by another handle',async()=>{
 const calls=[],outcomes=[],p=owner(calls,outcomes,{lifecycle:undefined});
 const result=await runFlow({file:standalone,provider:p,device:'demo',profile:device,values:{},catalog:{},environment:'synthetic',dataset:'fixture',
   factory:async()=>driver(calls),lease:()=>({release(){calls.push('release')}}),caseEvidence:true});
 assert.equal(result.status,'passed');
 assert.deepEqual(calls,['business','close','release']);
 const prepared=prepare(standalone,device,{FIXTURE:privateFixture},{},true,p);
 let started=false;
 const wrong=await runFlow({file:standalone,provider:owner([]),prepared,device:'demo',profile:device,values:{},catalog:{},factory:async()=>{started=true;return driver([]);}});
 assert.equal(wrong.status,'error');assert.equal(started,false);
 reportDoesNotContain(result.runId,[secret,privateFixture]);
});
test('scoped owner helper refuses global fallback, provider errors are normalized and observer cannot replace verdict',async()=>{
 registerHelper('project.unknown',async()=>{throw Error('global should not run')});
 assert.throws(()=>prepare(path.join(project,'flows/unknown.yml'),device,{},{},true,owner([])),/Unknown registered helper/);
 const calls=[],p=owner(calls,[],{onOutcome:()=>{throw Error(secret)},lifecycle:undefined});
 const result=await runFlow({file:failure,provider:p,device:'demo',profile:device,values:{},catalog:{},factory:async()=>driver(calls),lease:()=>({release(){calls.push('release')}})});
 assert.equal(result.status,'error');assert.equal(result.failureCategory,'execution');
 assert.deepEqual(calls,['close','release']);reportDoesNotContain(result.runId,[secret]);
});
test('timed out provider lifecycle remains uncertain and does not race close or release the device lease',async()=>{
 const calls=[],p=owner(calls,[],{lifecycle:{restartBefore:true,stopAfter:true,timeoutMs:100}});
 const result=await runFlow({file:standalone,provider:p,device:'demo',profile:device,values:{FIXTURE:privateFixture},catalog:{},
   lease:()=>({release(){calls.push('release')}}),factory:async()=>({...driver(calls),terminate:()=>new Promise(()=>{})})});
 assert.equal(result.status,'error');assert.equal(result.failureCategory,'timeout');
 assert.equal(result.sessionLifecycle.uncertain,true);assert.equal(result.sessionLifecycle.closed,false);
 assert.equal(result.sessionLifecycle.leaseReleased,false);assert.deepEqual(calls,[]);
});
test('provider rejects arbitrary configuration and protects account/device binding',()=>{
 assert.throws(()=>createMobileProvider({module:'../../unsafe.cjs'}),/Invalid mobile provider options/);
 assert.throws(()=>createMobileProvider({lifecycle:{timeoutMs:0}}),/Invalid provider lifecycle/);
 const p=createMobileProvider({resolveAccount:()=>({id:selected,bindingFingerprint:binding,values:{APP_ID:'unsafe'}})});
 assert.throws(()=>prepareSuite(suite,{provider:p,selectedUser:selected},{...deps([]),dataset:()=>({FIXTURE:privateFixture})}),/cannot modify device/);
});
test('uncertain first suite lifecycle stops every later flow in the device lane',async()=>{
 const calls=[],p=owner(calls,[],{lifecycle:{restartBefore:true,stopAfter:true,timeoutMs:100}});
 let attempts=0;
 const result=await runSuite(suite,{provider:p,selectedUser:selected},{...deps(calls),run:o=>runFlow({...o,
   lease:()=>({release(){calls.push('release')}}),factory:async()=>{attempts++;return {...driver(calls),terminate:()=>new Promise(()=>{})}}
 })});
 assert.equal(result.status,'error');assert.equal(result.completed,1);assert.equal(result.notRun,2);
 assert.equal(attempts,1);assert.deepEqual(calls,[]);assert.equal(result.summaries[0].sessionLifecycle.uncertain,true);
});
test('resolver/validator exceptions are masked at preflight and async observer rejection cannot change result',async()=>{
 const p=owner([],[],{resolveAccount:()=>{throw Error(secret)}});
 assert.throws(()=>prepareSuite(suite,{provider:p,selectedUser:selected},deps([])),e=>e.message==='Project account provider failed');
 const p2=owner([],[],{helpers:{'project.business':{validate:()=>{throw Error(secret)},execute:async()=>{}}}});
 assert.throws(()=>prepare(standalone,device,{FIXTURE:privateFixture},{},true,p2),e=>e.message==='Project helper validation failed');
 const calls=[],p3=owner(calls,[],{lifecycle:undefined,onOutcome:async()=>{throw Error(secret)}});
 const result=await runFlow({file:standalone,provider:p3,device:'demo',profile:device,values:{FIXTURE:privateFixture},catalog:{},factory:async()=>driver(calls),lease:()=>({release(){}})});
 assert.equal(result.status,'passed');await new Promise(r=>setImmediate(r));reportDoesNotContain(result.runId,[secret,privateFixture]);
});
test.after(()=>fs.rmSync(project,{recursive:true,force:true}));

test('profile binding is exact and extends to environment/target approval before lease or Appium',async()=>{
 const calls=[],p=owner(calls,[],{reviewTarget:r=>r.device==='demo'&&r.environment==='synthetic'&&r.profile.udid===device.udid&&r.profile.appId===device.appId});
 const prepared=prepare(standalone,device,{FIXTURE:privateFixture},{},true,p);
 let acquired=0;
 for(const changed of [{...device,systemPort:8222},{...device,udid:'different-device'},{...device,allowEvidence:false}]){
  const result=await runFlow({file:standalone,provider:p,prepared,device:'demo',profile:changed,environment:'synthetic',values:{},catalog:{},lease:()=>{acquired++;return {release(){}}},factory:async()=>driver(calls)});
  assert.equal(result.status,'error');
 }
 assert.equal(acquired,0);
 assert.throws(()=>require('../dist/src/provider-api').createMobileStudio({provider:owner([])}),/explicit target review/);
});

test('engine-owned session replacement under the same lease, exact setup and verified logout',async()=>{
 const calls=[],p=owner(calls,[],{reviewTarget:r=>r.device==='demo'&&r.environment==='synthetic'&&r.profile.udid===device.udid,lifecycle:{
  restartBefore:true,stopAfter:true,timeoutMs:1000,allowSessionReplacement:true,
  verifyAuthenticated:async()=>{calls.push('verify-authenticated');return true},
  verifyLoggedOut:async()=>{calls.push('verify-logged-out');return true}
 },helpers:{
  'project.login':{execute:async c=>{calls.push('login');const replaced=await c.replaceSession();assert.equal(replaced,c.driver);await assert.rejects(c.replaceSession());}},
  'project.business':{execute:async c=>{assert.equal(c.replaceSession,undefined);assert.ok(c.suiteSession.established);calls.push('business')}},
  'project.logout':{execute:async c=>{assert.ok(c.suiteSession.established);calls.push('logout')}}
 }});
 const result=await runSuite(suite,{provider:p,selectedUser:selected},deps(calls));
 assert.equal(result.status,'passed');assert.equal(result.engine.mode,'owner-provider');
 assert.deepEqual(calls,['open','terminate','activate','login','close','open','verify-authenticated','close','release','open','business','close','release','open','logout','verify-logged-out','terminate','close','release']);
 assert.equal(result.summaries[0].sessionLifecycle.sessionReplaced,true);
 assert.equal(result.summaries[2].sessionLifecycle.loggedOut,true);
 const root=path.join(project,'test-results',result.runId);
 assert.equal(JSON.parse(fs.readFileSync(path.join(root,'engine.json'),'utf8')).name,'@synora-test/mobile');
 assert.ok(fs.readFileSync(path.join(root,'report.html'),'utf8').includes('@synora-test/mobile@'+require('../package.json').version));
});

test('uncertain replacement failure retains the lease and blocks later device actions',async()=>{
 const calls=[],p=owner(calls,[],{reviewTarget:()=>true,lifecycle:{allowSessionReplacement:true,timeoutMs:100,verifyAuthenticated:async()=>true,verifyLoggedOut:async()=>true},helpers:{
  'project.login':{execute:async c=>{await c.replaceSession()}},'project.business':{execute:async()=>calls.push('business')},'project.logout':{execute:async()=>calls.push('logout')}
 }});
 let opened=0;
 const d={...deps(calls),run:o=>runFlow({...o,lease:()=>({release(){calls.push('release')}}),factory:async()=>{if(++opened>1)throw Error(secret);return driver(calls)}})};
 const result=await runSuite(suite,{provider:p,selectedUser:selected},d);
 assert.equal(result.status,'error');assert.equal(result.completed,1);
 assert.equal(result.summaries[0].sessionLifecycle.uncertain,true);assert.equal(result.summaries[0].sessionLifecycle.leaseReleased,false);
 assert.deepEqual(calls,['close']);
});

test('provider account metadata exposes only opaque IDs, CLI validation uses exact provider, Studio AI path denied',async()=>{
 const {createMobileStudio,runMobileCli}=require('../dist/src/provider-api');
 const p=owner([],[],{reviewTarget:()=>true,lifecycle:{verifyAuthenticated:async()=>true,verifyLoggedOut:async()=>true},listAccounts:()=>[{id:selected,ready:true,datasetIds:['fixture'],label:secret,private:secret}]});
 const app=createMobileStudio({provider:p,profiles:()=>({demo:device}),profile:()=>device,environment:()=>({BASE_URL:'http://localhost.invalid'})});
 const server=app.listen(0,'127.0.0.1');
 try{
  await new Promise(r=>server.once('listening',r));const base='http://127.0.0.1:'+server.address().port;
  const list=await (await fetch(base+'/api/suites')).json();const scenario=list.find(x=>x.name==='Owner local suite');
  assert.equal(scenario.users[0].id,selected);assert.equal(scenario.users[0].label,'Test account 1');assert.ok(!JSON.stringify(scenario).includes(secret));
  assert.equal((await fetch(base+'/api/ai/full/list')).status,403);
  assert.equal(await runMobileCli(['validate',suite],p),0);
  await assert.rejects(runMobileCli(['mcp'],p),/Provider unavailable/);
 }finally{await new Promise(r=>server.close(r));}
});
test('actual provider Studio queue uses scoped suite engine, rejects private preview/raw overrides and persists engine history',async()=>{
 const calls=[],p=owner(calls,[],{reviewTarget:r=>r.environment==='synthetic'&&r.device==='demo'&&r.profile.udid===device.udid,listAccounts:()=>[{id:selected,ready:true,datasetIds:['fixture']}],
 lifecycle:{verifyAuthenticated:async()=>true,verifyLoggedOut:async()=>true}});
 const app=require('../dist/src/provider-api').createMobileStudio({provider:p,profiles:()=>({demo:device}),profile:()=>device,environment:()=>({BASE_URL:'http://localhost.invalid'}),run:deps(calls).run,open:async()=>{calls.push('recorder-open');throw Error('unexpected')},capturePreview:async()=>{calls.push('preview');throw Error('unexpected')}});
 const server=app.listen(0,'127.0.0.1');
 try{
  await new Promise(r=>server.once('listening',r));const base='http://127.0.0.1:'+server.address().port;
  const payload={suite,device:'demo',env:'synthetic',dataset:'fixture',selectedUser:selected};
  const submit=body=>fetch(base+'/api/run',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await submit({...payload,data:{PRIVATE_AUTH:'changed'}})).status,400);
  assert.equal((await fetch(base+'/api/lab/demo/frame')).status,403);
  assert.equal((await fetch(base+'/api/lab/demo/log')).status,403);
  for(const [route,method] of [['/API/RECORD/start','POST'],['/Api/Record/start','POST'],['/API/LAB/demo/FRAME','GET'],
    ['/Api/Lab/demo/Vysor/external','POST'],['/API/LAB/demo/VYSOR/viewer/open','POST'],['/API/LAB/demo/LOG','GET']]){
    const blocked=await fetch(base+route,{method,...(method==='POST'?{headers:{'content-type':'application/json'},body:JSON.stringify({device:'demo',env:'synthetic'})}:{})});
    assert.ok([403,404].includes(blocked.status),route+' must be denied');
  }
  assert.equal(calls.length,0);
  const response=await submit(payload);assert.equal(response.status,202);
  const {runId}=await response.json();let info;
  for(let i=0;i<100;i++){info=await(await fetch(base+'/api/run/'+runId+'/status')).json();if(['passed','failed','error'].includes(info.status))break;await new Promise(r=>setTimeout(r,10));}
  assert.equal(info.status,'passed');assert.equal(info.summary.engine.mode,'owner-provider');
  const history=await(await fetch(base+'/api/runs')).json();assert.equal(history.find(r=>r.id===runId).engine.mode,'owner-provider');
  reportDoesNotContain(runId,[secret,privateFixture]);
 }finally{await new Promise(r=>server.close(r));}
});
