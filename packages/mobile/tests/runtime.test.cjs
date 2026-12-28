const assert=require('node:assert/strict'),test=require('node:test'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawnSync,spawn}=require('node:child_process');
const project=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'synora-mobile-test-')));
process.env.SYNORA_PROJECT_ROOT=project;
const bin=path.resolve(__dirname,'../bin/synora-mobile.js');
function file(name,body){const target=path.join(project,name);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,body);}
const flow='version: 1\nid: example\nname: Example screen\n---\n- assertVisible:\n    accessibilityId: example-label\n';
file('flows/example.yml',flow);
file('flows/helper.yml','version: 1\nid: helper\nname: Example helper\n---\n- runScript:\n    name: example.test\n');
file('helpers/example.cjs', "module.exports=({registerHelper})=>registerHelper('example.test',async()=>{});");
file('configs/devices.local.yml','version: 1\ndevices:\n  example-device:\n    platform: android\n    udid: synthetic-serial\n    appId: example.synthetic\n    systemPort: 8201\n');
file('configs/environments.local.yml','version: 1\nenvironments:\n  synthetic: {}\n');
file('suites/synthetic/example.yml','version: 1\nname: Example suite\nconfig:\n  environment: synthetic\n  devices: [example-device]\n  maxParallel: 1\ngroups:\n  - name: Example\n    flows:\n      - file: flows/example.yml\n');
file('suites/synthetic/rejected.yml','version: 1\nname: Rejected suite\nconfig:\n  account:\n    role: TESTER\n    core: sample\n  environment: synthetic\n  devices: [example-device]\n  maxParallel: 1\ngroups:\n  - name: Example\n    flows:\n      - file: flows/example.yml\n');
file('synora.config.json',JSON.stringify({branding:{productName:'Example Studio',organizationName:'Sample Project'}}));
function cli(...args){return spawnSync(process.execPath,[bin,'--project',project,...args],{encoding:'utf8',timeout:15000});}
test('CLI validates project-local flow, suite and refuses unsupported account scope',()=>{
 const good=cli('validate','example.yml','--device','example-device','--env','synthetic');assert.equal(good.status,0,good.stderr);
 const suite=cli('validate','suites/synthetic/example.yml');assert.equal(suite.status,0,suite.stderr);
 assert.notEqual(cli('validate','suites/synthetic/rejected.yml').status,0);
});
test('helper denied without explicit plugin; accepts reviewed plugin; denies traversal',()=>{
 assert.notEqual(cli('validate','helper.yml').status,0);
 const good=cli('validate','helper.yml','--plugin','helpers/example.cjs');assert.equal(good.status,0,good.stderr);
 assert.notEqual(cli('validate','helper.yml','--plugin','../example.cjs').status,0);
 // Plugin side effects cannot run in a non-human command, let alone replay.
 file('helpers/side-effect.cjs', 'require(\'node:fs\').writeFileSync(\'unexpected-plugin-side-effect\',\'bad\');module.exports=()=>{};');
 const forbidden=cli('help','--plugin','helpers/side-effect.cjs');assert.notEqual(forbidden.status,0);assert.equal(fs.existsSync(path.join(project,'unexpected-plugin-side-effect')),false);
});
test('synthetic fake driver run writes HTML and Allure results; can generate report',async()=>{
 const {runFlow}=require('../dist/src/engine/run');
 const {profile}=require('../dist/src/data/resolve');
 const {generateAllure}=require('../dist/src/reports/allure');
 const selected=profile('example-device');let closed=false,released=false;
 const summary=await runFlow({file:path.join(project,'flows/example.yml'),profile:selected,device:'example-device',environment:'synthetic',values:{},catalog:{},lease:()=>({release(){released=true}}),factory:async()=>({platform:'android',appId:selected.appId,find:async()=>[{isDisplayed:async()=>true,isEnabled:async()=>true}],close:async()=>{closed=true}})});
 assert.equal(summary.status,'passed');assert.ok(closed&&released);
 assert.ok(fs.existsSync(path.join(project,'test-results',summary.runId,'report.html')));
 assert.ok(fs.existsSync(path.join(project,'test-results',summary.runId,'summary.json')));
 const html=await generateAllure(summary.runId,true);assert.ok(fs.statSync(html).size>100);
 const {renderMobilePdf}=require('../dist/src/reports/pdf-report');
 const pdf=await renderMobilePdf(fs.readFileSync(path.join(project,'test-results',summary.runId,'report.html'),'utf8'));
 assert.equal(pdf.subarray(0,5).toString(),'%PDF-');
});
test('helper cannot replay in AI/MCP mode',()=>{
 const {loadProjectPlugin}=require('../dist/src/commands/plugin');loadProjectPlugin('helpers/example.cjs');
 const {prepare}=require('../dist/src/engine/prepare'),{profile}=require('../dist/src/data/resolve');
 assert.throws(()=>prepare(path.join(project,'flows/helper.yml'),profile('example-device'),{},{},false),/AI\/MCP/);
});
test('Studio handles consumer project and resolves package assets; no device actions',async()=>{
 const {createApp}=require('../dist/tools/src/server');
 const app=createApp();const server=app.listen(0,'127.0.0.1');
 try{
 await new Promise(r=>server.once('listening',r));const base='http://127.0.0.1:'+server.address().port;
 assert.equal((await fetch(base+'/health')).status,200);
 assert.match(await(await fetch(base+'/')).text(),/Mobile Studio/);
 assert.match(await(await fetch(base+'/assets/branding.js')).text(),/Example Studio/);
 assert.equal((await fetch(base+'/synora-ui/synora-runner.css')).status,200);
 const suites=await(await fetch(base+'/api/suites')).json();assert.equal(suites.length,1);
 assert.equal((await(await fetch(base+'/api/devices')).json()).length,1);
 assert.equal((await fetch(base+'/configs/devices.local.yml')).status,404);
 }finally{await new Promise(r=>server.close(r));}
});
test.after(()=>fs.rmSync(project,{recursive:true,force:true}));
