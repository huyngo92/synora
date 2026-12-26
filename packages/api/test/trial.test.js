'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http');
async function fixture(t){
  const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'api-trial-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const {createTools}=await import('../mcp/tools.js');
  const {trial}=await import('@synora-test/api/mcp/trial');
  const tools=createTools({projectRoot:root});
  const collectionId=tools.find(x=>x.name==='api_create_collection').handler({directory:'automation/demo',name:'Demo'}).id;
  const received=[];
  const server=http.createServer((req,res)=>{
    received.push({method:req.method,url:req.url,headers:req.headers});
    if(req.url==='/redirect'){res.writeHead(302,{Location:'/health','Set-Cookie':'synthetic-private=secret'});res.end();return}
    if(req.url==='/stall')return;
    if(req.url==='/health'){res.writeHead(200,{'content-type':'text/plain','Set-Cookie':'synthetic-private=secret'});res.end('SYNTHETIC_PRIVATE_SENTINEL');return}
    res.writeHead(404);res.end();
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>new Promise(r=>{server.closeAllConnections();server.close(r)}));
  const policy={enabled:true,origin:'http://127.0.0.1:'+server.address().port,paths:['/health','/redirect','/stall'],timeoutMs:1000};
  const draft={collectionId,requestPath:'requests/health.bru',request:{name:'Health',method:'GET',urlPath:'/health',expectedStatus:200}};
  const call=(d=draft,p=policy,tool='api_write_request')=>trial({projectRoot:root,writeTool:tool,draft:d,policy:p});
  return {root,collectionId,received,policy,draft,call};
}
test('API trial uses real approved fixture status, does not write or expose body/session state',async t=>{
  const {root,received,draft,call}=await fixture(t);
  const result=await call();
  assert.equal(result.status,'PASS');assert.equal(result.verification,'live-readonly');
  assert.equal(result.summary.observedStatus,200);assert.equal(result.summary.requestCount,1);
  assert.equal(received.length,1);assert.equal(received[0].method,'GET');assert.equal(received[0].url,'/health');
  assert.equal(received[0].headers.authorization,undefined);assert.equal(received[0].headers.cookie,undefined);
  assert.ok(!fs.existsSync(path.join(root,'automation/demo/requests')));
  for(const s of ['SYNTHETIC_PRIVATE_SENTINEL','synthetic-private','secret','127.0.0.1','/health',root])assert.ok(!JSON.stringify(result).includes(s));
  const head=await call({...draft,request:{...draft.request,method:'HEAD'}});
  assert.equal(head.status,'PASS');assert.equal(received[1].method,'HEAD');
});
test('API trial refuses invalid policies, mutation, variables/auth/body, unsafe paths and overwrite before network',async t=>{
  const {root,received,draft,policy,call}=await fixture(t);
  const cases=[
    [draft,{...policy,enabled:false}],
    [draft,{...policy,extra:true}],
    [draft,{...policy,origin:'http://192.0.2.1'}],
    [draft,{...policy,origin:'http://localhost:8000'}],
    [draft,{...policy,origin:policy.origin+'/'}],
    [draft,{...policy,origin:'https://user:pass@example.invalid'}],
    [draft,{...policy,paths:['/a/../health']}],
    [draft,{...policy,timeoutMs:50000}],
    [draft,{...policy,paths:['/not-approved']}],
    [{...draft,request:{...draft.request,method:'POST'}},policy],
    [{...draft,request:{...draft.request,method:'DELETE'}},policy],
    [{...draft,request:{...draft.request,method:'OPTIONS'}},policy],
    [{...draft,request:{...draft.request,bearerVariable:'accessToken'}},policy],
    [{...draft,request:{...draft.request,jsonBody:{}}},policy],
    [{...draft,request:{...draft.request,baseUrlVariable:'alternate'}},policy],
    [{...draft,request:{...draft.request,urlPath:'/health?scope={{scope}}'}},policy],
    [{...draft,request:{...draft.request,urlPath:'/health/{{id}}'}},policy],
    [{...draft,request:{...draft.request,urlPath:'//example.invalid'}},policy],
    [{...draft,request:{...draft.request,urlPath:'/not-approved'}},policy],
    [{...draft,requestPath:'../outside.bru'},policy],
    [{...draft,overwrite:true},policy],
    [{...draft,request:{...draft.request,headers:{Authorization:'secret'}}},policy],
    [draft,policy,'api_create_collection']
  ];
  for(const args of cases){const result=await call(...args);assert.equal(result.status,'BLOCKED',JSON.stringify(result));assert.equal(result.verification,'none');assert.equal(result.summary.requestCount,0)}
  const base=path.join(root,'automation/demo');fs.mkdirSync(path.join(base,'requests'));
  fs.writeFileSync(path.join(base,'requests/health.bru'),'fixture');assert.equal((await call()).status,'BLOCKED');
  fs.symlinkSync(path.join(base,'requests'),path.join(base,'linked'));assert.equal((await call({...draft,requestPath:'linked/new.bru'})).status,'BLOCKED');
  // Even a failing network trial must not have changed these paths.
  assert.equal(received.length,0);assert.equal(fs.readFileSync(path.join(base,'requests/health.bru'),'utf8'),'fixture');
});
test('API trial fails status mismatch, redirect and hard timeout; redirect never followed',async t=>{
  const {received,draft,call}=await fixture(t);
  const wrong=await call({...draft,request:{...draft.request,expectedStatus:201}});
  assert.equal(wrong.status,'FAIL');assert.equal(wrong.summary.reason,'STATUS_MISMATCH');
  const redirect=await call({...draft,request:{...draft.request,urlPath:'/redirect',expectedStatus:302}});
  assert.equal(redirect.status,'FAIL');assert.equal(redirect.summary.reason,'REDIRECT_NOT_ALLOWED');
  assert.deepEqual(received.map(r=>r.url),['/health','/redirect']);
  const stalled=await call({...draft,request:{...draft.request,urlPath:'/stall'}});
  assert.equal(stalled.status,'FAIL');assert.equal(stalled.summary.reason,'TIMEOUT');
  assert.ok(stalled.summary.durationMs<2000);
});
