const assert=require('node:assert/strict'),test=require('node:test'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawnSync}=require('node:child_process');
const project=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'synora-case-media-')));
process.env.SYNORA_PROJECT_ROOT=project;
const {runFlow,runSuite}=require('../dist/src/provider-api');
const {profileSchema}=require('../dist/src/schema/model');
const {caseMediaPolicy,MAX_VIDEO_SECONDS}=require('../dist/src/reports/case-evidence');
const {prepare}=require('../dist/src/engine/prepare');
const device=profileSchema.parse({platform:'android',udid:'fixture-serial',appId:'example.app',systemPort:8201,allowEvidence:true,allowCaseRecording:true});
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jF1sAAAAASUVORK5CYII=';
// Minimal MP4 container passed by fake driver. Native recording/playback needs a real device.
const video=Buffer.from('00000010667479706d70343200000000','hex').toString('base64');
const catalog={'feature.ready':{common:{accessibilityId:'ready'}},'feature.action':{common:{accessibilityId:'action'}},'auth.password':{common:{accessibilityId:'secret-field'}}};
function file(name,body){const p=path.join(project,name);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,body);return p;}
function flow(name,steps,reviewed=true){return file('flows/'+name+'.yml','version: 1\nid: '+name+'\nname: '+name+' fixture\n'+(reviewed?'config: {caseEvidenceScreenRefs: [feature.ready], timeoutMs: 100}\n':'')+'---\n'+steps+'\n');}
const pass=flow('success','- assertVisible: {ref: feature.ready}\n- takeScreenshot: detail');
const fail=flow('failure','- assertText: {target: {ref: feature.ready}, text: expected}');
const unknown=flow('unreviewed','- assertVisible: {accessibilityId: ready}',false);
const transition=flow('transition','- tapOn: {ref: feature.action}');
const setup=flow('setup','- takeScreenshot: setup');
const teardown=flow('cleanup','- takeScreenshot: cleanup');
const credentials=flow('credentials','- assertVisible: {ref: auth.password}');
const privateFlow=flow('private','- inputText: {text: "private-value", target: {ref: feature.ready}}');
const suite=file('suites/sample/report.yml','version: 1\nname: Case media suite\nconfig:\n  environment: sample\n  devices: [fixture]\nlifecycle:\n  setup: {file: flows/setup.yml}\n  teardown: {file: flows/cleanup.yml}\ngroups:\n  - name: Cases\n    flows:\n      - file: flows/success.yml\n      - file: flows/failure.yml\n');
function harness(calls,settings={}){
 let auth=Boolean(settings.auth),known=true;
 const driver={platform:'android',appId:device.appId,find:async selector=>{
  const shown=selector.includes('secret-field')?auth:selector.includes('ready')?known:selector.includes('action');
  return shown?[{isDisplayed:async()=>true,isEnabled:async()=>true,getText:async()=>settings.text||'observed-other',addValue:async()=>{},click:async()=>{if(settings.transition){auth=true;known=false}}}]:[];
 },startCaseRecording:async seconds=>{assert.equal(seconds,MAX_VIDEO_SECONDS);calls.push('start')},
 stopCaseRecording:async()=>{calls.push('stop');return settings.invalidVideo?'invalid':video},
 screenshot:async()=>{calls.push('image');if(settings.invalidImage)throw Error('private-value');return png},
 close:async()=>calls.push('close')};
 if(settings.unsupported){delete driver.startCaseRecording;delete driver.stopCaseRecording;}
 return {factory:async()=>driver,lease:()=>({release(){calls.push('release')}})};
}
const opts=(file,calls,settings={},extra={})=>({file,profile:device,device:'fixture',environment:'sample',values:{},catalog,caseEvidence:true,...harness(calls,settings),...extra});
function result(runId){const d=path.join(project,'test-results',runId,'allure-results');return {d,results:fs.readdirSync(d).filter(n=>n.endsWith('-result.json')).map(n=>JSON.parse(fs.readFileSync(path.join(d,n),'utf8')))};}
function timeline(d,item){const a=item.attachments.find(x=>x.name==='Execution timeline');assert.equal(a.type,'application/json');return JSON.parse(fs.readFileSync(path.join(d,a.source),'utf8'));}
test('PASS/FAIL final media, exact step timing and Allure CLI generation',async()=>{
 const calls=[],ok=await runFlow(opts(pass,calls)),bad=await runFlow(opts(fail,calls));
 assert.equal(ok.status,'passed');assert.equal(bad.status,'failed');
 assert.deepEqual(calls,['start','image','stop','image','close','release','start','stop','image','close','release']);
 for(const [summary,status] of [[ok,'passed'],[bad,'failed']]){
  assert.equal(summary.caseEvidence.screenshot,'captured');assert.equal(summary.caseEvidence.video,'captured');
  const {d,results}=result(summary.runId),[item]=results;assert.equal(item.status,status);
  assert.ok(item.attachments.some(a=>a.name==='Case final screenshot'&&a.type==='image/png'));
  assert.ok(item.attachments.some(a=>a.name==='Case screen recording'&&a.type==='video/mp4'));
  const t=timeline(d,item);assert.equal(t.case.status,status);assert.equal(t.steps.length,summary.steps.length);assert.equal(t.steps[0].startMs,summary.steps[0].startedAtMs);assert.equal(t.steps[0].actual,status==='failed'?'Assertion not met':'Step completed');
  assert.ok(!JSON.stringify(t).includes('observed-other'));
  const cli=spawnSync(process.execPath,[path.resolve(__dirname,'../bin/synora-mobile.js'),'--project',project,'allure',summary.runId],{encoding:'utf8',timeout:90000});assert.equal(cli.status,0,cli.stderr);assert.ok(fs.statSync(path.join(project,'test-results',summary.runId,'allure.html')).size>100);
 }
});
test('suite Allure has isolated media on business cases and no lifecycle evidence',async()=>{
 const calls=[],r=await runSuite(suite,{caseEvidence:true},{profile:()=>device,environment:()=>({}),catalog:()=>catalog,run:o=>runFlow({...o,...harness(calls)})});
 assert.equal(r.status,'failed');assert.equal(r.summaries.length,4);
 const {d,results}=result(r.runId);assert.equal(results.length,4);
 for(const item of results){const t=timeline(d,item),media=item.attachments.filter(a=>['image/png','video/mp4'].includes(a.type));assert.equal(media.length,t.case.phase==='case'?2:0);}
 assert.deepEqual(calls,['close','release','start','image','stop','image','close','release','start','stop','image','close','release','close','release']);
});
test('local recording opt-in, no evidence switch, unsupported and media failures do not change verdict',async()=>{
 for(const [settings,extra,expected] of [[{}, {profile:{...device,allowCaseRecording:false}},'disabled'],[{}, {caseEvidence:false},'disabled'],[{unsupported:true},{},'unavailable'],[{invalidVideo:true,invalidImage:true},{},'unavailable']]){
  const calls=[],r=await runFlow(opts(pass,calls,settings,extra));assert.equal(r.status,'passed');assert.equal(r.caseEvidence.video,expected);
  if(expected==='disabled')assert.ok(!calls.includes('start'));
 }
});
test('known auth screen, unknown transitions, sensitive inputs and raw/unreviewed flows suppress capture',async()=>{
 for(const [f,settings,extra] of [[pass,{auth:true},{}],[transition,{transition:true},{}],[credentials,{auth:true},{}],[privateFlow,{},{}],[unknown,{},{}]]){
  const calls=[],r=await runFlow(opts(f,calls,settings,extra));assert.equal(r.caseEvidence.screenshot,'policy');assert.equal(r.caseEvidence.video,'policy');assert.ok(!calls.includes('image'));
  if(f===transition)assert.deepEqual(calls,['start','stop','close','release']);else assert.ok(!calls.includes('start'));
 }
 const p=prepare(unknown,device,{},catalog);
 assert.equal(caseMediaPolicy({...opts(unknown,[]),environment:'synthetic',factory:undefined},p),'policy');
});
test('Studio run control drives reviewed case evidence on/off through actual queue and fake driver',async()=>{
 file('selectors/demo.yml','version: 1\nselectors:\n  feature.ready: {common: {accessibilityId: ready}}\n  feature.action: {common: {accessibilityId: action}}\n  auth.password: {common: {accessibilityId: secret-field}}\n');
 const calls=[],app=require('../dist/tools/src/server').createApp({profile:()=>device,environment:()=>({}),run:o=>runFlow({...o,...harness(calls)})});
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 const origin='http://127.0.0.1:'+server.address().port;
 try{
  for(const checked of [true,false]){
   const response=await fetch(origin+'/api/run',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({flow:'success.yml',device:'fixture',env:'sample',caseEvidence:checked})});
   assert.equal(response.status,202);const {runId}=await response.json();let state;
   for(let i=0;i<100;i++){state=await(await fetch(origin+'/api/run/'+runId+'/status')).json();if(state.status==='passed')break;await new Promise(r=>setTimeout(r,10));}
   assert.equal(state.status,'passed');assert.equal(state.summary.caseEvidence.video,checked?'captured':'disabled');
   assert.equal(result(runId).results[0].attachments.some(a=>a.type==='video/mp4'),checked);
  }
  assert.equal(calls.filter(c=>c==='start').length,1);
 }finally{await new Promise(r=>server.close(r));}
});
test.after(()=>fs.rmSync(project,{recursive:true,force:true}));

test('reviewed owner provider captures final PASS/FAIL screenshots, never video/auth/unknown screens',async()=>{
 const {createMobileProvider}=require('../dist/src/provider-api');
 const provider=createMobileProvider({reviewTarget:r=>r.device==='fixture'&&r.profile.udid===device.udid&&r.environment==='sample',evidence:{verifyBusinessScreen:async()=>true}});
 for(const [f,settings,expected,status] of [[pass,{},'captured','passed'],[fail,{},'captured','failed'],[pass,{auth:true},'policy','passed'],[transition,{transition:true},'policy','passed']]){
  const calls=[],r=await runFlow(opts(f,calls,settings,{provider}));
  assert.equal(r.status,status);assert.equal(r.caseEvidence.screenshot,expected);
  assert.ok(!calls.includes('start')&&!calls.includes('stop'));
  if(expected==='captured'){assert.equal(r.caseEvidence.video,'disabled');assert.ok(result(r.runId).results[0].attachments.some(a=>a.type==='image/png'));}
  else assert.ok(!calls.includes('image'));
 }
 const denied=createMobileProvider({reviewTarget:()=>true,evidence:{verifyBusinessScreen:async()=>false}});
 const calls=[],r=await runFlow(opts(pass,calls,{}, {provider:denied}));assert.equal(r.caseEvidence.screenshot,'policy');assert.ok(!calls.includes('image'));
});
