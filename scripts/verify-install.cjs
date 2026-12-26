#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process');
const release=path.resolve(process.argv[2]||'');
if(!process.argv[2])throw Error('Supply the exact candidate directory');
const rows=JSON.parse(fs.readFileSync(path.join(release,'manifest.json'),'utf8'));
const names=['core','studio','api','web','db','mobile','master','mcp'];
if(rows.length!==names.length||!names.every(n=>rows.some(r=>r.name==='@synora-test/'+n)))throw Error('Unexpected package set');
const files=rows.map(r=>{
  if(!/^synora-test-[a-z]+-[0-9]+\.[0-9]+\.[0-9]+(?:-[a-zA-Z0-9.]+)?\.tgz$/.test(r.filename))throw Error('Unsafe name');
  const f=path.join(release,r.filename);
  const sri='sha512-'+crypto.createHash('sha512').update(fs.readFileSync(f)).digest('base64');
  if(sri!==r.integrity)throw Error('Tarball integrity mismatch');
  return f;
});
const dir=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'synora-install-'));
const run=(cmd,args)=>{const p=spawnSync(cmd,args,{cwd:dir,stdio:'inherit',timeout:180000});if(p.status!==0)throw Error('Clean consumer smoke failed: '+cmd);};
try{
  fs.writeFileSync(path.join(dir,'package.json'),'{"private":true}');
  run('npm',['install','--ignore-scripts',process.argv.includes('--offline')?'--offline':'--prefer-offline','--no-audit','--no-fund',...files]);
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
import {spawn} from 'node:child_process';
import net from 'node:net';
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
const starter=path.join(process.cwd(),'starter-workspaces');fs.mkdirSync(starter);
const socket=net.createServer();
await new Promise((resolve,reject)=>{socket.once('error',reject);socket.listen(0,'127.0.0.1',resolve)});
const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));
const {SYNORA_AI_FULL_POLICY,...cleanEnv}=process.env;
const child=spawn(process.execPath,['node_modules/@synora-test/web/studio/index.js','--port',String(port)],{env:{...cleanEnv,SYNORA_STUDIO_WORKSPACE_ROOT:starter},stdio:'pipe'});
let logs='';child.stdout.on('data',x=>logs+=x);child.stderr.on('data',x=>logs+=x);
try {
 let identity;
 for(let i=0;i<100;i++){
   if(child.exitCode!==null)break;
   try{const r=await fetch('http://127.0.0.1:'+port+'/api/ai/identity',{signal:AbortSignal.timeout(700)});if(r.ok){identity=await r.json();break}}catch{}
   await new Promise(r=>setTimeout(r,150));
 }
 assert.equal(identity?.engine,'web',logs);
 assert.equal(identity.projectFingerprint,createHash('sha256').update(path.join(starter,'web')).digest('hex'));
 assert.ok(fs.existsSync(path.join(starter,'web','flows','example.yml')));
 console.log('Installed Web Studio: no --project required, isolated starter workspace verified.');
}finally{
 if(child.exitCode===null){child.kill('SIGTERM');await new Promise(r=>child.once('exit',r));}
}
`);
  run(process.execPath,[smoke]);
  console.log('Clean consumer install: all eight tarballs verified.');
}finally{fs.rmSync(dir,{recursive:true,force:true});}
