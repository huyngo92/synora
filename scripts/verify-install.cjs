#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process');
const release=path.resolve(process.argv[2]||'');
if(!process.argv[2])throw Error('Supply the exact candidate directory');
const rows=JSON.parse(fs.readFileSync(path.join(release,'manifest.json'),'utf8'));
const names=['core','studio','api','web','db','mobile','master','mcp'];
if(rows.length!==names.length||!names.every(n=>rows.some(r=>r.name==='@synora-test/'+n)))throw Error('Unexpected package set');
const version=rows[0].version;if(!/^\d+\.\d+\.\d+$/.test(version)||rows.some(r=>r.version!==version||r.filename!==r.name.replace('@','').replace('/','-')+'-'+version+'.tgz'))throw Error('Mixed or invalid candidate version');
const files=rows.map(r=>{
  if(!/^synora-test-[a-z]+-[0-9]+\.[0-9]+\.[0-9]+(?:-[a-zA-Z0-9.]+)?\.tgz$/.test(r.filename))throw Error('Unsafe name');
  const f=path.join(release,r.filename);
  const sri='sha512-'+crypto.createHash('sha512').update(fs.readFileSync(f)).digest('base64');
  if(sri!==r.integrity||fs.statSync(f).size!==r.size)throw Error('Tarball integrity mismatch');
  return f;
});
const dir=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'synora-install-'));
const run=(cmd,args,env=process.env)=>{const p=spawnSync(cmd,args,{cwd:dir,stdio:'inherit',timeout:180000,env});if(p.status!==0)throw Error('Clean consumer smoke failed: '+cmd);};
try{
  if(process.argv.includes('--offline')){
    const template=JSON.parse(fs.readFileSync(path.join(release,'consumer-lock.template.json'),'utf8'));
    const count=require('./consumer-lock.cjs').materialize(template,rows,release,dir);
    console.log('Offline fixture: reviewed lock-derived graph ('+count+' entries); no fresh dependency resolution.');
    run('npm',['ci','--offline','--omit=dev','--ignore-scripts','--no-audit','--no-fund']);
  }else{
    fs.writeFileSync(path.join(dir,'package.json'),'{"private":true}');
    run('npm',['install','--ignore-scripts','--prefer-offline','--no-audit','--no-fund',...files]);
  }
  for(const name of names){
    const dirPath=path.join(dir,'node_modules','@synora-test',name),pkg=JSON.parse(fs.readFileSync(path.join(dirPath,'package.json'),'utf8'));
    if(fs.realpathSync(dirPath)!==dirPath||pkg.name!== '@synora-test/'+name||pkg.version!==version)throw Error('Installed exact version mismatch');
    for(const field of ['dependencies','peerDependencies','optionalDependencies'])for(const [dependency,pin] of Object.entries(pkg[field]||{}))if(dependency.startsWith('@synora-test/')&&(!names.includes(dependency.slice(13))||pin!==version))throw Error('Installed scoped dependency mismatch');
  }
  for (const name of ['api','db','mobile','master','web','mcp']) {
    const pkg=JSON.parse(fs.readFileSync(path.join(dir,'node_modules','@synora-test',name,'package.json')));
    const bin=pkg.bin['synora-'+name];
    if(!bin||!fs.statSync(path.join(dir,'node_modules','@synora-test',name,bin)).isFile())throw Error('Missing installed bin');
  }
  for(const e of ['api','web','db','master','mobile'])fs.mkdirSync(path.join(dir,e));
  const smoke=path.join(dir,'smoke.mjs');
  fs.writeFileSync(smoke, `import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomBytes,createHash} from 'node:crypto';
import {spawn,spawnSync} from 'node:child_process';
import net from 'node:net';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
for(const [name,exports] of [
 ['@synora-test/core/local-provider',['validateLocalProvider']],
 ['@synora-test/core/allure',['createLocalEvidence','writeAllure','generateAllure']],
 ['@synora-test/api',['discoverCollections','runCollection']],
 ['@synora-test/db',['planTrustedSuite','runTrustedSuite']],
 ['@synora-test/web',['createWebProvider','runTrustedFlow']],
 ['@synora-test/mobile/provider',['createMobileProvider','runFlow','runSuite']],
 ['@synora-test/master',['buildProviderPlan','runWithProviders']]
]) {
 const module=require(name);
 for(const key of exports) assert.equal(typeof module[key],'function',name+' export '+key);
}
console.log('Installed trusted provider and evidence entry points: six packages verified.');
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
const c=new Client({name:'release-smoke',version:'1.0.0'});
try {
 await c.connect(new StdioClientTransport({command:process.execPath,args:['node_modules/@synora-test/mcp/bin/synora-mcp.js','--project',process.cwd(),'--allow-write']}));
 const {tools}=await c.listTools();
 for(const e of ['api','web','db','master','mobile']) {
 assert.ok(tools.some(t=>t.name.startsWith(e+'_')&&t.annotations.readOnlyHint),e+' discovery');
 assert.ok(tools.some(t=>t.name.startsWith(e+'_')&&!t.annotations.readOnlyHint),e+' authoring');
 }
 console.log('Installed MCP: '+tools.length+' tools across five engines');
} finally {await c.close()}
const policy=path.join(process.cwd(),'synora.ai.local.json');
fs.writeFileSync(policy,JSON.stringify({version:1,projectRoot:process.cwd(),environment:'synthetic',approvedTestEnvironment:true,engines:{master:{enabled:true}}}),{mode:0o600});
const ctl=new Client({name:'release-control-smoke',version:'1.0.0'});
try {
 await ctl.connect(new StdioClientTransport({command:process.execPath,args:['node_modules/@synora-test/mcp/bin/synora-mcp.js','--project',process.cwd(),'--test-record','--policy',policy]}));
 const {tools}=await ctl.listTools();
 assert.ok(tools.some(t=>t.name==='ai_control_status'));
 for(const e of ['api','web','db','master','mobile']) {
 assert.ok(tools.some(t=>t.name===e+'_trial_draft'),e+' trial');
 assert.ok(tools.some(t=>t.name===e+'_commit_trial'),e+' commit');
 }
 assert.ok(!tools.some(t=>/_(write|save|create)_/.test(t.name)),'no raw writers');
 const text='name: Fixture\\nsteps:\\n  - id: first\\n    tool: set\\n    with:\\n      vars:\\n        sample: hello\\n';
 const r=await ctl.callTool({name:'master_trial_draft',arguments:{draft:{file:'fixture.yml',text}}});
 assert.ok(!r.isError,JSON.stringify(r));
 const pass=JSON.parse(r.content[0].text);assert.equal(pass.canCommit,true);
 assert.ok(!fs.existsSync('master/scenarios/fixture.yml'));
 const saved=await ctl.callTool({name:'master_commit_trial',arguments:{trialId:pass.trialId}});
 assert.equal(JSON.parse(saved.content[0].text).saved,true);
 assert.ok(fs.existsSync('master/scenarios/fixture.yml'));
 console.log('Installed controlled MCP: five trial/commit providers, PASS-gated save verified.');
} finally {await ctl.close()}
const fullPolicy=path.join(process.cwd(),'synora.full.local.json');
const fullEngines=Object.fromEntries(['api','web','db','master','mobile'].map((e,i)=>[e,{
 enabled:true,studioOrigin:'http://127.0.0.1:'+ (17800+i),environment:'synthetic',aiToken:randomBytes(32).toString('hex'),
 ...(e==='web'?{baseUrl:'http://127.0.0.1:17809'}:{}),
 ...(e==='mobile'?{devices:['demo-device']}:{}),
 ...(e==='master'?{isolatedWorkflowProjectApproved:true}: {})
}]));
fs.writeFileSync(fullPolicy,JSON.stringify({version:1,projectRoot:process.cwd(),environment:'synthetic',approvedTestEnvironment:true,fullAccessApproved:true,allConfiguredTargetsAreTest:true,maxRuns:1,engines:fullEngines}),{mode:0o600});
const full=new Client({name:'release-full-smoke',version:'1.0.0'});
try {
 await full.connect(new StdioClientTransport({command:process.execPath,args:['node_modules/@synora-test/mcp/bin/synora-mcp.js','--project',process.cwd(),'--mode','full-access','--policy',fullPolicy]}));
 const {tools}=await full.listTools();
 for(const e of ['api','web','db','master','mobile'])assert.ok(tools.some(t=>t.name===e+'_full_run'),e+' full provider');
 const result=await full.callTool({name:'ai_control_status',arguments:{}});
 assert.equal(JSON.parse(result.content[0].text).mode,'full-access');
 console.log('Installed Full Access MCP: five native run providers registered (no suite executed).');
}finally{await full.close()}
const starter=path.join(process.cwd(),'starter-workspaces');fs.mkdirSync(starter,{mode:0o700});
const engines=['api','web','db','master','mobile'];
const fixtures={
 api:'automation/demo/bruno.json',
 web:'flows/example.yml',
 db:'synora.db.json',
 master:'scenarios/demo.yml',
 mobile:'configs/devices.local.yml'
};
const sockets=[];
const ports=[];
try{
 for(const engine of engines){
  const socket=net.createServer();sockets.push(socket);
  await new Promise((resolve,reject)=>{socket.once('error',reject);socket.listen(0,'127.0.0.1',resolve);});
  ports.push(socket.address().port);
 }
 assert.equal(new Set(ports).size,engines.length);
}finally{
 await Promise.all(sockets.filter(s=>s.listening).map(s=>new Promise(resolve=>s.close(resolve))));
}
const children=[];
const ended=child=>child.exitCode!==null||child.signalCode!==null;
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function stopOwned(child){
 if(!child.pid)return;
 // A detached Unix process group covers the owned Mobile launcher and its
 // child server. Windows uses a PID-scoped tree termination, not a name match.
 if(process.platform==='win32'){
  if(!ended(child))spawnSync('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{stdio:'ignore',timeout:3000});
 }else{
  try{process.kill(-child.pid,'SIGTERM')}catch{}
 }
 if(!ended(child)){
  await new Promise(resolve=>{
   const done=()=>{clearTimeout(timer);child.removeListener('exit',done);resolve();};
   const timer=setTimeout(done,3000);child.once('exit',done);
   if(ended(child))done();
  });
 }
 if(process.platform!=='win32'){
  try{process.kill(-child.pid,'SIGKILL')}catch{}
 }else if(!ended(child)){
  try{child.kill('SIGKILL')}catch{}
 }
 if(!ended(child))await Promise.race([new Promise(resolve=>child.once('exit',resolve)),sleep(1000)]);
}
let stopping;
function stopAll(){return stopping??=Promise.all(children.map(({child})=>stopOwned(child)));}
const terminate=()=>{void stopAll().finally(()=>process.exit(143));};
process.once('SIGTERM',terminate);
process.once('SIGINT',terminate);
async function inspect({engine,port,child,state}){
 const origin='http://127.0.0.1:'+port,expected=createHash('sha256').update(path.join(starter,engine)).digest('hex');
 const deadline=Date.now()+30000;
 let identity;
 while(Date.now()<deadline&&!ended(child)&&!state.error){
  let response;
  try{response=await fetch(origin+'/api/ai/identity',{redirect:'error',signal:AbortSignal.timeout(1000)});if(response.ok)identity=await response.json();}catch{}
  if(identity){
   // A port collision or wrong project must never count as a successful boot.
   assert.ok(identity.engine===engine&&identity.projectFingerprint===expected,engine+' identity mismatch');
   break;
  }
  await sleep(150);
 }
 assert.ok(identity,engine+' installed Studio did not boot (exit '+String(child.exitCode)+')');
 assert.ok(fs.existsSync(path.join(starter,engine,fixtures[engine])),engine+' isolated starter missing');
 const page=await fetch(origin+'/',{redirect:'error',signal:AbortSignal.timeout(5000)});
 assert.equal(page.status,200,engine+' HTML status');
 assert.ok(/Synora/i.test(await page.text()),engine+' HTML branding missing');
 const css=await fetch(origin+'/synora-ui/synora-legacy.css',{redirect:'error',signal:AbortSignal.timeout(5000)});
 assert.equal(css.status,200,engine+' shared CSS status');
 await css.arrayBuffer();
 if(engine==='master'||engine==='mobile'){
  const health=await fetch(origin+'/health',{redirect:'error',signal:AbortSignal.timeout(5000)});
  const body=await health.json();assert.ok(health.ok&&body.ok===true,engine+' health failed');
  if(engine==='master')assert.equal(body.version,'${version}',engine+' exact runtime version mismatch');
 }
 console.log('Installed '+engine+' Studio: isolated starter identity and HTML/CSS verified.');
}
try {
 for(const [i,engine] of engines.entries()){
  const port=ports[i],state={error:false};
  const child=spawn(process.execPath,['node_modules/@synora-test/'+engine+'/studio/index.js','--port',String(port)],{
   env:{...process.env,SYNORA_STUDIO_WORKSPACE_ROOT:starter},stdio:'ignore',detached:process.platform!=='win32'
  });
  child.once('error',()=>{state.error=true;});
  children.push({engine,port,child,state});
 }
 const outcomes=await Promise.allSettled(children.map(inspect));
 const rejected=outcomes.filter(r=>r.status==='rejected');
 if(rejected.length)throw Error('Installed Studio startup verification failed: '+rejected.map(r=>r.reason?.message||'unknown error').join('; '));
 console.log('Installed Studios: five real entrypoints, isolated loopback workspaces; no suite executed.');
}finally{
 await stopAll();
 process.removeListener('SIGTERM',terminate);
 process.removeListener('SIGINT',terminate);
}
`);
  // Only platform/bootstrap environment variables reach synthetic smoke processes.
  // No CRM/Studio policy, DB credentials, default browser profile or user HOME.
  const smokeEnv=Object.fromEntries(Object.entries(process.env).filter(([key])=>/^(?:PATH|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|PROCESSOR_ARCHITECTURE|OS|LANG|LC_ALL|TZ)$/i.test(key)));
  const home=path.join(dir,'isolated-home'),temp=path.join(home,'tmp');fs.mkdirSync(temp,{recursive:true,mode:0o700});
  for(const folder of ['appdata','localappdata'])fs.mkdirSync(path.join(home,folder),{mode:0o700});
  Object.assign(smokeEnv,{HOME:home,USERPROFILE:home,APPDATA:path.join(home,'appdata'),LOCALAPPDATA:path.join(home,'localappdata'),TMPDIR:temp,TMP:temp,TEMP:temp,NO_PROXY:'127.0.0.1,localhost',no_proxy:'127.0.0.1,localhost'});
  run(process.execPath,[smoke],smokeEnv);
  console.log('Clean consumer install: all eight tarballs verified.');
}finally{fs.rmSync(dir,{recursive:true,force:true});}
