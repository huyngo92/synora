'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http'),{spawnSync}=require('node:child_process');
const {makeServer,runCollection,discoverCollections}=require('..');
const M=require('../src/model');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const SECRET='PRIVATE_SYNTHETIC_CAPTURE_MARKER';
function fixture(t){
  const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'synora-api-provider-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const dir=path.join(root,'automation','fixture');fs.mkdirSync(path.join(dir,'requests'),{recursive:true});
  fs.writeFileSync(path.join(dir,'bruno.json'),JSON.stringify({name:'Local fixture',version:'1',type:'collection',ignore:['node_modules','.git']}));
  for(const name of ['item','other'])fs.writeFileSync(path.join(dir,'requests',name+'.bru'),'meta {}');
  const input={project:root,collectionId:M.listCollections(root)[0].id,environment:''};
  return {root,dir,input};
}
function record(name='item',status='pass',opts={}){
  return {path:'requests/'+name,test:{filename:'requests/'+name+'.bru'},iterationIndex:0,status,
    request:{method:'GET',url:'https://example.invalid/?secret='+SECRET,headers:{Authorization:SECRET}},
    response:{status:200,data:{id:17,marker:SECRET},headers:{'set-cookie':SECRET},url:'https://example.invalid/'+SECRET},
    error:SECRET,assertionResults:[{status:status==='pass'?'pass':'fail',description:SECRET}],...opts};
}
function fake(root,raw,{code=0,delay=0}={}){
  const marker=path.join(root,'bruno-spawned'),script=path.join(root,'fake-bruno.cjs');
  fs.writeFileSync(script,'#!/usr/bin/env node\nconst fs=require("node:fs");const a=process.argv.slice(2);fs.writeFileSync('+JSON.stringify(marker)+',a[a.indexOf("--reporter-json")+1]);console.log('+JSON.stringify(SECRET)+');console.error('+JSON.stringify(SECRET)+');setTimeout(()=>{fs.writeFileSync(a[a.indexOf("--reporter-json")+1],'+JSON.stringify(JSON.stringify(raw))+');process.exit('+code+')},'+delay+');\n',{mode:0o700});
  fs.chmodSync(script,0o700);
  return {script,marker};
}
const captureProvider=(capture,opts={})=>({version:1,requestPaths:['requests/item.bru'],capture,...opts});
const normalizedSafe=x=>assert.ok(!JSON.stringify(x).includes(SECRET));
function removed(marker){const temp=fs.readFileSync(marker,'utf8');assert.equal(fs.existsSync(temp),false);assert.equal(fs.existsSync(path.dirname(temp)),false)}

test('owner-local discovery provides canonical IDs and legacy aliases without raw collection contents',t=>{
  const {root,dir,input}=fixture(t);
  fs.writeFileSync(path.join(dir,'requests','item.bru'),SECRET);
  const list=discoverCollections(root);assert.equal(list.length,1);assert.equal(list[0].id,input.collectionId);
  assert.equal(list[0].legacyId,'fixture');assert.equal(list[0].relativePath,'automation/fixture');
  assert.equal(list[0].dir,undefined);normalizedSafe(list);
  assert.throws(()=>discoverCollections(path.join(root,'missing')),/Invalid local API project/);
});

test('owner-local API runner captures only an explicit successful request and normalized report stays redacted',{timeout:15000},async t=>{
  const {root,input}=fixture(t),{script,marker}=fake(root,[{iterationIndex:0,results:[record(),record('other')]}]);
  const captures=[],reports=[];
  const out=await runCollection(input,{
    brunoExecutable:script,
    responseProvider:captureProvider(function(event){assert.equal(this,undefined);removed(marker);captures.push(event);return {untrustedReturn:SECRET}}),
    reportAdapter:{version:1,report:function(report){assert.equal(this,undefined);removed(marker);reports.push(structuredClone(report));report.data.groups[0].name=SECRET}},
  });
  assert.equal(out.status,'done');assert.equal(out.pass,true);assert.equal(out.exitCode,0);assert.equal(out.data.passCount,2);
  assert.deepEqual(captures,[{requestPath:'requests/item.bru',index:0,iteration:0,name:'item',method:'GET',httpStatus:200,status:'pass',body:{id:17,marker:SECRET}}]);
  assert.equal(reports.length,1);normalizedSafe(reports);normalizedSafe(out);
  assert.equal(fs.existsSync(path.join(root,'test-results')),false);removed(marker);
});

test('local response headers require explicit opt-in; report adapter never receives them', {timeout:15000},async t=>{
  const {root,input}=fixture(t),{script,marker}=fake(root,[{iterationIndex:0,results:[record()]}]);let captured,report;
  const out=await runCollection(input,{brunoExecutable:script,responseProvider:captureProvider(x=>{captured=x},{includeHeaders:true}),reportAdapter:{version:1,report:x=>{report=x}}});
  assert.equal(out.pass,true);
  assert.deepEqual(captured.headers,{'set-cookie':SECRET});assert.equal(captured.body.marker,SECRET);
  assert.equal(captured.request,undefined);assert.equal(captured.url,undefined);normalizedSafe(report);normalizedSafe(out);
  removed(marker);
});

test('provider scope and version validated before invocation; config objects cannot request raw capture',async t=>{
  const {root,input}=fixture(t),{script,marker}=fake(root,[record()]);let invoked=0;const cb=()=>{invoked++};
  const bad=[
    [input,{responseProvider:captureProvider(cb,{requestPaths:[]})}],
    [input,{responseProvider:captureProvider(cb,{requestPaths:['requests/item.bru','requests/item.bru']})}],
    [input,{responseProvider:captureProvider(cb,{requestPaths:['../item.bru']})}],
    [input,{responseProvider:captureProvider(cb,{requestPaths:['requests/*.bru']})}],
    [{...input,taskFilter:'requests/other.bru'},{responseProvider:captureProvider(cb)}],
    [input,{responseProvider:captureProvider(cb,{version:2})}],
    [input,{responseProvider:captureProvider('some-module.js')}],
    [{...input,responseProvider:captureProvider(cb)},{}],
    [{...input,insecure:true},{}],
  ];
  for(const [cfg,opts] of bad)await assert.rejects(runCollection(cfg,{brunoExecutable:script,...opts}),/Invalid local API run configuration/);
  assert.equal(invoked,0);assert.equal(fs.existsSync(marker),false);
});

test('all captures are validated before delivery; missing, duplicate or ambiguous request identities fail closed', {timeout:30000},async t=>{
  const {root,input}=fixture(t);
  const scenarios=[
    [record('other')],
    [record(),record()],
    [record(),record('other','pass',{test:{filename:'requests/item.bru'}})],
    [record('item','pass',{response:{status:200,headers:{}}})],
    [record('item','pass',{path:'../item',test:{filename:'../item.bru'}})],
  ];
  for(const records of scenarios){
    const {script,marker}=fake(root,[{iterationIndex:0,results:records}]);let invoked=0;
    const out=await runCollection(input,{brunoExecutable:script,responseProvider:captureProvider(()=>{invoked++})});
    assert.equal(out.status,'error');assert.equal(out.pass,false);assert.equal(out.error,'Approved API response capture failed');assert.equal(invoked,0);
    normalizedSafe(out);removed(marker);
  }
});

test('capture scope is complete for every dataset iteration and explicit iteration count', {timeout:15000},async t=>{
  const {root,dir,input}=fixture(t);fs.writeFileSync(path.join(dir,'rows.json'),'[{"id":1},{"id":2}]');
  const rows={...input,dataFilePath:'rows.json',iterationCount:2};
  let calls=[];
  for(const complete of [false,true]){
    const {script,marker}=fake(root,[{iterationIndex:0,results:[record()]},{iterationIndex:1,results:[record(complete?'item':'other','pass',{iterationIndex:1})]}]);
    calls=[];
    const out=await runCollection(rows,{brunoExecutable:script,responseProvider:captureProvider(x=>calls.push(x.iteration))});
    assert.equal(out.pass,complete);assert.deepEqual(calls,complete?[0,1]:[]);normalizedSafe(out);removed(marker);
  }
});

test('failed assertions and nonzero execution never publish partial raw context', {timeout:15000},async t=>{
  const {root,input}=fixture(t);
  const {script,marker}=fake(root,[{iterationIndex:0,results:[record(),record('other','fail')]}],{code:1});
  let calls=0,report;
  const out=await runCollection(input,{brunoExecutable:script,responseProvider:captureProvider(()=>{calls++}),reportAdapter:{version:1,report:x=>{report=x}}});
  assert.equal(out.status,'done');assert.equal(out.pass,false);assert.equal(out.exitCode,1);assert.equal(out.data.failCount,1);
  assert.equal(calls,0);normalizedSafe(report);normalizedSafe(out);removed(marker);
});

test('provider or custom report failure is fail-closed and never echoes provider exception, return value or raw payload', {timeout:15000},async t=>{
  const {root,input}=fixture(t),{script,marker}=fake(root,[{iterationIndex:0,results:[record()]}]);
  for(const [opts,reason] of [
    [{responseProvider:captureProvider(()=>{throw Error(SECRET)})},'Approved API response capture failed'],
    [{reportAdapter:{version:1,report:async()=>{throw Error(SECRET)}}},'Local API report adapter failed'],
  ]){
    const out=await runCollection(input,{brunoExecutable:script,...opts});
    assert.equal(out.status,'error');assert.equal(out.pass,false);assert.equal(out.error,reason);
    assert.equal(out.data.passCount,1);normalizedSafe(out);removed(marker);
  }
});

test('abort before or during execution, and deadlines never deliver raw responses', {timeout:15000},async t=>{
  const {root,input}=fixture(t),{script,marker}=fake(root,[record()],{delay:10000});
  let calls=0;const responseProvider=captureProvider(()=>{calls++}),controller=new AbortController();
  controller.abort();
  const pre=await runCollection(input,{brunoExecutable:script,responseProvider,signal:controller.signal});
  assert.equal(pre.cancelled,true);assert.equal(fs.existsSync(marker),false);
  const running=new AbortController(),promise=runCollection(input,{brunoExecutable:script,responseProvider,signal:running.signal});
  for(let i=0;i<100&&!fs.existsSync(marker);i++)await sleep(20);
  assert.equal(fs.existsSync(marker),true);running.abort();
  const result=await promise;assert.equal(result.cancelled,true);assert.equal(result.pass,false);normalizedSafe(result);removed(marker);
  const deadline=await runCollection(input,{brunoExecutable:script,responseProvider,timeoutMs:1000});
  assert.equal(deadline.error,'Bruno run deadline exceeded');assert.equal(deadline.pass,false);removed(marker);
  assert.equal(calls,0);
});

test('Studio rejects provider configuration or HTTP capture requests; default API responses remain redacted',{timeout:15000},async t=>{
  const {root,input}=fixture(t),{script,marker}=fake(root,[record()]);
  assert.throws(()=>makeServer({project:root,responseProvider:captureProvider(()=>{})}),/owner-local runCollection/);
  const {app}=makeServer({project:root,brunoExecutable:script});
  const srv=await new Promise(r=>{const s=app.listen(0,'127.0.0.1',()=>r(s))});t.after(()=>srv.close());
  const base='http://127.0.0.1:'+srv.address().port;
  const post=body=>fetch(base+'/api/run',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  const config={collectionId:input.collectionId,environment:''};
  for(const extra of [{responseProvider:{version:1}},{reportAdapter:{}},{rawResponse:true}]){
    assert.equal((await post({...config,...extra})).status,400);
  }
  assert.equal(fs.existsSync(marker),false);
  let r=await (await post(config)).json();assert.ok(r.id);
  for(let i=0;i<100;i++){r=await (await fetch(base+'/api/run/'+r.id+'/status')).json();if(!['queued','running'].includes(r.status))break;await sleep(50)}
  assert.equal(r.status,'done');
  for(const endpoint of ['/api/run/'+r.id+'/results','/api/run/'+r.id+'/status','/api/run/'+r.id+'/log','/api/history','/api/runs']){
    normalizedSafe(await (await fetch(base+endpoint)).json());
  }
  assert.ok(!(await (await fetch(base+r.reportHtmlPath)).text()).includes(SECRET));removed(marker);
});

test('real Bruno 3.x loopback JSON reaches approved in-process capture through package export',{timeout:120000},async t=>{
  if(spawnSync('bru',['--version'],{timeout:15000}).status!==0){t.skip('Bruno CLI unavailable');return}
  const {root,dir,input}=fixture(t);let count=0;
  const server=http.createServer((_q,r)=>{count++;r.setHeader('Content-Type','application/json');r.setHeader('X-Synthetic',SECRET);r.end(JSON.stringify({id:17,marker:SECRET}))});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>server.close());
  for(const [i,name] of ['item','other'].entries()){
    fs.writeFileSync(path.join(dir,'requests',name+'.bru'),`meta {\n  name: Synthetic ${name}\n  type: http\n  seq: ${i+1}\n}\nget {\n  url: http://127.0.0.1:${server.address().port}/${name}\n  body: none\n  auth: none\n}\nassert {\n  res.status: eq 200\n}\n`);
  }
  const events=[];
  const out=await runCollection(input,{responseProvider:captureProvider(x=>{events.push(x)})});
  assert.equal(out.status,'done',JSON.stringify({error:out.error,exitCode:out.exitCode}));assert.equal(out.pass,true);
  assert.equal(count,2);assert.equal(out.data.passCount,2);assert.equal(events.length,1);
  assert.equal(events[0].requestPath,'requests/item.bru');assert.deepEqual(events[0].body,{id:17,marker:SECRET});assert.equal(events[0].headers,undefined);
  normalizedSafe(out);assert.equal(fs.existsSync(path.join(root,'test-results')),false);
});
