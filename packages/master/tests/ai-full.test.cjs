'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http'),crypto=require('node:crypto'),{spawn}=require('node:child_process');
const cli=path.resolve(__dirname,'../bin/synora-master.js');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const sha=s=>crypto.createHash('sha256').update(s).digest('hex');
const listen=s=>new Promise(r=>s.listen(0,'127.0.0.1',r));
test('Master Full guarded Studio: exact environment/hash, own receipts, native local HTTP and authenticated child dispatch', {timeout:20000},async t=>{
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'synora-master-full-')));
 const project=path.join(root,'master'),api=path.join(root,'api'),masterToken=crypto.randomBytes(32).toString('hex'),childToken=crypto.randomBytes(32).toString('hex');
 fs.mkdirSync(path.join(project,'scenarios'),{recursive:true});fs.mkdirSync(api);
 const id='synthetic-child-run';
 let dispatches=0,legacy=0,fixtureHits=0;
 const fake=http.createServer(async(q,r)=>{
  r.setHeader('Content-Type','application/json');
  const reply=x=>r.end(JSON.stringify(x));
  if(q.url==='/api/ai/identity')return reply({engine:'api',projectFingerprint:sha(api)});
  if(q.url==='/fixture'){fixtureHits++;return reply({fixture:'synthetic only'});}
  if(!q.url.startsWith('/api/ai/full/')){legacy++;r.statusCode=403;return reply({});}
  if(q.headers['x-synora-ai-token']!==childToken){r.statusCode=403;return reply({});}
  if(q.method==='POST'&&q.url==='/api/ai/full/run'){
   const chunks=[];for await(const c of q)chunks.push(c);const body=JSON.parse(Buffer.concat(chunks).toString());
   assert.deepEqual(body,{collectionId:'demo',environment:'synthetic',insecure:false});dispatches++;return reply({id,status:'queued'});
  }
  if(q.url==='/api/ai/full/run/'+id+'/status')return reply({id,status:'done',exitCode:0,summary:{totalRequests:1,passCount:1,failCount:0,errorCount:0}});
  r.statusCode=404;reply({});
 });
 await listen(fake);const childOrigin='http://127.0.0.1:'+fake.address().port;
 const q=http.createServer();await listen(q);const port=q.address().port;await new Promise(r=>q.close(r));const origin='http://127.0.0.1:'+port;
 fs.writeFileSync(path.join(project,'synora.master.json'),JSON.stringify({httpOrigins:[childOrigin],tools:{api:{endpoint:childOrigin}}}));
 const policyFile=path.join(root,'synora.ai.local.json');
 fs.writeFileSync(policyFile,JSON.stringify({version:1,projectRoot:root,environment:'synthetic',approvedTestEnvironment:true,fullAccessApproved:true,allConfiguredTargetsAreTest:true,engines:{
  master:{enabled:true,studioOrigin:origin,environment:'synthetic',aiToken:masterToken,isolatedWorkflowProjectApproved:true,approvedHttpOrigins:[childOrigin],maxChildRuns:1},
  api:{enabled:true,studioOrigin:childOrigin,environment:'synthetic',aiToken:childToken}
 }}),{mode:0o600});
 const cases={
  'local.yml':'name: Local\nenv: synthetic\nsteps: [{id: assign, tool: set, with: {sample: hello}}]',
  'slow.yml':'name: Slow\nenv: synthetic\nsteps: [{id: pause, tool: wait, with: {seconds: 3}}]',
  'child.yml':'name: Fake child\nenv: synthetic\nsteps: [{id: call, tool: api, with: {collection: demo, env: synthetic}}]',
  'http.yml':'name: Fake HTTP\nenv: synthetic\nsteps: [{id: check, tool: http, with: {url: "'+childOrigin+'/fixture"}}]',
  'wrong.yml':'name: Wrong\nenv: prod\nsteps: [{id: assign, tool: set, with: {sample: hello}}]',
  'untagged.yml':'name: Untagged\nsteps: [{id: assign, tool: set, with: {sample: hello}}]',
  'database.yml':'name: Missing policy\nenv: synthetic\nsteps: [{id: call, tool: database, with: {suite: demo.yml}}]',
  'override.yml':'name: Bad override\nenv: synthetic\nsteps: [{id: call, tool: api, with: {collection: demo, envVars: {secret: unsafe}}}]',
  'shell.yml':'name: Bad step\nenv: synthetic\nsteps: [{id: call, tool: shell, enabled: false, with: {run: echo forbidden}}]'
 };
 for(const [f,v] of Object.entries(cases))fs.writeFileSync(path.join(project,'scenarios',f),v);
 const child=spawn(process.execPath,[cli,'studio','--project',project,'--port',String(port)],{env:{...process.env,SYNORA_AI_FULL_POLICY:policyFile},stdio:'ignore'});
 t.after(async()=>{if(child.exitCode===null){child.kill();await new Promise(r=>child.once('exit',r));}await new Promise(r=>fake.close(r));fs.rmSync(root,{recursive:true,force:true});});
 let ready=false;for(let i=0;i<50;i++){try{ready=(await fetch(origin+'/health')).ok;if(ready)break;}catch{}if(child.exitCode!==null)break;await sleep(100);}
 assert.ok(ready,'Studio started');
 assert.deepEqual(await(await fetch(origin+'/api/ai/identity')).json(),{engine:'master',projectFingerprint:sha(project)});
 const requestRaw=(method,route,body,token=masterToken)=>fetch(origin+route,{method,headers:{'X-Synora-AI-Token':token,...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});
 const request=async(method,route,body)=>{const r=await requestRaw(method,route,body);if(!r.ok)throw Error('request rejected '+r.status);return r.json()};
 assert.equal((await requestRaw('POST','/api/ai/full/list',{environment:'synthetic'},'0'.repeat(64))).status,403);
 assert.equal((await requestRaw('POST','/api/ai/full/list',{environment:'prod'})).status,400);
 const {createFullTools}=await import('@synora-test/master/mcp/full');
 const tools=Object.fromEntries(createFullTools({projectRoot:project,policy:{enabled:true,studioOrigin:origin,environment:'synthetic',aiToken:masterToken,isolatedWorkflowProjectApproved:true,maxChildRuns:1},request}).map(x=>[x.name,x.handler]));
 const list=await tools.master_full_list({});
 assert.deepEqual(list.scenarios.map(x=>x.file).sort(),['child.yml','http.yml','local.yml','slow.yml']);
 await assert.rejects(tools.master_full_run({file:'local.yml',expectedSha256:'0'.repeat(64)}));
 await assert.rejects(tools.master_full_run({file:'local.yml',expectedSha256:sha(cases['local.yml']),only:['unknown']}));
 await assert.rejects(tools.master_full_run({file:'local.yml',expectedSha256:sha(cases['local.yml']),text:'inline attempt'}));
 await assert.rejects(tools.master_full_status({runId:'unknown-run'}));
 async function execute(file){
  const r=await tools.master_full_run({file,expectedSha256:sha(cases[file])});
  for(let i=0;i<60;i++){const s=await tools.master_full_status({runId:r.runId});if(['pass','fail','cancelled'].includes(s.state))return s;await sleep(100);}
  throw Error('run remained active');
 }
 for(const file of ['local.yml','http.yml','child.yml']){
  const r=await execute(file);assert.equal(r.state,'pass',file);assert.equal(r.counts.pass,1);
  assert.equal('context' in r,false);assert.equal('log' in r,false);assert.equal('steps' in r,false);
 }
 assert.equal(dispatches,1);assert.equal(legacy,0);assert.equal(fixtureHits,1);
 const slow=await tools.master_full_run({file:'slow.yml',expectedSha256:sha(cases['slow.yml'])});
 assert.equal((await tools.master_full_cancel({runId:slow.runId})).cancelRequested,true);
});
