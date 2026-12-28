const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http'),{spawn,spawnSync}=require('node:child_process');
const cli=path.resolve(__dirname,'../bin/synora-master.js');
function workspace(){const p=fs.mkdtempSync(path.join(os.tmpdir(),'synora-master-'));fs.mkdirSync(path.join(p,'scenarios'));fs.copyFileSync(path.resolve(__dirname,'../examples/smoke.yml'),path.join(p,'scenarios/smoke.yml'));return p;}
function sync(p,...args){return spawnSync(process.execPath,[cli,...args,'--project',p],{encoding:'utf8'});}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
test('real CLI plans and runs synthetic scenario; writes report',()=>{const p=workspace();try{assert.equal(sync(p,'plan','smoke.yml').status,0);const r=sync(p,'run','smoke.yml');assert.equal(r.status,0,r.stderr);const files=fs.readdirSync(path.join(p,'runs'));assert.ok(files.some(f=>f.endsWith('.html')));const run=JSON.parse(fs.readFileSync(path.join(p,'runs',files.find(f=>f.endsWith('.json')))));assert.equal(run.state,'pass');assert.equal(run.context.vars.result,'hello');}finally{fs.rmSync(p,{recursive:true,force:true});}});
test('shell execution rejected, traversal and symlink rejected',()=>{const p=workspace();try{fs.writeFileSync(path.join(p,'scenarios/shell.yml'),'name: Unsafe\nsteps:\n - id: nope\n   tool: shell\n   with:\n     run: echo forbidden\n');assert.equal(sync(p,'plan','shell.yml').status,2);assert.notEqual(sync(p,'plan','../smoke.yml').status,0);fs.symlinkSync(path.join(p,'scenarios/smoke.yml'),path.join(p,'scenarios/link.yml'));assert.notEqual(sync(p,'plan','link.yml').status,0);}finally{fs.rmSync(p,{recursive:true,force:true});}});
test('studio with explicit fake endpoint, HTTP execution and reports',async()=>{const p=workspace();const fake=http.createServer((q,r)=>{r.setHeader('Content-Type','application/json');r.end(JSON.stringify({ok:true}));});await new Promise(r=>fake.listen(0,'127.0.0.1',r));const fakeUrl='http://127.0.0.1:'+fake.address().port;fs.writeFileSync(path.join(p,'synora.master.json'),JSON.stringify({tools:{api:{endpoint:fakeUrl}},httpOrigins:[fakeUrl]}));const probe=http.createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));const port=probe.address().port;await new Promise(r=>probe.close(r));const base='http://127.0.0.1:'+port;const child=spawn(process.execPath,[cli,'studio','--project',p,'--port',String(port)],{stdio:'ignore'});try{let ready=false;for(let i=0;i<50;i++){try{ready=(await fetch(base+'/health')).ok;if(ready)break;}catch{}await sleep(100);}assert.ok(ready);assert.match(await (await fetch(base)).text(),/Synora/);assert.equal((await fetch(base+'/assets/master-workbench.css')).status,200);assert.equal((await fetch(base+'/assets/branding.js')).status,200);const tools=await(await fetch(base+'/api/tools')).json();assert.ok(tools.find(t=>t.id==='api').alive);assert.equal((await fetch(base+'/api/tools',{headers:{Origin:'http://untrusted.invalid'}})).status,403);const post=await fetch(base+'/api/runs',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({text:'name: Fake HTTP\nsteps:\n - id: check\n   tool: http\n   with:\n     url: '+fakeUrl+'/health\n'})});assert.ok(post.ok,await post.clone().text());const {id}=await post.json();let run;for(let i=0;i<50;i++){run=await(await fetch(base+'/api/runs/'+id)).json();if(run.state==='pass'||run.state==='fail')break;await sleep(100);}assert.equal(run.state,'pass');assert.equal((await fetch(base+'/api/runs/'+id+'/report')).status,200);const history=await(await fetch(base+'/api/runs')).json();assert.ok(history.find(r=>r.id===id));}finally{child.kill();await new Promise(r=>child.once('exit',r));await new Promise(r=>fake.close(r));fs.rmSync(p,{recursive:true,force:true});}});

test('Master rejects unavailable raw child outputs and runtime DB variables during plan',()=>{
  const p=workspace();
  try{
    const invalid=[
      'name: Raw DB\nsteps:\n - id: seed\n   tool: set\n   with: {flag: synthetic}\n - id: query\n   tool: database\n   with: {suite: sample}\n   outputs:\n     raw: {from: rows, column: VALUE}\n',
      'name: Raw API\nsteps:\n - id: request\n   tool: api\n   with: {collection: sample}\n   outputs:\n     raw: {from: response, path: body.value}\n',
      'name: Implicit DB\nsteps:\n - id: query\n   tool: database\n   with: {suite: sample, vars: {test: value}}\n'
    ];
    for(const [i,text] of invalid.entries()){
      const file='blocked'+i+'.yml';fs.writeFileSync(path.join(p,'scenarios',file),text);
      assert.equal(sync(p,'plan',file).status,2);
    }
    fs.writeFileSync(path.join(p,'scenarios','status.yml'),'name: Normalized\nsteps:\n - id: sample\n   tool: api\n   with: {collection: sample}\n   outputs:\n     result: {from: response, path: status}\n');
    assert.equal(sync(p,'plan','status.yml').status,0);
    assert.equal(fs.readdirSync(path.join(p,'runs')).length,0);
  }finally{fs.rmSync(p,{recursive:true,force:true});}
});
test('API discovery aliases resolve exactly to canonical ID and reject ambiguity before dispatch',async()=>{
  const p=workspace();let collision=false;const seen=[];
  const canonical={id:'c2FtcGxl',name:'Synthetic',relativePath:'collections/sample',legacyId:'legacy_sample',legacyRelativePath:'sample',environments:['test']};
  const fake=http.createServer((q,r)=>{
    r.setHeader('Content-Type','application/json');
    if(q.url==='/api/collections'){r.end(JSON.stringify(collision?[canonical,{...canonical,id:'YW5vdGhlcg',relativePath:'collections/other'}]:[canonical]));return;}
    if(q.url==='/api/run'&&q.method==='POST'){let raw='';q.on('data',d=>raw+=d);q.on('end',()=>{seen.push(JSON.parse(raw));r.end(JSON.stringify({runId:'fixture_run'}));});return;}
    if(q.url==='/api/run/fixture_run/stream'){r.setHeader('Content-Type','text/event-stream');r.end('event: done\ndata: {}\n\n');return;}
    if(q.url==='/api/run/fixture_run/status'){r.end(JSON.stringify({status:'done',exitCode:0}));return;}
    if(q.url==='/api/run/fixture_run/results'){r.end(JSON.stringify({groups:[{name:'Synthetic',requests:[{name:'Read fixture',status:'PASS',method:'GET',httpStatus:200}]}]}));return;}
    r.statusCode=404;r.end('{}');
  });
  await new Promise(r=>fake.listen(0,'127.0.0.1',r));
  const origin='http://127.0.0.1:'+fake.address().port;
  fs.writeFileSync(path.join(p,'synora.master.json'),JSON.stringify({tools:{api:{endpoint:origin}},allowSchedules:false,httpOrigins:[]}));
  const file='alias.yml';
  fs.writeFileSync(path.join(p,'scenarios',file),'name: Alias check\nsteps:\n - id: sample\n   tool: api\n   with: {collection: legacy_sample, env: test}\n   outputs:\n     result: {from: response, path: status}\n');
  async function run(){return new Promise((resolve,reject)=>{const c=spawn(process.execPath,[cli,'run',file,'--project',p],{stdio:'ignore'});c.once('error',reject);c.once('exit',resolve);});}
  try{
    assert.equal(await run(),0);
    assert.equal(seen.length,1);assert.equal(seen[0].collectionId,canonical.id);
    collision=true;
    assert.equal(await run(),1);
    assert.equal(seen.length,1);
  }finally{await new Promise(r=>fake.close(r));fs.rmSync(p,{recursive:true,force:true});}
});
