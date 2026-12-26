'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http'),{spawn}=require('node:child_process');
async function project(t){
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'synora-web-mcp-')));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const {createTools}=await import('../mcp/tools.js');
  return {dir,call:(name,args)=>createTools({projectRoot:dir}).find(v=>v.name===name).handler(args)};
}
const flow={name:'Checkout fixture',steps:[{openLink:'/demo'},{tapOn:{role:'button',name:'Confirm'}},{assertVisible:'Order ready'}]};
test('Web authoring: preview, no side effects, validated write, guarded overwrite, scoped suite, metadata only',async t=>{
  const {dir,call}=await project(t);
  assert.deepEqual(call('web_list_scripts',{}).scripts,[]);
  const preview=call('web_validate_flow',flow);assert.equal(preview.stepCount,3);assert.match(preview.yaml,/\$\{config\.baseUrl\}\/demo/);
  assert.equal(fs.existsSync(path.join(dir,'flows')),false);
  const args={...flow,path:'checkout/confirm.yaml'};
  const saved=call('web_write_flow',args);
  assert.equal(saved.executed,false);assert.equal(saved.path,'flows/checkout/confirm.yaml');
  const hash=saved.sha256;
  assert.equal(fs.readFileSync(path.join(dir,saved.path),'utf8'),preview.yaml);
  assert.throws(()=>call('web_write_flow',args),/overwrite/);
  assert.throws(()=>call('web_write_flow',{...args,overwrite:true,expectedSha256:'0'.repeat(64)}),/SHA-256/);
  const changed=call('web_write_flow',{...args,name:'New fixture',overwrite:true,expectedSha256:hash});assert.notEqual(changed.sha256,hash);
  const suite={path:'suites/regression/smoke.yml',name:'Fixture suite',groups:[{name:'Checkout',flows:['checkout/confirm.yaml'],parallel:2}]};
  assert.match(call('web_validate_suite',suite).yaml,/\.\.\/\.\.\/checkout\/confirm\.yaml/);
  const written=call('web_write_suite',suite);assert.equal(written.flowCount,1);
  const listing=call('web_list_scripts',{}).scripts;
  assert.equal(listing.length,2);assert.deepEqual(Object.keys(listing[0]).sort(),['path','sha256','type']);
  assert.equal(JSON.stringify(listing).includes('Order ready'),false);
});
test('Web authoring rejects traversal, environment/URL injection, executable commands, symlinks, hardlinks and missing flow',async t=>{
  const {dir,call}=await project(t);
  const outside=path.join(dir,'outside.yaml');fs.writeFileSync(outside,'secret value');
  const bad=[{openLink:'//invalid.example'},{openLink:'file:///etc/passwd'},{openLink:'/\\evil'},{openLink:'/%2f%2fexample.com'},{inputText:'${HOME}'},{call:'helper.js'},{capture:{x:'process.env'}},{runIf:{condition:'true'}},{tapOn:{id:'x"]',force:true}},{assertScreenshot:'../../a.png'},{setInputFiles:'secret.txt'},{tapOn:'x',assertVisible:'y'}];
  for(const step of bad)assert.throws(()=>call('web_validate_flow',{name:'Invalid fixture',steps:[step,{assertVisible:'Done'}]}));
  assert.throws(()=>call('web_validate_flow',{name:'Invalid fixture',steps:[{openLink:'/demo'}]}),/assertion/);
  for(const badPath of ['../out.yaml','/tmp/escape.yaml','.private/test.yml','suites/f.yml','foo.local.yml','a/../../b.yml'])assert.throws(()=>call('web_write_flow',{...flow,path:badPath}));
  fs.mkdirSync(path.join(dir,'flows'));fs.symlinkSync(outside,path.join(dir,'flows','link.yml'));fs.linkSync(outside,path.join(dir,'flows','hard.yml'));
  fs.symlinkSync(dir,path.join(dir,'flows','escape'));
  assert.throws(()=>call('web_write_flow',{...flow,path:'link.yml',overwrite:true,expectedSha256:'0'.repeat(64)}));
  assert.throws(()=>call('web_write_flow',{...flow,path:'hard.yml',overwrite:true,expectedSha256:'0'.repeat(64)}));
  assert.throws(()=>call('web_write_flow',{...flow,path:'escape/test.yml'}));
  assert.throws(()=>call('web_write_suite',{path:'suites/invalid.yaml',name:'Demo',groups:[{name:'G',flows:['missing.yml']}]}));
  assert.deepEqual(call('web_list_scripts',{}).scripts,[]);assert.equal(fs.readFileSync(outside,'utf8'),'secret value');
});
test('Generated Web flow and suite execute through actual CLI against isolated local fixture', {timeout:120000},async t=>{
  const {dir,call}=await project(t);
  const server=http.createServer((_req,res)=>{res.setHeader('Content-Type','text/html');res.end('<!doctype html><title>Demo</title><button onclick="document.querySelector(\'h1\').textContent=\'Order ready\'">Confirm</button><h1>Waiting</h1>')});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>{server.closeAllConnections();server.close(r)}));
  const base='http://127.0.0.1:'+server.address().port;
  call('web_write_flow',{...flow,path:'demo.yaml'});
  call('web_write_suite',{name:'Synthetic test',path:'suites/smoke.yml',groups:[{name:'Demo',flows:['demo.yaml']}]});
  const run=spawn(process.execPath,[path.resolve(__dirname,'../bin/synora-web.js'),'suite','flows/suites/smoke.yml','--base-url',base,'--screenshot','off','--output-dir','results'],{cwd:dir,stdio:['ignore','pipe','pipe']});
  let logs='';run.stdout.on('data',d=>logs+=d);run.stderr.on('data',d=>logs+=d);
  const code=await new Promise((resolve,reject)=>{run.on('error',reject);run.on('close',resolve);});
  assert.equal(code,0,logs);assert.match(logs,/passed|PASS/i);
});

