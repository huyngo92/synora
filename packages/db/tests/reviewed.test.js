'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const db=require('../src'),YAML=require('yaml');
const MARKER='SYNTHETIC_RESULT_NOT_FOR_REPORT';
const CLI=path.join(__dirname,'../bin/synora-db.js');
const read=(f)=>fs.existsSync(f)?fs.readFileSync(f,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse):[];
function fixture(t,{affected=1,sinkFail=false}={}){
 const project=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'synora-db-owner-review-')));
 t.after(()=>fs.rmSync(project,{recursive:true,force:true}));
 for(const d of ['scripts','suites'])fs.mkdirSync(path.join(project,d));
 const put=(f,v)=>fs.writeFileSync(path.join(project,f),typeof v==='string'?v:JSON.stringify(v));
 const defs=[['pg','postgres','$1',{mode:'positional',order:['id']}],['ora','oracle',':id',{mode:'named'}],['ms','mssql','@id',{mode:'named'}]];
 put('synora.db.json',{connections:Object.fromEntries(defs.map(([name,driver])=>[name,{driver,allowWrite:true,env:{}}]))});
 const entries=defs.map(([name,driver,placeholder,binding])=>{
  const id=name+'.sql';put('scripts/'+id,'SELECT id FROM sample WHERE id = '+placeholder+'; INSERT INTO sample(id) VALUES ('+placeholder+'); SELECT id FROM sample WHERE id = '+placeholder+';');
  put('scripts/'+name+'.data.json',[{id:4}]);return {path:'scripts/'+id,db:name,binding};
 });
 entries.push({path:'scripts/not-selected.sql',db:'pg'});put('scripts/not-selected.sql','SELECT 9;');
 put('suites/reviewed.yml',YAML.stringify({name:'Reviewed fixture',env:['qa-demo'],scripts:entries}));
 const scriptIds=defs.map(([name])=>name+'.sql'),scope={environment:'qa-demo',scriptIds,writeScripts:scriptIds,assertions:Object.fromEntries(scriptIds.map(id=>[id,[0,1,1]]))};
 put('scope.json',scope);
 const providerFile=path.join(project,'provider.cjs'),events=path.join(project,'fixture-events.jsonl');
 put('provider.cjs',`
 const fs=require('node:fs');const target=${JSON.stringify(events)},record=x=>fs.appendFileSync(target,JSON.stringify(x)+'\\n');
 record(['loaded']);
 module.exports={version:1,key:'fixture-provider',async connect(def,ctx){record(['connect',def.driver,def.allowWrite,ctx.alias]);let count=0;return {async execute(sql,params){record(['execute',def.driver,params]);count++;return /^INSERT/.test(sql)?{affected:${affected}}:{rows:count===1?[]:[{id:4,marker:${JSON.stringify(MARKER)}}]};},async commit(){record(['commit',ctx.alias]);},async rollback(){record(['rollback',ctx.alias]);},async close(){record(['close',ctx.alias]);}};},async onSuiteRaw(rows){record(['raw',rows.length,rows.at(-1).steps.at(-1).rows[0].marker]);${sinkFail?"throw Error('PRIVATE_FIXTURE_SINK_ERROR');":''}}};
 `);
 const review={project,suite:'reviewed.yml',scope,providerFile,providerKey:'fixture-provider'};
 const flags=['--project',project,'--suite','reviewed.yml','--scope',path.join(project,'scope.json'),'--provider',providerFile,'--provider-key','fixture-provider'];
 return {project,providerFile,events,review,flags,scriptIds,put};
}
const command=(...args)=>spawnSync(process.execPath,[CLI,...args],{encoding:'utf8',timeout:60000});
const approval=async f=>({version:1,digest:(await db.planReviewedSuite(f.review)).digest});
test('reviewed CLI exact scope and module digest; plan never loads local provider; package history and three drivers',async t=>{
 const f=fixture(t);
 const plan=command('plan',...f.flags);assert.equal(plan.status,0,plan.stderr);const p=JSON.parse(plan.stdout);
 assert.equal(p.selected,3);assert.equal(p.writeCount,3);assert.equal(p.mode,'owner-local');assert.equal(p.digest,(await approval(f)).digest);
 assert.equal(read(f.events).length,0);assert.doesNotMatch(plan.stdout,/fixture-provider|provider\.cjs|sample|SYNTHETIC_RESULT/);
 for(const args of [['run',...f.flags],['run',...f.flags,'--approval','0'.repeat(64)],['plan',...f.flags,'--unknown','x'],['run',...f.flags,'--approval',p.digest,'--scripts','not-selected.sql']]){
  assert.equal(command(...args).status,1);assert.equal(read(f.events).length,0);
 }
 const run=command('run',...f.flags,'--approval',p.digest);assert.equal(run.status,0,run.stderr);
 const result=JSON.parse(run.stdout);assert.equal(result.ok,true);assert.equal(result.selected,3);assert.equal(result.executed,3);assert.deepEqual(result.transactions,['COMMITTED','COMMITTED','COMMITTED']);
 const events=read(f.events);assert.deepEqual(events.filter(x=>x[0]==='connect'),[['connect','postgres',true,'pg'],['connect','oracle',true,'ora'],['connect','mssql',true,'ms']]);
 assert.deepEqual(events.filter(x=>x[0]==='execute').map(x=>x[2]),[[4],[4],[4],{id:4},{id:4},{id:4},{id:4},{id:4},{id:4}]);
 assert.equal(events.filter(x=>x[0]==='commit').length,3);assert.deepEqual(events.at(-1),['raw',3,MARKER]);
 const dir=path.join(f.project,'.synora/db/reports'),history=fs.readFileSync(path.join(dir,'history.json'),'utf8'),html=fs.readFileSync(path.join(dir,result.reportHtmlFile),'utf8');
 assert.doesNotMatch(history+html+run.stdout+run.stderr,new RegExp(MARKER+'|fixture-provider|provider\\.cjs|INSERT INTO|sample WHERE'));
 assert.match(html,/3 passed \/ 3 executed/);assert.match(html,/COMMITTED/);assert.ok(fs.existsSync(path.join(dir,result.reportExcelFile)));
});
test('reviewed module key, exact project/suite and strict scope rejected before connection; stale file invalidates session',async t=>{
 const f=fixture(t),approved=await approval(f);
 await assert.rejects(db.createReviewedSession({...f.review,scope:{...f.review.scope,scriptIds:[]},approval:approved}),/Explicit nonempty/);
 await assert.rejects(db.createReviewedSession({...f.review,scope:{...f.review.scope,extra:true},approval:approved}),/scope/);
 await assert.rejects(db.createReviewedSession({...f.review,providerKey:'wrong-key',approval:approved}),/approval mismatch/);
 assert.equal(read(f.events).length,0);
 const session=await db.createReviewedSession({...f.review,approval:approved});assert.equal(read(f.events).length,1);
 assert.throws(()=>db.studio(f.project,{reviewedSession:{...session}}),/Reviewed session required/);
 fs.appendFileSync(f.providerFile,'\n// changed');
 await assert.rejects(session.run(),/inputs changed/);assert.equal(read(f.events).filter(x=>x[0]==='connect').length,0);
});
test('reviewed assertion mismatch rolls back and never releases raw rows or continues later scripts',async t=>{
 const f=fixture(t,{affected:0}),session=await db.createReviewedSession({...f.review,approval:await approval(f)});
 const result=await session.run();assert.equal(result.length,1);assert.equal(result[0].status,'FAIL');assert.equal(result[0].transactionStatus,'ROLLED_BACK');
 assert.deepEqual(read(f.events).slice(-2),[['rollback','pg'],['close','pg']]);assert.ok(!read(f.events).some(x=>x[0]==='raw'||x[0]==='commit'||x[1]==='oracle'));
});
test('reviewed Studio only exposes approved scripts; rejects HTTP registration/edit/partial selection; post-commit sink failure has honest live and terminal result', {timeout:60000},async t=>{
 const f=fixture(t,{sinkFail:true}),session=await db.createReviewedSession({...f.review,approval:await approval(f)});
 const {app}=db.studio(f.project,{reviewedSession:session});
 const server=await new Promise(r=>{const s=app.listen(0,'127.0.0.1',()=>r(s));});t.after(()=>new Promise(r=>{server.closeAllConnections();server.close(r);}));
 const base='http://127.0.0.1:'+server.address().port,request=(route,method='GET',body)=>fetch(base+route,{method,...(body?{headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{})});
 assert.equal((await request('/')).status,200);
 assert.equal((await (await request('/api/suites')).json())[0].count,3);
 const suite=await (await request('/api/suite/reviewed.yml')).json();assert.deepEqual(suite.scripts.map(x=>x.jestId),f.scriptIds);
 for(const body of [{suiteId:'reviewed.yml',scriptIds:['pg.sql']},{suiteId:'reviewed.yml',scriptIds:['not-selected.sql']},{suiteId:'reviewed.yml',provider:f.providerFile},{suiteId:'other.yml'}]){
  assert.equal((await request('/api/run','POST',body)).status,400);
 }
 for(const [route,method,body] of [['/api/file?path=scripts/pg.data.json','GET'],['/api/file','PUT',{path:'scripts/pg.data.json',content:'[]'}],['/api/suite-meta','PATCH',{id:'reviewed.yml',active:false}],['/api/ai/full/run','POST',{suiteId:'reviewed.yml'}]])assert.equal((await request(route,method,body)).status,403);
 assert.equal(read(f.events).filter(x=>x[0]==='connect').length,0);
 const submitted=await (await request('/api/run','POST',{suiteId:'reviewed.yml',scriptIds:[]})).json();
 let status;for(let i=0;i<200;i++){status=await (await request('/api/run/'+submitted.id+'/status')).json();if(status.endedAt)break;await new Promise(r=>setTimeout(r,50));}
 assert.equal(status.exitCode,1);assert.equal(status.scriptResults.at(-1).status,'FAIL');assert.equal(status.scriptResults.at(-1).transactionStatus,'COMMITTED');
 const log=await (await request('/api/run/'+submitted.id+'/log')).json();
 assert.match(log.lines.join('\n'),/Post-commit failure/);assert.doesNotMatch(log.lines.join('\n'),/Script 3 PASS|PRIVATE_FIXTURE_SINK_ERROR|SYNTHETIC_RESULT/);
 assert.equal(read(f.events).filter(x=>x[0]==='commit').length,3);assert.ok(!read(f.events).some(x=>x[0]==='rollback'));
 assert.doesNotMatch(JSON.stringify(status),/PRIVATE_FIXTURE_SINK_ERROR|SYNTHETIC_RESULT|provider\.cjs/);
});
test('generic engine refuses opaque self-commit/DDL before opening connection; reads on writable alias use read-only transaction',async t=>{
 const f=fixture(t),calls=[];
 for(const text of ['BEGIN INSERT INTO sample(id) VALUES(1); COMMIT; END;','SELECT 1; CREATE TABLE t(id INT);','TRUNCATE TABLE sample;']){
  f.put('scripts/not-selected.sql',text);
  const result=await db.runSuite(f.project,db.suite(f.project,'reviewed.yml'),{scriptIds:['not-selected.sql'],connect(){calls.push('connect');throw Error('unexpected');}});
  assert.equal(result[0].status,'FAIL');assert.equal(calls.length,0);
 }
 f.put('scripts/not-selected.sql','SELECT 1;');
 const result=await db.runSuite(f.project,db.suite(f.project,'reviewed.yml'),{scriptIds:['not-selected.sql'],connect:async def=>{assert.equal(def.allowWrite,false);return {execute:async()=>({rows:[{id:1}]}),commit:async()=>{},close:async()=>{}};}});
 assert.equal(result[0].status,'PASS');
});
