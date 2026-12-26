'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const runText='name: Trial only\nvars:\n  seed: 0.02\nsteps:\n  - id: first\n    tool: set\n    with:\n      vars:\n        copied: "${vars.seed}"\n  - id: pause\n    tool: wait\n    with:\n      seconds: "${steps.first.copied}"\n  - id: last\n    tool: set\n    with:\n      vars:\n        marker: "${steps.pause.status}"\n';
async function setup(t){
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'synora-master-trial-')));
 const {trial}=await import('@synora-test/master/mcp/trial');
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 return {root,run:(text=runText,policy={enabled:true},draftExtra={})=>trial({projectRoot:root,writeTool:'master_save_workflow',draft:{file:'trial.yml',text,...draftExtra},policy})};
}
test('Master MCP trial resolves context and runs bounded wait without writing project or connecting',async t=>{
 const {root,run}=await setup(t);
 const result=await run();
 assert.equal(result.status,'PASS');
 assert.equal(result.verification,'isolated-runtime');
 assert.deepEqual(result.summary,{scope:'master-local-set-wait-only',reason:'local_execution_passed',stepsPlanned:3,stepsCompleted:3,setSteps:2,waitSteps:1,waitMs:20,externalStepsExecuted:0,businessAssertions:0});
 assert.deepEqual(fs.readdirSync(root),[]);
 assert.doesNotMatch(JSON.stringify(result),/copied|marker|seed/);
});
test('Master policy is operator opt-in and bounds actual wait/step budgets',async t=>{
 const {root,run}=await setup(t);
 for(const policy of [{}, {enabled:false}, {enabled:true,maxWaitMs:null}, {enabled:true,maxWaitMs:19}, {enabled:true,maxSteps:2},{enabled:true,maxSteps:100}, {enabled:true,maxWaitMs:100000}, {enabled:true,allowExternal:true}]){
  const r=await run(runText,policy); assert.equal(r.status,'BLOCKED'); assert.equal(r.verification,'none');
 }
 assert.deepEqual(fs.readdirSync(root),[]);
});
test('Master refuses unsafe tools, disabled-step bypasses, hooks and credential/template expressions',async t=>{
 const {root,run}=await setup(t);
 const variants=[
  'name: Bad\nsteps: [{id: x, tool: api, with: {collectionId: example}}]',
  'name: Bad\nsteps: [{id: x, tool: web, with: {suite: example}}]',
  'name: Bad\nsteps: [{id: x, tool: database, with: {suite: example}}]',
  'name: Bad\nsteps: [{id: x, tool: mobile, with: {suite: example}}]',
  'name: Bad\nsteps: [{id: x, tool: http, with: {url: "http://127.0.0.1:1", method: POST}}]',
  'name: Bad\nsteps: [{id: x, tool: shell, with: {command: "echo unsafe"}}]',
  'name: Bad\nsteps: [{id: x, tool: http, enabled: false, with: {url: "http://127.0.0.1:1"}}]',
  runText+'\nwebhook: {url: "https://example.invalid"}\n',
  runText+'\nschedule: "*/1 * * * *"\n',
  runText.replace('"${vars.seed}"','"${env.HOME}"'),
  runText.replace('"${vars.seed}"','"${vars.seed | fallback}"'),
  runText.replace('"${vars.seed}"','prefix-${vars.seed}'),
  runText.replace('"${vars.seed}"','"${random:3}"'),
  runText.replace('tool: set\n','tool: set\n    when: false\n'),
  runText.replace('tool: set\n','tool: set\n    retry: 10\n'),
  runText.replace('copied: "${vars.seed}"','password: demo-secret'),
  runText.replace('copied: "${vars.seed}"','copied: {nested: value}'),
  runText.replace('copied: "${vars.seed}"','constructor: value')
 ];
 for(const text of variants){const r=await run(text);assert.equal(r.status,'BLOCKED',text);assert.equal(r.verification,'none');}
 assert.deepEqual(fs.readdirSync(root),[]);
});
test('Master valid reference with missing variable fails, no result content returned',async t=>{
 const {root,run}=await setup(t);
 const r=await run(runText.replace('"${vars.seed}"','"${vars.missing}"'));
 assert.equal(r.status,'FAIL');
 assert.equal(r.verification,'none');
 assert.doesNotMatch(JSON.stringify(r),/vars\.missing/);
 assert.deepEqual(fs.readdirSync(root),[]);
});
