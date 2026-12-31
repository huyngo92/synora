import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {createGateway,engines} from '../src/server.js';
import {createController} from '../src/controlled.js';
const cli=fileURLToPath(new URL('../bin/synora-mcp.js',import.meta.url));
function project(t){
 const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'synora-control-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 for(const e of engines)fs.mkdirSync(path.join(root,e));
 return root;
}
async function connect(root,policy){
 const client=new Client({name:'control-test',version:'1'});
 await client.connect(new StdioClientTransport({command:process.execPath,args:[cli,'--project',root,'--test-record','--policy',policy],stderr:'pipe'}));
 return client;
}
const yaml='name: Demo\nsteps:\n  - id: first\n    tool: set\n    with:\n      vars:\n        sample: hello\n';
const pfile=(root,data)=>{const p=path.join(root,'synora.ai.local.json');fs.writeFileSync(p,JSON.stringify({version:1,projectRoot:root,environment:'synthetic',approvedTestEnvironment:true,maxTrials:10,proofTtlSeconds:30,engines:data}),{mode:0o600});return p};
const unpack=r=>{assert.ok(!r.isError,JSON.stringify(r));return JSON.parse(r.content[0].text);};
test('real MCP controlled mode: actual approved HTTP, local Master and synthetic Mobile, gating, budget, one-time exact proof, no overwrite', {timeout:30000},async t=>{
 const root=project(t);
 const collection=path.join(root,'api','automation','fixture');fs.mkdirSync(collection,{recursive:true});
 fs.writeFileSync(path.join(collection,'bruno.json'),JSON.stringify({version:'1',name:'Fixture',type:'collection'}));
 let hits=0;
 const httpServer=http.createServer((q,r)=>{hits++;assert.equal(q.method,'GET');assert.equal(q.url,'/health');r.writeHead(200);r.end('PRIVATE_FIXTURE_BODY');});
 await new Promise(r=>httpServer.listen(0,'127.0.0.1',r));t.after(()=>httpServer.close());
 const policy=pfile(root,{
   api:{enabled:true,origin:'http://127.0.0.1:'+httpServer.address().port,paths:['/health'],timeoutMs:2000},
   master:{enabled:true},db:{enabled:false},web:{enabled:false},
   mobile:{enabled:true,mode:'synthetic',platform:'android',elements:[{accessibilityId:'demo-label',visible:true,text:'Hello'}]}
 });
 const c=await connect(root,policy);
 const call=async(name,args={})=>unpack(await c.callTool({name,arguments:args}));
 try{
  const {tools}=await c.listTools();
  assert.ok(tools.some(x=>x.name==='ai_control_status'));
  assert.ok(!tools.some(x=>/_(write|save|create)_/.test(x.name)));
  for(const e of engines){assert.ok(tools.some(x=>x.name===e+'_trial_draft'));assert.ok(tools.some(x=>x.name===e+'_commit_trial'));}
  const draft={collectionId:Buffer.from('automation/fixture').toString('base64url'),requestPath:'health.bru',
   request:{name:'Health',method:'GET',urlPath:'/health',expectedStatus:200}};
  const deny=await call('api_trial_draft',{draft:{...draft,request:{...draft.request,method:'POST'}}});
  assert.equal(deny.status,'BLOCKED');assert.equal(hits,0);
  const wrong=await call('api_trial_draft',{draft:{...draft,request:{...draft.request,expectedStatus:201}}});
  assert.equal(wrong.status,'FAIL');assert.equal(wrong.canCommit,false);assert.equal(wrong.trialId,undefined);
  const good=await call('api_trial_draft',{draft});
  assert.equal(good.status,'PASS');assert.equal(good.verification,'live-readonly');assert.ok(good.trialId);
  assert.ok(!JSON.stringify(good).includes('PRIVATE_FIXTURE_BODY'));
  assert.equal(fs.existsSync(path.join(collection,'health.bru')),false);
  assert.equal((await call('master_commit_trial',{trialId:good.trialId})).saved,false);
  assert.equal((await call('api_commit_trial',{trialId:good.trialId})).saved,true);
  assert.match(fs.readFileSync(path.join(collection,'health.bru'),'utf8'),/res.status: eq 200/);
  assert.equal((await call('api_commit_trial',{trialId:good.trialId})).saved,false);
  const file='new.yml',m=await call('master_trial_draft',{draft:{file,text:yaml}});
  assert.equal(m.status,'PASS');assert.equal(m.verification,'isolated-runtime');
  assert.equal(fs.existsSync(path.join(root,'master','scenarios',file)),false);
  const dir=path.join(root,'master','scenarios');fs.mkdirSync(dir);fs.writeFileSync(path.join(dir,file),'operator-owned');
  assert.equal((await call('master_commit_trial',{trialId:m.trialId})).saved,false);
  assert.equal(fs.readFileSync(path.join(dir,file),'utf8'),'operator-owned');
  const simulated=await call('mobile_trial_draft',{draft:{file:'flows/sample.yml',yaml:'version: 1\nid: sample\nname: Synthetic screen\n---\n- assertVisible:\n    accessibilityId: demo-label\n'}});
  assert.equal(simulated.status,'PASS');assert.equal(simulated.verification,'simulated');
  assert.equal(simulated.canCommit,false);assert.equal(simulated.trialId,undefined);
  assert.equal(fs.existsSync(path.join(root,'mobile','flows','sample.yml')),false);
  const denied=await call('db_trial_draft',{draft:{path:'scripts/test.sql',content:'SELECT 1'}});
  assert.equal(denied.status,'BLOCKED');assert.equal(denied.summary.reason,'ENGINE_DISABLED');
  const status=await call('ai_control_status');assert.equal(status.attempts,5);assert.equal(status.remainingTrials,5);
  assert.doesNotMatch(JSON.stringify(status),/127\.0\.0\.1|health|PRIVATE_FIXTURE_BODY/);
  const audit=fs.readFileSync(policy+'.audit.local.jsonl','utf8');assert.match(audit,/TRIAL_RESULT/);assert.match(audit,/COMMIT_SAVED/);
  assert.doesNotMatch(audit,/PRIVATE_FIXTURE_BODY|demo-label|\/health|sample: hello/);
  fs.appendFileSync(policy,' ');
  const revoked=await c.callTool({name:'ai_control_status',arguments:{}});assert.equal(revoked.isError,true);
 }finally{await c.close()}
});
test('test-record rejects unsafe policy, wrong environment, mode mixing, public permissions and audit symlinks',async t=>{
 const root=project(t),policy=pfile(root,{master:{enabled:true}});
 await assert.rejects(createGateway({project:root,tool:'master',testRecord:true,allowWrite:true,policyFile:policy}));
 await assert.rejects(createGateway({project:root,testRecord:true}));
 await assert.rejects(createGateway({project:root,policyFile:policy}));
 fs.chmodSync(policy,0o644);await assert.rejects(createGateway({project:root,testRecord:true,policyFile:policy}));
 fs.chmodSync(policy,0o600);
 const data=JSON.parse(fs.readFileSync(policy,'utf8'));fs.writeFileSync(policy,JSON.stringify({...data,environment:'prod'}));
 await assert.rejects(createGateway({project:root,testRecord:true,policyFile:policy}));
 fs.writeFileSync(policy,JSON.stringify(data));
 const audit=policy+'.audit.local.jsonl';const foreign=path.join(root,'outside.log');fs.writeFileSync(foreign,'safe');
 fs.symlinkSync(foreign,audit);await assert.rejects(createGateway({project:root,testRecord:true,policyFile:policy}));
 assert.equal(fs.readFileSync(foreign,'utf8'),'safe');
});

test('proof expiry and per-session run budget, in-memory proof cannot be used after clock or policy change',async t=>{
 const root=project(t),policy=pfile(root,{master:{enabled:true}});
 const data=JSON.parse(fs.readFileSync(policy,'utf8'));fs.writeFileSync(policy,JSON.stringify({...data,maxTrials:1}));
 let time=0,writes=0;
 const control=createController({root,policyFile:policy,monotonicNow:()=>time});
 const writer={name:'master_save_workflow',validate:()=>true,handler:()=>{writes++;return {saved:true}}};
 const job={engine:'master',projectRoot:path.join(root,'master'),writer,provider:async()=>({status:'PASS',verification:'isolated-runtime',summary:{count:1}}),draft:{file:'demo.yml',text:yaml}};
 const run=await control.run(job);assert.equal(run.canCommit,true);
 assert.equal((await control.run(job)).summary.reason,'TRIAL_BUDGET_EXHAUSTED');
 time=31000;
 assert.equal((await control.commit('master',run.trialId)).saved,false);
 assert.equal(writes,0);assert.equal(control.status().pendingProofs,0);
 const second=createController({root,policyFile:policy});
 const run2=await second.run(job);fs.appendFileSync(policy,' ');
 await assert.rejects(second.commit('master',run2.trialId));
 assert.equal(writes,0);
});

test('Planned is offline; Approved standing policy records exact PASS automatically without exposing direct writers', {timeout:30000},async t=>{
 const root=project(t);
 async function start(extra){
  const c=new Client({name:'mode-test',version:'1'});
  await c.connect(new StdioClientTransport({command:process.execPath,args:[cli,'--project',root,...extra],stderr:'pipe'}));return c;
 }
 const planned=await start(['--mode','planned']);
 try {
  const {tools}=await planned.listTools();
  assert.ok(tools.every(x=>x.annotations.readOnlyHint));
  for(const e of engines)assert.ok(tools.some(x=>x.name===e+'_plan_draft'));
  const plan=unpack(await planned.callTool({name:'master_plan_draft',arguments:{draft:{file:'planned.yml',text:yaml}}}));
  assert.equal(plan.valid,true);assert.equal(plan.execution,'not-run');assert.equal(plan.saved,false);
  assert.equal(fs.existsSync(path.join(root,'master','scenarios','planned.yml')),false);
 }finally{await planned.close()}
 const policy=pfile(root,{master:{enabled:true}});
 const approved=await start(['--mode','approved','--policy',policy]);
 try {
  const {tools}=await approved.listTools();
  assert.ok(!tools.some(x=>/_(write|save|create)_/.test(x.name)));
  for(const e of engines)assert.ok(tools.some(x=>x.name===e+'_trial_and_record'));
  for(const field of ['provider','providerModule','onRawResult','privateAdapters','localExtension','providerFile','providerKey','reviewTarget','preSteps']){
   const denied=await approved.callTool({name:'master_trial_and_record',arguments:{draft:{file:'injected.yml',text:yaml,[field]:'./private.cjs'}}});
   assert.equal(denied.isError,true);
  }
  assert.equal(unpack(await approved.callTool({name:'ai_control_status',arguments:{}})).attempts,0);
  assert.equal(fs.existsSync(path.join(root,'master','scenarios','injected.yml')),false);
  const pass=unpack(await approved.callTool({name:'master_trial_and_record',arguments:{draft:{file:'approved.yml',text:yaml}}}));
  assert.equal(pass.status,'PASS');assert.equal(pass.saved,true);assert.equal(pass.trialId,undefined);
  assert.equal(fs.readFileSync(path.join(root,'master','scenarios','approved.yml'),'utf8'),yaml);
  const fail=unpack(await approved.callTool({name:'master_trial_and_record',arguments:{draft:{file:'blocked.yml',text:'name: No\nsteps: [{id: x, tool: http, with: {url: https://example.invalid}}]'}}}));
  assert.equal(fail.saved,false);assert.equal(fs.existsSync(path.join(root,'master','scenarios','blocked.yml')),false);
  assert.equal(unpack(await approved.callTool({name:'ai_control_status',arguments:{}})).mode,'approved');
 }finally{await approved.close()}
});

test('trial provider summary strips unknown strings/numbers and raw context, policy cannot declare local providers',async t=>{
 const root=project(t),policy=pfile(root,{master:{enabled:true}});
 await assert.rejects(createGateway({project:root,tool:'master',mode:'approved',policyFile:policy,provider:{version:1}}),/Unknown gateway option/);
 const control=createController({root,policyFile:policy});
 const result=await control.run({engine:'master',projectRoot:path.join(root,'master'),writer:{name:'master_save_workflow',validate:()=>true,handler:()=>({saved:true})},
  draft:{file:'demo.yml',text:yaml},provider:async()=>({status:'PASS',verification:'isolated-runtime',summary:{reason:'RAW_TOKEN_SECRET',scope:'master-local-set-wait-only',stepsCompleted:1,customerId:987654321,accessToken:'ABCDEF0123456789',rawRows:[{sample:'PRIVATE'}]}})});
 assert.equal(result.canCommit,true);
 assert.deepEqual(result.summary,{stepsCompleted:1,scope:'master-local-set-wait-only',reason:'UNCLASSIFIED_PROVIDER_RESULT'});
 assert.doesNotMatch(JSON.stringify(result),/RAW_TOKEN_SECRET|987654321|ABCDEF0123456789|PRIVATE/);
 const prior=JSON.parse(fs.readFileSync(policy,'utf8'));
 for(const key of ['provider','providerModule','onRawResult','responseProvider','resolveAccount']){
  fs.writeFileSync(policy,JSON.stringify({...prior,engines:{master:{enabled:true,[key]:'./private.cjs'}}}));
  assert.throws(()=>createController({root,policyFile:policy}),/AI control policy rejected/);
 }
});
