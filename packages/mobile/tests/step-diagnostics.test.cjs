const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const project=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'mobile-step-test-')));
process.env.SYNORA_PROJECT_ROOT=project;
const {ProgressTracker,progressResult}=require('../dist/src/engine/progress');
const {safeStepNotice,safeStepFailure}=require('../dist/src/engine/step-diagnostics');
const at='2026-01-02T03:04:05.000Z';
const awaiting='Authentication transition pending (masked).';
const timeout='Authentication transition timed out before a verified screen.';
const plan=(device,key)=>({device,platform:'ios',test:{key,id:'SYNTHETIC',name:'Setup',phase:'setup',ordinal:1,total:1,status:'queued',stepTotal:2,steps:[1,2].map(index=>({id:String(index),index,total:2,command:'runScript',description:'Run helper',status:'queued'}))}});
test('exact milestone allowlist and known reasons refuse any injected values',()=>{
  assert.equal(safeStepNotice(awaiting),awaiting);
  for(const text of [awaiting+' 123456','Private data test@example.invalid','<svg onload=alert(1)>','Bearer sensitive-token'])assert.equal(safeStepNotice(text),undefined);
  assert.equal(safeStepFailure('timeout','Step deadline exceeded'),'Step deadline exceeded');
  assert.equal(safeStepFailure('assertion','Ambiguous selector: 3 visible elements (ref)'),'Selector is ambiguous.');
  assert.match(safeStepFailure('execution','driver raw password: secret'),/Driver or lifecycle/);
});
test('step trace isolation, late events, bounds and reconciled failure detail',()=>{
 const tracker=new ProgressTracker([plan('ios-a','1.1'),plan('ios-b','2.1')]);
 for(const key of ['1.1','2.1']){tracker.apply({kind:'case-start',key,at});tracker.apply({kind:'step-start',key,id:'1',at});}
 tracker.apply({kind:'step-note',key:'1.1',id:'1',at,message:awaiting});tracker.apply({kind:'step-note',key:'1.1',id:'2',at,message:timeout});
 tracker.apply({kind:'step-note',key:'2.1',id:'1',at,message:'123456 test@example.invalid'});
 tracker.apply({kind:'step-note',key:'unknown',id:'1',at,message:timeout});
 tracker.apply({kind:'step-note',key:'1.1',id:'1',at:'private timestamp test@example.invalid',message:timeout});
 assert.equal(tracker.snapshot().updatedAt,at);
 tracker.apply({kind:'step-end',key:'1.1',id:'1',at,status:'passed'});
 tracker.apply({kind:'step-note',key:'1.1',id:'1',at,message:timeout});
 tracker.apply({kind:'step-start',key:'1.1',id:'2',at});
 for(let i=0;i<60;i++)tracker.apply({kind:'step-note',key:'1.1',id:'2',at,message:i%2?timeout:awaiting});
 tracker.apply({kind:'step-end',key:'1.1',id:'2',at,status:'error',failureDetail:'Step deadline exceeded'});
 tracker.apply({kind:'case-end',key:'1.1',at,status:'error',steps:[{id:'2',status:'error',failureDetail:'raw secret 987654'}]});
 const s=tracker.snapshot(),a=s.devices[0].cases[0],b=s.devices[1].cases[0];
 assert.deepEqual(a.steps[0].notices.map(n=>n.message),[awaiting]);assert.equal(a.steps[1].notices.length,48);assert.equal(a.steps[1].notices.at(-1).message,timeout);assert.equal(a.steps[1].failureDetail,'Step deadline exceeded');
 assert.equal(b.steps[0].notices,undefined);assert.equal(b.steps[1].notices,undefined);assert.doesNotMatch(JSON.stringify(s),/123456|test@example|987654|raw secret/);
});
test('summary reconciliation maps unknown exception without exposing contents',()=>{
 const summary={runId:'synthetic',flowId:'synthetic',name:'synthetic',device:'a',status:'error',startedAt:at,endedAt:at,sourceHash:'',steps:[{id:'1',command:'runScript',status:'error',durationMs:100,failureCategory:'execution',error:'driver raw credential 987654'}]};
 const event=progressResult('1.1',summary);assert.match(JSON.stringify(event),/Driver or lifecycle/);assert.doesNotMatch(JSON.stringify(event),/987654|raw credential/);
});
test('real engine with fake driver emits scoped filtered notices and masks typed helper error',async()=>{
 const {registerHelper}=require('../dist/src/commands/registry');
 const {AssertionFailure}=require('../dist/src/engine/errors');
 const {runFlow}=require('../dist/src/engine/run');
 const {profile}=require('../dist/src/data/resolve');
 fs.mkdirSync(path.join(project,'flows'),{recursive:true});fs.mkdirSync(path.join(project,'configs'),{recursive:true});
 fs.writeFileSync(path.join(project,'flows/example.yml'),'version: 1\nid: sample\nname: Example\n---\n- runScript:\n    name: example.rotation\n- runScript:\n    name: example.helper\n');
 fs.writeFileSync(path.join(project,'configs/devices.local.yml'),'version: 1\ndevices:\n  example-device:\n    platform: android\n    udid: synthetic-serial\n    appId: example.synthetic\n    systemPort: 8201\n');
 registerHelper('example.helper',async(c)=>{c.notice(awaiting);c.notice('private source test@example.invalid 123456');throw new AssertionFailure('private assertion 987654');});
 const selected=profile('example-device'),tracker=new ProgressTracker(),logs=[],sessions=[];let observer;
 registerHelper('example.rotation',async()=>{observer(false);observer(true,'deadbeef');observer(true,'raw session private-test@example.invalid');});
 const summary=await runFlow({file:'example.yml',profile:selected,device:'example-device',environment:'synthetic',values:{},catalog:{},lease:()=>({release(){}}),factory:async()=>({platform:'android',appId:selected.appId,sessionTag:'1234abcd',setSessionObserver(fn){observer=fn;},close:async()=>{}}),onSession:(active,tag)=>sessions.push([active,tag]),onProgress:e=>tracker.apply(e),onEvent:line=>logs.push(line)});
 assert.equal(summary.status,'failed');assert.equal(summary.steps[1].error,'Assertion did not match expected result; inspect reviewed report.');
 const step=tracker.snapshot().devices[0].cases[0].steps[1];
 assert.deepEqual(step.notices.map(x=>x.message),['Reviewed helper started.',awaiting]);assert.match(step.failureDetail,/Assertion did not match/);
 assert.deepEqual(sessions,[[true,'1234abcd'],[false,undefined],[true,'deadbeef'],[true,undefined],[false,undefined]]);
 assert.doesNotMatch(JSON.stringify([summary,tracker.snapshot(),logs,sessions]),/123456|987654|test@example|private assertion|private source/);
});
test.after(()=>fs.rmSync(project,{recursive:true,force:true}));
