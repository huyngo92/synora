const assert=require('node:assert/strict'), test=require('node:test'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {pathToFileURL}=require('node:url');
const header='version: 1\nid: sample\nname: Synthetic screen\n---\n';
const policy={enabled:true,mode:'synthetic',platform:'android',timeoutMs:100,elements:[
 {accessibilityId:'demo-label',visible:true,text:'Hello'},
 {accessibilityId:'demo-dialog',visible:false}
]};
async function useTrial(t){
 const project=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'synora-mobile-trial-')));
 t.after(()=>fs.rmSync(project,{recursive:true,force:true}));
 const {trial}=await import(pathToFileURL(path.resolve(__dirname,'../mcp/trial.js')).href);
 return {project,run:(steps,p=policy,extras={})=>trial({projectRoot:project,writeTool:'mobile_save_yaml',policy:p,draft:{file:'flows/sample.yml',yaml:header+steps,...extras}})};
}
test('Mobile trial uses actual assertion engine, with no device, no official writes, no live proof',async t=>{
 const {project,run}=await useTrial(t);
 const got=await run('- assertVisible:\n    accessibilityId: demo-label\n- assertText:\n    target:\n      accessibilityId: demo-label\n    text: Hello\n- assertNotVisible:\n    accessibilityId: demo-dialog\n');
 assert.equal(got.status,'PASS');
 assert.equal(got.verification,'simulated');assert.equal(got.summary.liveConnection,false);assert.equal(got.summary.passed,3);
 assert.deepEqual(fs.readdirSync(project),[]);
 assert.equal(JSON.stringify(got).includes('Hello'),false);
 assert.equal(JSON.stringify(got).includes('demo-label'),false);
});
test('Mobile trial blocks unapproved selectors, actions, suites, real endpoints, and credentials; fails genuine assertion mismatches',async t=>{
 const {project,run}=await useTrial(t);
 const visible='- assertVisible:\n    accessibilityId: demo-label\n';
 const mismatch='- assertText:\n    target:\n      accessibilityId: demo-label\n    text: World\n';
 assert.equal((await run(mismatch)).status,'FAIL');
 assert.equal((await run('- assertVisible:\n    accessibilityId: demo-dialog\n')).status,'FAIL');
 assert.equal((await run(visible,{...policy,elements:[...policy.elements,policy.elements[0]]})).status,'FAIL');
 assert.equal((await run(visible,{})).status,'BLOCKED');
 assert.equal((await run(visible,{...policy,appiumUrl:'http://127.0.0.1:4723'})).status,'BLOCKED');
 assert.equal((await run(visible,{...policy,mode:'live'})).status,'BLOCKED');
 assert.equal((await run(visible,policy,{file:'suites/synthetic/demo.yml'})).status,'BLOCKED');
 assert.equal((await run('- assertVisible:\n    accessibilityId: unknown\n')).status,'BLOCKED');
 for(const steps of [
   '- tapOn:\n    accessibilityId: demo-label\n','- launchApp: null\n','- stopApp: null\n','- back: null\n',
   '- inputText: test\n','- swipe:\n    direction: up\n','- takeScreenshot: demo\n','- runFlow:\n    file: unknown.yml\n',
   '- assertVisible:\n    xpath: //Node\n','- assertVisible:\n    ref: secret\n','- assertText:\n    target:\n      accessibilityId: demo-label\n    text: password\n'
 ]) assert.equal((await run(visible+steps)).status,'BLOCKED',steps);
 assert.deepEqual(fs.readdirSync(project),[]);
});
