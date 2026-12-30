'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const crypto = require('node:crypto'), http = require('node:http');
const { createWebProvider, runTrustedFlow, DataLoader } = require('../src');
const marker = 'SYNTHETIC_PRIVATE_CONTEXT_452';
const hash = txt => crypto.createHash('sha256').update(txt).digest('hex');
function project(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'synora-web-trusted-')));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(path.join(root,'flows'));
  return root;
}
function review(root, body, config = {}) {
  const relative = 'flows/fixture.yml';
  const raw = 'appId: browser\nname: Synthetic fixture\n---\n' + body + '\n';
  fs.writeFileSync(path.join(root,relative),raw);
  return {path:relative,sha256:hash(raw),...config};
}
async function server(t) {
  let requests = 0, sawPrivateHeader = false;
  const s = http.createServer((req,res) => {
    requests++;
    if(req.url==='/api'){
      sawPrivateHeader = req.headers['x-fixture']===marker;
      res.setHeader('Content-Type','application/json');
      res.end(JSON.stringify({ value:marker, ignored:'UNAPPROVED_FIXTURE_VALUE' }));
    } else {
      res.setHeader('Content-Type','text/html');
      res.end('<!doctype html><title>Synthetic fixture</title><div id="product">Fixture item</div>');
    }
  });
  await new Promise(r=>s.listen(0,'127.0.0.1',r));
  t.after(async()=>{s.closeAllConnections();await new Promise(r=>s.close(r))});
  return {url:'http://127.0.0.1:'+s.address().port, requests:()=>requests, sawPrivateHeader:()=>sawPrivateHeader};
}
test('reviewed local Web provider exports exact captured values only to trusted callback, no logs/metadata', {timeout:60000},async t=>{
  const root=project(t),fixture=await server(t);
  const scope=review(root,[
    '- openLink: "${baseUrl}/page"',
    '- capture:',
    '    selected.name:',
    '      css: "#product"',
    '- api:',
    '    method: GET',
    '    url: "${baseUrl}/api"',
    '    headers:',
    '      X-Fixture: "${testToken}"',
    '    assert:',
    '      status: 200',
    '    capture:',
    '      selected.value: body.value',
    '      selected.ignored: body.ignored',
    '- assertVisible: Fixture item',
  ].join('\n'),{inputPaths:['baseUrl','testToken'],capturePaths:['selected.name','selected.value']});
  let calls=0, captured, initialized=false;
  const provider=createWebProvider({projectDir:root,flows:[scope],
    beforeFlow:async({page,context,signal})=>{assert.ok(page&&context&&!signal.aborted);initialized=true},
    onCapture:({flowPath,values})=>{assert.equal(flowPath,scope.path);calls++;captured=values;}});
  const logs=[],original=console.log,originalWrite=process.stdout.write;
  let result;
  try {
    console.log=(...args)=>logs.push(args.join(' '));
    process.stdout.write=(chunk)=>{logs.push(String(chunk));return true;};
    result=await runTrustedFlow(root,scope.path,{provider,initialVars:{baseUrl:fixture.url,testToken:marker}});
  }finally{console.log=original;process.stdout.write=originalWrite;}
  assert.equal(result.status,'passed',JSON.stringify(result));assert.equal(calls,1);assert.equal(initialized,true);
  assert.equal(fixture.sawPrivateHeader(),true);
  assert.deepEqual({...captured},{'selected.name':'Fixture item','selected.value':marker});
  assert.equal(Object.keys(result.steps).length,4);
  for(const step of result.steps)assert.deepEqual(Object.keys(step).sort(),['cmd','durationMs','index','status'].sort());
  assert.ok(!JSON.stringify(result).includes(marker));assert.ok(!JSON.stringify(result).includes(fixture.url));
  assert.ok(!logs.join('\n').includes(marker));assert.ok(!logs.join('\n').includes('UNAPPROVED_FIXTURE_VALUE'));
  assert.ok(!fs.existsSync(path.join(root,'test-results')));
});
test('JSON, changed bytes, path alias and unapproved inputs cannot activate a trusted Web provider',async t=>{
  const root=project(t),other=project(t);
  const scope=review(root,'- openLink: about:blank',{inputPaths:['one']});
  const provider=createWebProvider({projectDir:root,flows:[scope]});
  await assert.rejects(runTrustedFlow(root,scope.path,{provider:JSON.parse(JSON.stringify(provider))}),/not approved/);
  await assert.rejects(runTrustedFlow(other,scope.path,{provider}),/not approved/);
  await assert.rejects(runTrustedFlow(root,scope.path,{provider,initialVars:{notApproved:marker}}),/not approved/);
  await assert.rejects(runTrustedFlow(root,'../fixture.yml',{provider}),/not approved/);
  const oldDebug=process.env.DEBUG;try{process.env.DEBUG='pw:api';await assert.rejects(runTrustedFlow(root,scope.path,{provider}),/not approved/);}finally{if(oldDebug===undefined)delete process.env.DEBUG;else process.env.DEBUG=oldDebug;}
  fs.appendFileSync(path.join(root,scope.path),'# modified');
  await assert.rejects(runTrustedFlow(root,scope.path,{provider}),/not approved/);
  assert.throws(()=>createWebProvider({projectDir:root,flows:[{...scope,capturePaths:['result']}]}),/not approved/);
});
test('trusted flow preflight rejects arbitrary code, files and evidence even if digest matches', async t=>{
  const root=project(t);
  const bodies=['- call: ./helper.js#run','- runIf:\n    condition: "true"\n    then:\n      - openLink: about:blank',
    '- setInputFiles:\n    css: "#input"\n    paths: file.txt','- assertScreenshot: hidden'];
  for(const body of bodies){
    const scope=review(root,body);
    let called=false;const provider=createWebProvider({projectDir:root,flows:[scope],beforeFlow:()=>{called=true}});
    await assert.rejects(runTrustedFlow(root,scope.path,{provider}),/not approved/);assert.equal(called,false);
  }
});
test('failure after capture never calls the export callback or exposes private Playwright errors',{timeout:30000},async t=>{
  const root=project(t);
  const scope=review(root,['- openLink: about:blank','- capture:','    approved:', '      js: '+JSON.stringify(JSON.stringify(marker)),
    '- assertTitle: "${approved}"'].join('\n'),{capturePaths:['approved']});
  let calls=0;
  const provider=createWebProvider({projectDir:root,flows:[scope],onCapture:()=>calls++});
  const result=await runTrustedFlow(root,scope.path,{provider,timeout:1000});
  assert.equal(result.status,'failed');assert.equal(calls,0);
  assert.ok(!JSON.stringify(result).includes(marker));assert.equal(result.steps.at(-1).status,'fail');
});
test('missing capture and throwing trusted callback fail closed; cancellation never calls capture',{timeout:45000},async t=>{
  const root=project(t);
  let scope=review(root,'- openLink: about:blank',{capturePaths:['missing']});
  let hits=0;
  let provider=createWebProvider({projectDir:root,flows:[scope],onCapture:()=>hits++});
  let outcome=await runTrustedFlow(root,scope.path,{provider});assert.equal(outcome.status,'failed');assert.equal(hits,0);
  scope=review(root,['- openLink: about:blank','- capture:', '    result:', '      js: "1"'].join('\n'),{capturePaths:['result']});
  provider=createWebProvider({projectDir:root,flows:[scope],onCapture:()=>{throw new Error(marker)}});
  outcome=await runTrustedFlow(root,scope.path,{provider});assert.equal(outcome.status,'failed');assert.equal(outcome.failureCategory,'provider');assert.ok(!JSON.stringify(outcome).includes(marker));
  const c=new AbortController();c.abort();provider=createWebProvider({projectDir:root,flows:[scope],onCapture:()=>hits++});
  outcome=await runTrustedFlow(root,scope.path,{provider,signal:c.signal});assert.equal(outcome.status,'aborted');assert.equal(hits,0);
});
test('trusted DataLoader never reads environment implicitly or traverses/mutates prototypes',()=>{
  const loader=new DataLoader('.', {allowEnv:false});
  const name='SYNORA_TEST_ENV_FIXTURE';process.env[name]=marker;
  try{
    assert.equal(loader.resolve('${'+name+':-fallback}'),'fallback');
    assert.throws(()=>loader.set('__proto__.polluted',true),/Unsafe variable path/);
    assert.throws(()=>loader.get('constructor.prototype'),/Unsafe variable path/);
    assert.equal({}.polluted,undefined);
    loader.setCaptured('foo.bar',1);assert.equal(loader.wasCaptured('foo.bar'),true);
    loader.set('foo',{bar:2});assert.equal(loader.wasCaptured('foo.bar'),false);
  }finally{delete process.env[name]}
});
