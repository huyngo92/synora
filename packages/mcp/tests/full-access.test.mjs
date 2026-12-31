import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {createHash,randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {createFullAccess} from '../src/full-access.js';
import {createGateway,engines} from '../src/server.js';
const cli=fileURLToPath(new URL('../bin/synora-mcp.js',import.meta.url));
const hash=s=>createHash('sha256').update(s).digest('hex');
function project(t){
 const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'synora-full-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 for(const e of engines)fs.mkdirSync(path.join(root,e));
 return root;
}
function config(root,origin,environment='qa-isolated'){
 return {version:1,projectRoot:root,environment:'qa',approvedTestEnvironment:true,fullAccessApproved:true,allConfiguredTargetsAreTest:true,maxRuns:1,
  engines:{api:{enabled:true,studioOrigin:origin,environment,aiToken:'a'.repeat(64)}}};
}
function policyFile(root,policy){
 const file=path.join(root,'synora.full.local.json');fs.writeFileSync(file,JSON.stringify(policy),{mode:0o600});return file;
}
test('Full Access verifies exact Studio identity, test env, budget and narrow route surface',async t=>{
 const root=project(t);let runHits=0,identityHash='mismatch';
 const server=http.createServer((q,r)=>{
  const out=v=>{r.setHeader('content-type','application/json');r.end(JSON.stringify(v));};
  if(q.url==='/api/ai/identity')return out({engine:'api',projectFingerprint:identityHash});
  if(q.url==='/api/ai/full/run'&&q.method==='POST'){assert.equal(q.headers['x-synora-ai-token'],'a'.repeat(64));runHits++;return out({id:randomUUID(),status:'queued'});}
  r.statusCode=404;out({});
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>server.close());
 const origin='http://127.0.0.1:'+server.address().port;
 const file=policyFile(root,config(root,origin));
 const control=createFullAccess({root,policyFile:file}),req=control.request('api',path.join(root,'api'));
 await assert.rejects(req('POST','/api/ai/full/run',{}));assert.equal(runHits,0);
 identityHash=hash(path.join(root,'api'));
 await assert.rejects(req('POST','/api/run',{}));await assert.rejects(req('GET','/api/run/x/log'));await assert.rejects(req('GET','/api/ai/full/list?unsafe=1'));
 assert.equal(runHits,0);
 assert.equal((await req('POST','/api/ai/full/run',{})).status,'queued');assert.equal(runHits,1);
 await assert.rejects(req('POST','/api/ai/full/run',{}));assert.equal(runHits,1);
 assert.equal(control.status().remainingRuns,0);
 fs.appendFileSync(file,' ');await assert.rejects(req('GET','/api/ai/full/list'));
});
test('Full Access default denied; rejects public policy, production category and ambiguous legacy flags',async t=>{
 const root=project(t),data=config(root,'http://127.0.0.1:17733');
 const file=policyFile(root,{...data,fullAccessApproved:false});
 assert.throws(()=>createFullAccess({root,policyFile:file}));
 fs.writeFileSync(file,JSON.stringify({...data,environment:'prod'}));assert.throws(()=>createFullAccess({root,policyFile:file}));
 fs.writeFileSync(file,JSON.stringify(config(root,'http://127.0.0.1:17733','prod-live')));assert.throws(()=>createFullAccess({root,policyFile:file}));
 fs.writeFileSync(file,JSON.stringify(data));fs.chmodSync(file,0o644);assert.throws(()=>createFullAccess({root,policyFile:file}));fs.chmodSync(file,0o600);
 await assert.rejects(createGateway({project:root,mode:'full-access',allowWrite:true,policyFile:file}));
});
test('Full Access MCP can author and run in selected operator-approved API project but not other engines or foreign runs', {timeout:30000},async t=>{
 const root=project(t),col=path.join(root,'api','automation','fixture');
 fs.mkdirSync(path.join(col,'environments'),{recursive:true});
 fs.writeFileSync(path.join(col,'bruno.json'),JSON.stringify({version:'1',name:'Fixture',type:'collection'}));
 fs.writeFileSync(path.join(col,'environments','qa-isolated.bru'),'vars {\n  baseUrl: http://127.0.0.1:9998\n}\n');
 let submitted=0,cancelled=0;
 const runId=randomUUID();
 const server=http.createServer((q,r)=>{
   const json=v=>{r.setHeader('content-type','application/json');r.end(JSON.stringify(v));};
   if(q.url==='/api/ai/identity')return json({engine:'api',projectFingerprint:hash(path.join(root,'api'))});
   if(q.url==='/api/ai/full/run'&&q.method==='POST'){
     const chunks=[];q.on('data',c=>chunks.push(c));q.on('end',()=>{const body=JSON.parse(Buffer.concat(chunks));assert.equal(body.environment,'qa-isolated');submitted++;json({id:runId,status:'queued'});});return;
   }
   if(q.url==='/api/ai/full/run/'+runId+'/status'&&q.method==='GET')return json({id:runId,status:'done',summary:{totalRequests:1,passCount:1},secret:'MOCK_PRIVATE'});
   if(q.url==='/api/ai/full/run/'+runId&&q.method==='DELETE'){cancelled++;return json({ok:true})}
   r.statusCode=404;json({});
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>server.close());
 const file=policyFile(root,config(root,'http://127.0.0.1:'+server.address().port));
 const c=new Client({name:'full-test',version:'1'});
 await c.connect(new StdioClientTransport({command:process.execPath,args:[cli,'--project',root,'--mode','full-access','--policy',file],stderr:'pipe'}));
 async function call(name,arguments_){const r=await c.callTool({name,arguments:arguments_});assert.ok(!r.isError,JSON.stringify(r));return JSON.parse(r.content[0].text)}
 try{
  const {tools}=await c.listTools();
  assert.ok(tools.some(t=>t.name==='api_write_request'));assert.ok(tools.some(t=>t.name==='api_full_run'));
  assert.ok(!tools.some(t=>t.name==='db_full_run'||t.name==='db_write_script'));
  const collectionId=Buffer.from('automation/fixture').toString('base64url');
  await call('api_write_request',{collectionId,requestPath:'demo.bru',request:{name:'Create synthetic',method:'POST',urlPath:'/example',expectedStatus:201}});
  assert.match(fs.readFileSync(path.join(col,'demo.bru'),'utf8'),/post \{/);
  for(const field of ['provider','providerModule','responseProvider','reportAdapter','rawContext','includeHeaders','localExtension','providerFile','providerKey']){
   const denied=await c.callTool({name:'api_full_run',arguments:{collectionId,[field]:'./private.cjs'}});
   assert.equal(denied.isError,true);
  }
  assert.equal(submitted,0);
  assert.equal((await call('ai_control_status',{})).remainingRuns,1);
  assert.equal((await call('api_full_run',{collectionId})).runId,runId);assert.equal(submitted,1);
  const status=await call('api_full_status',{runId});assert.equal(status.summary.passCount,1);assert.doesNotMatch(JSON.stringify(status),/MOCK_PRIVATE/);
  const foreign=await c.callTool({name:'api_full_cancel',arguments:{runId:randomUUID()}});assert.equal(foreign.isError,true);assert.equal(cancelled,0);
  assert.equal((await call('api_full_cancel',{runId})).cancelRequested,true);assert.equal(cancelled,1);
  const mode=await call('ai_control_status',{});assert.equal(mode.mode,'full-access');assert.equal(mode.remainingRuns,0);
 }finally{await c.close()}
});

test('Full Access JSON policy cannot grant owner-local providers',t=>{
 const root=project(t),data=config(root,'http://127.0.0.1:17733'),file=policyFile(root,data);
 for(const key of ['providerModule','reportAdapter','responseProvider','rawContext','beforeFlow','localExtension','providerFile','providerKey','reviewTarget','preSteps']){
  fs.writeFileSync(file,JSON.stringify({...data,engines:{api:{...data.engines.api,[key]:'./private.cjs'}}}));
  assert.throws(()=>createFullAccess({root,policyFile:file}),/Full Access policy or request rejected/);
 }
});
