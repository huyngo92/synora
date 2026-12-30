'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http'),{spawn,spawnSync}=require('node:child_process');
const {configureMedia,mediaRecords}=require('../src/runner/media');
const cli=path.resolve(__dirname,'../bin/synora-web.js');
function request(base,id,body){return fetch(base+'/api/run',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({suiteId:id,...body})});}
test('media modes require explicit owner-local authorization and reject forged paths',()=>{
 assert.equal(configureMedia({screenshot:'on',trace:'on',video:'on',live:true},false).screenshot,'off');
 assert.equal(configureMedia({trace:'on'},true,true).trace,'off');
 assert.equal(configureMedia({},true).screenshot,'on');
 assert.equal(mediaRecords([{kind:'screenshot',path:'../private.png'},{kind:'video',path:'case-'+'a'.repeat(32)+'.zip'},{kind:'trace',path:'case-'+'a'.repeat(32)+'.zip'}]).length,1);
});
test('CLI PASS/FAIL real Chromium screenshots, trace and video, default no media', {timeout:120000},()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'web-media-cli-'));
 try{
   fs.mkdirSync(path.join(dir,'flows'));
   fs.writeFileSync(path.join(dir,'flows','pass.yml'),'name: Synthetic pass\n---\n- openLink: about:blank\n- assertTitle: ""\n');
   fs.writeFileSync(path.join(dir,'flows','fail.yml'),'name: Synthetic fail\n---\n- openLink: about:blank\n- assertVisible: Missing synthetic fixture\n');
   for(const [name,opts] of [['off',['--screenshot','on','--trace','on','--video','on']],['on',['--allow-media-evidence','--screenshot','on','--trace','on','--video','on']]]){
     const out=path.join(dir,name);
     const r=spawnSync(process.execPath,[cli,'run','flows','--no-report','--custom-report','--timeout','800','--output-dir',out,...opts],{cwd:dir,encoding:'utf8',timeout:45000});
     assert.equal(r.status,1,r.stderr);
     const j=JSON.parse(fs.readFileSync(path.join(out,'report.json'),'utf8'));
     assert.equal(j.summary.passed,1);assert.equal(j.summary.failed,1);
     if(name==='off'){assert.equal(fs.existsSync(path.join(out,'evidence')),false);assert.ok(j.results.every(x=>!x.media));continue;}
     for(const result of j.results){
       assert.deepEqual(result.media.map(x=>x.kind),['screenshot','trace','video']);
       for(const item of result.media){const file=path.join(out,'evidence',item.path);assert.ok(fs.statSync(file).size>0,item.kind);}
       assert.equal(fs.readFileSync(path.join(out,result.screenshot)).subarray(0,8).toString('hex'),'89504e470d0a1a0a');
     }
     assert.equal(fs.readdirSync(path.join(out,'evidence')).length,6);
   }
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('Studio owner opt-in media and Core Allure attach PASS/FAIL, ordinary run disabled', {timeout:120000},async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'web-media-studio-'));const project=fs.realpathSync(dir);let server,proc;
 const sleep=ms=>new Promise(r=>setTimeout(r,ms));
 try{
   const flows=path.join(project,'flows');fs.mkdirSync(path.join(flows,'suites'),{recursive:true});
   server=http.createServer((_q,r)=>{r.setHeader('Content-Type','text/html');r.end('<!doctype html><title>Fixture</title><h1>Fixture ready</h1>')});
   await new Promise(r=>server.listen(0,'127.0.0.1',r));const url='http://127.0.0.1:'+server.address().port;
   for(const [id,expected] of [['pass','Fixture ready'],['fail','Missing fixture']])fs.writeFileSync(path.join(flows,id+'.yml'),`name: Synthetic ${id}\n---\n- openLink: ${url}\n- assertVisible: ${expected}\n`);
   fs.writeFileSync(path.join(flows,'suites','fixture.yml'),'name: Evidence fixture\nconfig:\n  timeout: 800\n  screenshot: on\n  trace: on\n  video: on\ngroups:\n  - name: Separate\n    parallel: 2\n    flows:\n      - ../pass.yml\n      - ../fail.yml\n');
   const probe=http.createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));const port=probe.address().port;await new Promise(r=>probe.close(r));
   const base='http://127.0.0.1:'+port;let suite;
   async function startStudio(allowed){
     proc=spawn(process.execPath,[cli,'studio','--project',project,'--port',String(port)],{env:{...process.env,SYNORA_WEB_MEDIA_EVIDENCE:allowed?'1':'0'},stdio:'ignore'});
     for(let i=0;i<100;i++){try{const response=await fetch(base+'/api/suites');const item=(await response.json())[0];if(item)return item}catch{}await sleep(100)}
     throw Error('Studio failed to start');
   }
   async function stopStudio(){if(proc&&proc.exitCode===null)await new Promise(r=>{proc.once('exit',r);proc.kill()});}
   suite=await startStudio(true);
   assert.ok(suite);
   async function run(config){const res=await request(base,suite.id,{browser:'chromium',timeout:800,...config});assert.equal(res.status,200,await res.clone().text());const {runId}=await res.json();let state;for(let i=0;i<200;i++){await sleep(100);state=await(await fetch(base+'/api/run/'+runId+'/status')).json();if(['done','error'].includes(state.status))break}assert.equal(state.status,'done');assert.equal(state.summary.passed,1);assert.equal(state.summary.failed,1);return state;}
   const normal=await run({trace:'on',video:'on',screenshot:'on'});assert.equal(normal.mediaEvidence,false);
   const media=await run({mediaEvidence:true,trace:'on',video:'on',screenshot:'on'});assert.equal(media.mediaEvidence,true);
   const reports=path.join(project,'test-results');const roots=fs.readdirSync(reports).filter(n=>n.startsWith('run_'+media.id+'_'));assert.equal(roots.length,1);
   const raw=JSON.parse(fs.readFileSync(path.join(reports,roots[0],'report.json'),'utf8'));const rows=raw.groups[0].results;
   assert.equal(rows.length,2);assert.ok(rows.every(r=>r.media.length===3));
   const png=rows[0].media.find(x=>x.kind==='screenshot');
   assert.equal((await fetch(base+'/reports/'+roots[0]+'/evidence/'+png.path)).status,200);
   assert.equal((await fetch(base+'/api/run/'+media.id+'/allure',{signal:AbortSignal.timeout(60000)})).status,200);
   const tree=fs.readdirSync(path.join(reports,'allure',media.id),{recursive:true});const resultFiles=tree.filter(n=>n.endsWith('-result.json'));
   assert.equal(resultFiles.length,2);
   for(const file of resultFiles){
     const result=JSON.parse(fs.readFileSync(path.join(reports,'allure',media.id,file),'utf8'));
     assert.equal(result.attachments.filter(a=>['image/png','video/webm','application/zip'].includes(a.type)).length,3);
   }
   const mediaUrl=base+'/reports/'+roots[0]+'/evidence/'+png.path,allureUrl=base+'/api/run/'+media.id+'/allure',reportUrl=base+media.reportHtmlPath;
   await stopStudio();await startStudio(true);
   const restored=await(await fetch(base+'/api/run/'+media.id+'/status')).json();assert.equal(restored.mediaEvidence,true);assert.ok(restored.allureReportPath);
   for(const url of [mediaUrl,allureUrl,reportUrl])assert.equal((await fetch(url)).status,200);
   await stopStudio();suite=await startStudio(false);
   const locked=await(await fetch(base+'/api/run/'+media.id+'/status')).json();assert.equal(locked.mediaEvidence,true);assert.equal(locked.allureReportPath,undefined);assert.equal(locked.reportHtmlPath,undefined);
   for(const url of [mediaUrl,allureUrl,reportUrl,base+'/api/run/'+media.id+'/pdf',base+'/api/run/'+media.id+'/excel'])assert.equal((await fetch(url)).status,403,url);
   assert.notEqual((await request(base,suite.id,{mediaEvidence:true})).status,200);
   assert.equal((await fetch(base+normal.reportHtmlPath)).status,200);

 }finally{proc?.kill();server?.closeAllConnections();if(server)await new Promise(r=>server.close(r));fs.rmSync(dir,{recursive:true,force:true});}
});
