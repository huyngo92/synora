'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http'),{spawnSync}=require('node:child_process');
const M=require('../src/model'),{makeServer}=require('../src/server');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function project(t){
 const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'synora-api-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const dir=path.join(root,'automation','fixture');fs.mkdirSync(dir,{recursive:true});
 fs.writeFileSync(path.join(dir,'bruno.json'),JSON.stringify({version:'1',name:'Local fixture',type:'collection',ignore:['node_modules','.git']}));
 return {root,dir};
}
test('secure collection discovery and command flags',t=>{
 const {root,dir}=project(t);fs.writeFileSync(path.join(dir,'health.bru'),'meta {}');fs.writeFileSync(path.join(dir,'iterations.csv'),'a\n1');
 const col=M.listCollections(root)[0];assert.equal(col.name,'Local fixture');assert.equal(M.info(root,col).taskCount,1);
 const args=M.argsFor(root,col,{environment:'',dataFilePath:'iterations.csv',iterationCount:1},'out.json');assert.ok(args.includes('--csv-file-path'));assert.ok(!args.includes('--insecure'));assert.throws(()=>M.argsFor(root,col,{insecure:true},'out.json'),/TLS/);assert.throws(()=>M.argsFor(root,col,{ignoreHTTPSErrors:true},'out.json'),/TLS/);assert.throws(()=>M.argsFor(root,col,{taskFilter:'../outside'},'out.json'));
 fs.symlinkSync('/etc/passwd',path.join(dir,'bad.bru'));assert.throws(()=>M.argsFor(root,col,{},'out.json'));
});
test('legacy environment formats and collection alias retain deterministic selection',t=>{
 const {root,dir}=project(t);const en=path.join(dir,'environments');fs.mkdirSync(en);
 for(const f of ['qa.bru','qa.json','staging.yaml','dev.yml','local.bru'])fs.writeFileSync(path.join(en,f),'fixture');
 const c=M.listCollections(root)[0];assert.equal(c.legacyId,'fixture');assert.equal(c.legacyRelativePath,'fixture');
 assert.equal(c.relativePath,'automation/fixture');assert.equal(c.id,Buffer.from('automation/fixture').toString('base64url'));
 assert.deepEqual(c.environments,['dev','local','qa','staging']);
 for(const [environment,expected] of [['qa','qa.json'],['dev','dev.yml'],['staging','staging.yaml'],['local','local.bru']]){
  const args=M.argsFor(root,c,{environment},'out.json');assert.equal(args[args.indexOf('--env-file')+1],path.join(en,expected));
 }
 assert.throws(()=>M.argsFor(root,c,{environment:'../unsafe'},'out.json'));
 fs.unlinkSync(path.join(en,'qa.json'));fs.symlinkSync(path.join(en,'qa.bru'),path.join(en,'qa.json'));
 assert.throws(()=>M.argsFor(root,c,{environment:'qa'},'out.json'));
});
test('report preserves fail verdict and strips raw bodies, headers, and error details',()=>{
 const data=M.normalizeReport([{iterationIndex:0,results:[{name:'private',status:'fail',request:{method:'GET',headers:{Authorization:'TEST_SECRET'},url:'https://example.test/private?token=TEST_SECRET'},response:{status:200,data:'TEST_SECRET'},error:'TEST_SECRET'}]}],'Fixture','local');
 assert.equal(data.failCount,1);assert.equal(data.groups[0].requests[0].name,'Request 1');assert.ok(!JSON.stringify(data).includes('TEST_SECRET'));
});
test('real Bruno loopback request, report/history transport, Excel, Allure, PDF, access guards', {timeout:120000}, async t=>{
 if(spawnSync('bru',['--version'],{timeout:15000}).status!==0){t.skip('Bruno CLI unavailable');return}
 const {root,dir}=project(t);
 const target=http.createServer((_q,r)=>r.end('synthetic only'));await new Promise(r=>target.listen(0,'127.0.0.1',r));t.after(()=>target.close());
 fs.writeFileSync(path.join(dir,'health.bru'),`meta {\n  name: Health\n  type: http\n  seq: 1\n}\nget {\n  url: http://127.0.0.1:${target.address().port}/health\n  body: none\n  auth: none\n}\nassert {\n  res.status: eq 200\n}\n`);
 const {app}=makeServer({project:root}),server=await new Promise(r=>{const s=app.listen(0,'127.0.0.1',()=>r(s))});t.after(()=>server.close());
 const base='http://127.0.0.1:'+server.address().port;
 const json=async (url,opts)=>{const r=await fetch(base+url,opts);return {code:r.status,data:await r.json()}};
 assert.equal((await fetch(base+'/api/collections',{headers:{Origin:'https://external.invalid'}})).status,403);
 let c=(await json('/api/collections')).data[0];
 for(const bad of [{insecure:true},{insecure:'false'},{insecureTLS:true},{ignoreHTTPSErrors:true},{rejectUnauthorized:false}]){const rejected=await json('/api/run',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({collectionId:c.id,environment:'',...bad})});assert.equal(rejected.code,400);assert.match(rejected.data.error,/TLS/);}
 assert.equal((await json('/api/runs')).data.length,0);
 let {data:run}=await json('/api/run',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({collectionId:c.id,environment:''})});
 assert.ok(run.id);
 for(let i=0;i<120;i++){run=(await json('/api/run/'+run.id+'/status')).data;if(!['running','queued'].includes(run.status))break;await sleep(250)}
 assert.equal(run.status,'done',JSON.stringify(run));assert.equal(run.summary.totalRequests,1);assert.equal(run.summary.passCount,1);
 assert.equal((await json('/api/run/'+run.id+'/results')).data.groups[0].requests[0].httpStatus,200);
 for (const url of [run.reportHtmlPath,run.reportExcelPath,run.reportJsonPath,run.allureReportPath,run.reportPdfPath]) {assert.ok(url);let res=await fetch(base+url);assert.equal(res.status,200,url);await res.arrayBuffer()}
 const persisted=makeServer({project:root});assert.equal(persisted.runs.get(run.id).status.status,'done');
 assert.ok(!fs.readdirSync(path.join(root,'test-results')).some(x=>x.startsWith('.bruno-')));
 assert.ok((await json('/api/run/'+run.id+'/log')).data.lines.some(x=>x.includes('1 passed')));
 const page=await fetch(base+'/');assert.equal(page.status,200);assert.ok((await page.text()).includes('API Testing'));
});

test('explicit local Excel adapter receives normalized report only and fallback is safe',{timeout:120000},async t=>{
 const {root,dir}=project(t);const fake=path.join(root,'fake-bruno.cjs');
 fs.writeFileSync(fake,'#!/usr/bin/env node\nconst fs=require("node:fs");const a=process.argv.slice(2);fs.writeFileSync(a[a.indexOf("--reporter-json")+1],JSON.stringify([{results:[{status:"pass",name:"secret-name",request:{method:"GET",url:"https://example.invalid/?token=SECRET_FIXTURE",headers:{Authorization:"SECRET_FIXTURE"}},response:{status:200,data:"SECRET_FIXTURE"},testResults:[{status:"pass",description:"SECRET_FIXTURE"}]}]}]));\n',{mode:0o700});
 fs.chmodSync(fake,0o700);fs.writeFileSync(path.join(dir,'health.bru'),'meta {}');
 let callbackCount=0,seenData;const protectedFile=path.join(root,'protected.txt');fs.writeFileSync(protectedFile,'fixture sentinel');
 const {app}=makeServer({project:root,brunoExecutable:fake,reportAdapter:{async excel(stagedFile,data,meta){
  callbackCount++;seenData={data,meta};if(callbackCount===1)fs.symlinkSync(protectedFile,stagedFile);else fs.linkSync(protectedFile,stagedFile);
 }}});
 const server=await new Promise(r=>{const s=app.listen(0,'127.0.0.1',()=>r(s))});t.after(()=>server.close());
 const base='http://127.0.0.1:'+server.address().port,c=(await (await fetch(base+'/api/collections')).json())[0];
 for(let iteration=1;iteration<=2;iteration++){
  let run=await (await fetch(base+'/api/run',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({collectionId:c.id,environment:''})})).json();
  for(let i=0;i<120;i++){run=await (await fetch(base+'/api/run/'+run.id+'/status')).json();if(!['running','queued'].includes(run.status))break;await sleep(100)}
  assert.equal(callbackCount,iteration);assert.equal(seenData.data.totalRequests,1);assert.equal(seenData.data.passCount,1);assert.ok(!JSON.stringify(seenData).includes('SECRET_FIXTURE'));assert.equal(run.status,'done');assert.ok(run.reportExcelPath);
  const log=await (await fetch(base+'/api/run/'+run.id+'/log')).json();assert.ok(log.lines.includes('Custom Excel report unavailable; using standard format'));
  assert.ok(!JSON.stringify(await (await fetch(base+'/api/run/'+run.id+'/results')).json()).includes('SECRET_FIXTURE'));
  assert.equal(fs.readFileSync(protectedFile,'utf8'),'fixture sentinel');assert.equal(fs.statSync(protectedFile).nlink,1);
 }
});
