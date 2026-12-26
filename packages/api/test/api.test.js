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
 const args=M.argsFor(root,col,{environment:'',dataFilePath:'iterations.csv',iterationCount:1},'out.json');assert.ok(args.includes('--csv-file-path'));assert.ok(!args.includes('--insecure'));assert.throws(()=>M.argsFor(root,col,{taskFilter:'../outside'},'out.json'));
 fs.symlinkSync('/etc/passwd',path.join(dir,'bad.bru'));assert.throws(()=>M.argsFor(root,col,{},'out.json'));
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
