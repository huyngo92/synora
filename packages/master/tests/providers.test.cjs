const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawnSync}=require('node:child_process');
const api=require('@synora-test/master');
const {runWithProviders,buildProviderPlan,providerScenarioDigest,renderProviderReport,providerAllureCases}=api;
function project(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'synora-provider-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return fs.realpathSync(dir);}
function opts(t,scenario,providers,captures={},runtimeInputs={},approved=[]){
 const root=project(t);
 const steps=Object.fromEntries(scenario.steps.map(s=>[s.id,{provider:s.provider,tool:s.tool,captures:captures[s.id]??{}}]));
 return {project:root,scenario,providers,runtimeInputs,review:{version:1,project:root,scenarioSha256:providerScenarioDigest(scenario),runtimeInputs:approved,steps}};
}
function provider(tool,execute){return {version:1,tool,execute};}
function assertNoRaw(value,raw){for(const v of raw)assert.ok(!JSON.stringify(value).includes(v),'raw value unexpectedly persisted');}
test('programmatic package orchestrates synthetic API → web → DB → named lifecycle callback; reports and events contain no private data',async t=>{
 const marker='PRIVATE_FIXTURE_TOKEN_q9z',row='PRIVATE_SYNTHETIC_ROW_r6',runtime='PRIVATE_RUNTIME_v7';
 const seen=[],events=[];
 const scenario={name:'Private scenario name',vars:{seed:'private-initial'},steps:[
  {id:'read',provider:'getSample',tool:'api',with:{credential:'${vars.localSecret}'}},
  {id:'browser',provider:'inspectSample',tool:'web',with:{key:'${steps.read.sampleKey}' }},
  {id:'database',provider:'checkSample',tool:'database',with:{bind:'${vars.browserValue}'}},
  {id:'finish',provider:'trustedCleanup',tool:'shell',with:{row:'${vars.rowValue}' }}
 ]};
 const providers={
  getSample:provider('api',({inputs,signal})=>{assert.equal(inputs.credential,runtime);assert.equal(signal.aborted,false);seen.push('api');return{pass:true,capture:{response:{body:{id:marker},unmapped:'PRIVATE_UNUSED'}}};}),
  inspectSample:provider('web',({inputs})=>{assert.equal(inputs.key,marker);seen.push('web');return {pass:true,capture:{value:'fixture-key'}};}),
  checkSample:provider('database',({inputs})=>{assert.equal(inputs.bind,'fixture-key');seen.push('db');return{pass:true,capture:{rows:[{code:row,other:'PRIVATE_UNMAPPED'}]}};}),
  trustedCleanup:provider('shell',({inputs})=>{assert.equal(inputs.row,row);seen.push('cleanup');return{pass:true};})
 };
 const o=opts(t,scenario,providers,{read:{sampleKey:'response.body.id'},browser:{browserValue:'value'},database:{rowValue:'rows[0].code'}},{localSecret:runtime},['localSecret']);
 const plan=buildProviderPlan(o);assert.equal(plan.steps.length,4);assert.equal(plan.dataEdges.length,3);assertNoRaw(plan,[marker,row,runtime,'read','sampleKey','private-initial','Private scenario name']);
 const result=await runWithProviders({...o,onEvent:e=>events.push(e)});
 assert.deepEqual(seen,['api','web','db','cleanup']);
 assert.equal(result.state,'pass');assert.equal(result.steps.filter(s=>s.status==='pass').length,4);
 assert.deepEqual(result.context,{vars:{},steps:{}});assert.deepEqual(result.data,[]);assert.deepEqual(result.steps.map(s=>s.outputs),[{},{},{},{}]);assert.ok(events.length>=6);
 assertNoRaw([result,events,renderProviderReport(result),providerAllureCases(result)],[marker,row,runtime,'PRIVATE_UNUSED','PRIVATE_UNMAPPED','private-initial','Private scenario name','sampleKey','localSecret']);
 assert.deepEqual(fs.readdirSync(o.project),[]); // no default data or report writes
});
test('entire review is checked before earlier providers run; mutated YAML, absent callback, wrong project, excess runtime input denied',async t=>{
 let calls=0;const scenario={name:'Review',steps:[{id:'first',tool:'api',provider:'sample'},{id:'later',tool:'database',provider:'verify'}]};
 const o=opts(t,scenario,{sample:provider('api',()=>{calls++;return{pass:true};}),verify:provider('database',()=>{calls++;return{pass:true};})});
 await assert.rejects(runWithProviders({...o,scenario:{...scenario,name:'Changed'}}),/scenario or project changed/);
 await assert.rejects(runWithProviders({...o,providers:{sample:o.providers.sample}}),/provider not installed/);
 await assert.rejects(runWithProviders({...o,providers:{...o.providers,verify:provider('shell',()=>({pass:true}))}}),/provider incompatible/);
 await assert.rejects(runWithProviders({...o,project:project(t)}),/scenario or project changed/);
 await assert.rejects(runWithProviders({...o,runtimeInputs:{unexpected:'value'}}),/runtime input not reviewed/);
 await assert.rejects(runWithProviders({...o,review:{...o.review,steps:{...o.review.steps,later:{provider:'sample',tool:'database'}}}}),/provider binding changed/);
 assert.equal(calls,0);
});
test('unreviewed or forward references, duplicate capture names and env injection are denied', async t=>{
 const providers={sample:provider('api',()=>({pass:true,capture:{value:1}}))};
 for(const [steps,captures,vars] of [
  [[{id:'first',tool:'api',provider:'sample',with:{data:'${steps.second.value}'}},{id:'second',tool:'api',provider:'sample'}],{second:{value:'value'}},{}],
  [[{id:'first',tool:'api',provider:'sample',with:{data:'${env.USER}'}}],{},{}],
  [[{id:'first',tool:'api',provider:'sample',with:{data:'${vars.unapproved}'}}],{},{}],
  [[{id:'first',tool:'api',provider:'sample'}],{first:{existing:'value'}},{existing:'v'}],
  [[{id:'first',tool:'api',provider:'sample'}],{first:{value:'constructor.prototype'}},{}]
 ]){
  const o=opts(t,{name:'Reject refs',steps,vars},providers,captures);
  await assert.rejects(runWithProviders(o),/Provider review denied/);
 }
});
test('capture failure does not leak raw values, publish partial data, or invoke dependent step even if continuation allowed', async t=>{
 let dependent=0;const scenario={name:'Partial',stopOnFailure:false,steps:[{id:'api',tool:'api',provider:'read'},{id:'db',tool:'database',provider:'write',with:{bind:'${vars.valid}'}}]};
 const o=opts(t,scenario,{
  read:provider('api',()=>({pass:true,capture:{first:'PRIVATE_PARTIAL'}})),
  write:provider('database',()=>{dependent++;return {pass:true};})
 },{api:{valid:'first',missing:'absent'}});
 const result=await runWithProviders(o);
 assert.equal(result.state,'fail');assert.equal(dependent,0);assert.deepEqual(result.steps.map(s=>s.status),['fail','fail']);
 assertNoRaw(result,['PRIVATE_PARTIAL','first','absent']);
});
test('provider throw sanitized and no later execution after timeout even with continueOnError',async t=>{
 let later=0,aborted=false;
 const scenario={name:'Failure',stopOnFailure:false,steps:[{id:'one',tool:'api',provider:'sample',timeout:1,continueOnError:true},{id:'two',tool:'database',provider:'write'}]};
 const o=opts(t,scenario,{sample:provider('api',({signal})=>new Promise(resolve=>signal.addEventListener('abort',()=>{aborted=true;resolve({pass:true,capture:{value:'PRIVATE_LATE'}})},{once:true}))),write:provider('database',()=>{later++;return{pass:true};})});
 const result=await runWithProviders(o);
 assert.equal(result.state,'fail');assert.equal(aborted,true);assert.equal(later,0);assert.equal(result.steps[1].status,'skip');assertNoRaw(result,['PRIVATE_LATE']);
 const p=opts(t,{name:'Throw',steps:[{id:'one',tool:'api',provider:'sample'}]},{sample:provider('api',()=>{throw Error('PRIVATE_DRIVER_ERROR');})});
 const failed=await runWithProviders(p);assert.equal(failed.state,'fail');assertNoRaw([failed,renderProviderReport(failed)],['PRIVATE_DRIVER_ERROR']);
});
test('external cancellation stops dispatch, no retries or raw capture', async t=>{
 const ac=new AbortController();let later=0;
 const o=opts(t,{name:'Cancellation',steps:[{id:'one',tool:'api',provider:'sample'},{id:'two',tool:'database',provider:'write'}]},{
  sample:provider('api',()=>{ac.abort();return {pass:true};}),write:provider('database',()=>{later++;return{pass:true};})
 });
 const run=await runWithProviders({...o,signal:ac.signal});assert.equal(run.state,'cancelled');assert.equal(later,0);assert.ok(run.steps.every(x=>x.status==='cancelled'));
});
test('default CLI denies named providers, including disabled named provider steps, before creating runs',t=>{
 const p=project(t);fs.mkdirSync(path.join(p,'scenarios'));
 const cli=path.resolve(__dirname,'../bin/synora-master.js');
 for(const [i,enabled] of [true,false].entries()){
  const file='provider'+i+'.yml';fs.writeFileSync(path.join(p,'scenarios',file),'name: Test\nsteps:\n - id: sample\n   tool: api\n   provider: local\n   enabled: '+enabled+'\n');
  const r=spawnSync(process.execPath,[cli,'plan',file,'--project',p],{encoding:'utf8'});assert.equal(r.status,2,r.stderr);
 }
 assert.deepEqual(fs.readdirSync(path.join(p,'runs')),[]);
});
