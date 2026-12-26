'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http');

async function fixture(t){
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'synora-web-trial-')));
  const seen=[];
  const server=http.createServer((req,res)=>{
    seen.push({path:req.url,method:req.method,cookie:req.headers.cookie,authorization:req.headers.authorization});
    res.setHeader('content-type','text/html');
    if(req.url==='/health'){
      res.setHeader('set-cookie','secret-cookie=NEVER_RETURN');
      res.end('<!doctype html><title>Catalog fixture</title><h1>Ready</h1><script>fetch("/unsafe",{method:"POST"});location="/unsafe"</script><img src="/unsafe"><form action="/unsafe" method="post"><button>Confirm</button></form>');
    }else if(req.url==='/details'){
      res.end('<!doctype html><title>Details fixture</title><h1>Next ready</h1>');
    }else if(req.url==='/redirect'){
      res.writeHead(302,{Location:'/unsafe'});res.end();
    }else if(req.url==='/oversized'){
      res.end('x'.repeat(256*1024+1));
    }else{res.end('<title>Secret fixture content</title>');}
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>new Promise(r=>{server.closeAllConnections();server.close(r);fs.rmSync(dir,{recursive:true,force:true});}));
  const {trial}=await import('../mcp/trial.js');
  const policy={enabled:true,origin:'http://127.0.0.1:'+server.address().port,paths:['/health','/details','/redirect','/oversized'],timeoutMs:2000};
  const draft={path:'catalog/health.yml',name:'Synthetic catalog',steps:[{openLink:'/health'},{assertTitle:'Catalog fixture'},{assertVisible:'Ready'},{openLink:'/details'},{assertVisible:'Next ready'},{assertUrl:'/details'}]};
  return {dir,seen,policy,draft,call:(d=draft,p=policy,w='web_write_flow')=>trial({projectRoot:dir,writeTool:w,draft:d,policy:p})};
}

test('Web trial uses a real isolated Chromium for approved static read-only fixtures without writing scripts',{timeout:40000},async t=>{
  const {dir,seen,call}=await fixture(t);
  const verified=await call();
  assert.equal(verified.status,'PASS',JSON.stringify(verified));
  assert.equal(verified.verification,'isolated-runtime');
  assert.equal(verified.summary.completed,6);
  assert.equal(verified.summary.assertionsPassed,4);
  assert.deepEqual(seen,[{path:'/health',method:'GET',cookie:undefined,authorization:undefined},{path:'/details',method:'GET',cookie:undefined,authorization:undefined}]);
  assert.equal(fs.existsSync(path.join(dir,'flows')),false);
  assert.equal(JSON.stringify(verified).includes('Catalog fixture'),false);
  assert.equal(JSON.stringify(verified).includes('NEVER_RETURN'),false);
});

test('Web trial deny-by-default and preflight blocks entire draft before any request if unsafe',async t=>{
  const {dir,seen,policy,draft,call}=await fixture(t);
  const candidates=[
    [{...draft},{}],
    [{...draft},{...policy,origin:'https://external.example'}],
    [{...draft}, {...policy,origin:'http://localhost:1234'}],
    [{...draft,steps:[{openLink:'/health'},{tapOn:'Confirm'},{assertTitle:'Catalog'}]},policy],
    [{...draft,steps:[{openLink:'/health'},{inputText:'example'},{assertTitle:'Catalog'}]},policy],
    [{...draft,steps:[{openLink:'/health'},{openLink:'/unsafe'},{assertTitle:'Catalog'}]},policy],
    [{...draft,steps:[{openLink:'/health?x=y'},{assertTitle:'Catalog'}]},policy],
    [{...draft,steps:[{openLink:'/health'},{assertTitle:'Catalog'},{wait:10000}]},policy]
  ];
  for(const [d,p] of candidates){const out=await call(d,p);assert.equal(out.status,'BLOCKED',JSON.stringify(out));assert.equal(out.verification,'none');}
  assert.equal((await call(draft,policy,'web_write_suite')).status,'BLOCKED');
  assert.deepEqual(seen,[]);
  assert.equal(fs.existsSync(path.join(dir,'flows')),false);
});

test('Web trial fails closed on redirects, excessive fixture size and assertion mismatch, returning no page data',{timeout:40000},async t=>{
  const {seen,call,draft}=await fixture(t);
  const redirect=await call({...draft,steps:[{openLink:'/redirect'},{assertTitle:'expected'}]});
  assert.equal(redirect.status,'FAIL');assert.equal(redirect.summary.reason,'FIXTURE_RESPONSE_REJECTED');
  const oversized=await call({...draft,steps:[{openLink:'/oversized'},{assertTitle:'expected'}]});
  assert.equal(oversized.status,'FAIL');assert.equal(oversized.summary.reason,'FIXTURE_TOO_LARGE');
  const mismatch=await call({...draft,steps:[{openLink:'/health'},{assertTitle:'expected'}]});
  assert.equal(mismatch.status,'FAIL');assert.equal(mismatch.summary.reason,'STEP_FAILED');
  assert.deepEqual(seen.map(x=>x.path),['/redirect','/oversized','/health']);
  assert.doesNotMatch(JSON.stringify([redirect,oversized,mismatch]),/Catalog fixture|NEVER_RETURN|expected|Secret fixture/);
});
