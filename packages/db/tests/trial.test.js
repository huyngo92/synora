'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const base=fs.mkdtempSync(path.join(os.tmpdir(),'synora-db-trial-'));
test.after(()=>fs.rmSync(base,{recursive:true,force:true}));
const sql='SELECT id, label FROM public.fixture WHERE id = 1 LIMIT 2;\n';
const hash=text=>crypto.createHash('sha256').update(text).digest('hex');
const env={DB_HOST:'127.0.0.1',DB_PORT:'5432',DB_DATABASE:'fixturedb',DB_USER:'qa_ro',DB_PASSWORD:'synthetic-password-not-returned'};
const policy={enabled:true,mode:'postgres-readonly',isolatedTestApproved:true,target:{host:'127.0.0.1',port:5432,database:'fixturedb',user:'qa_ro'},
 connectionEnv:{host:'DB_HOST',port:'DB_PORT',database:'DB_DATABASE',user:'DB_USER',password:'DB_PASSWORD'},
 approvedQueries:[{sha256:hash(sql),expectedRows:1}],timeoutMs:5000,allowLoopbackPlaintext:true};
const args={projectRoot:base,writeTool:'db_write_script',draft:{path:'scripts/fixture.sql',content:sql},policy};
function fake({session={},relation={},changed={},columns=[],count=1,throwQuery=false}={}){
 let calls=[],cfg,ended=false,nrel=0;
 const client={on(){},connect:async()=>{calls.push('connect')},end:async()=>{ended=true;calls.push('end')},
 async query(q,params){
  const text=typeof q==='string'?q:q.text;
  calls.push(text);
  if(text.startsWith('SELECT current_database'))return {rows:[{db:'fixturedb',usr:'qa_ro',tx_readonly:'on',restricted:true,...session}]};
  if(text.startsWith('SELECT c.oid')) {nrel++;return {rows:[{oid:1,relkind:'r',relpersistence:'p',relrowsecurity:false,independent:true,...relation,...(nrel>1?changed:{})}]};}
  if(text.startsWith('SELECT a.attname'))return {rows:columns.length?columns:params[1].map(attname=>({attname,typeschema:'pg_catalog',typname:attname==='id'?'int4':'varchar',typmod:104}))};
  if(typeof q==='object'){assert.equal(q.text,sql);assert.equal(q.rowMode,'array');if(throwQuery)throw Error('sensitive connection detail TEST_PRIVATE');return {rowCount:count,rows:Array.from({length:count},()=>[1,'TEST_PRIVATE'])};}
  return {rows:[]};
 }};
 return {factory(config){cfg=config;return client;},calls,get cfg(){return cfg;},get ended(){return ended;}};
}
test('exact approved readonly query executes only in guarded transaction and asserts count; no raw values or files',async()=>{
 const {createTrial}=await import('../mcp/trial.js');
 const f=fake(),run=createTrial({clientFactory:f.factory,env});
 const res=await run(args);assert.equal(res.status,'PASS');assert.equal(res.verification,'synthetic-test');assert.equal(res.summary.returnedRows,1);
 assert.equal(f.cfg.ssl,false);assert.equal(f.ended,true);assert.deepEqual(f.calls.slice(0,5),['connect','BEGIN READ ONLY','SET LOCAL search_path TO pg_catalog','SET LOCAL statement_timeout TO 5000','SET LOCAL lock_timeout TO 2000']);
 assert.ok(f.calls.includes('LOCK TABLE "public"."fixture" IN ACCESS SHARE MODE'));assert.deepEqual(f.calls.slice(-3),[sql,'ROLLBACK','end']);
 assert.ok(!JSON.stringify(res).includes('TEST_PRIVATE'));assert.ok(!JSON.stringify(res).includes(env.DB_PASSWORD));assert.deepEqual(fs.readdirSync(base),[]);
});
test('block absent policy, changed hash, DML/functions/multi-statement/views, wrong target and plaintext nonloopback before execution',async()=>{
 const {createTrial}=await import('../mcp/trial.js');const f=fake(),run=createTrial({clientFactory:f.factory,env});
 for(const p of [undefined,{...policy,isolatedTestApproved:false},{...policy,target:{...policy.target,host:'different.test'}},{...policy,target:{...policy.target,user:'qa_else'}}])
  assert.equal((await run({...args,policy:p})).status,'BLOCKED');
 for(const text of [sql+' ', 'DELETE FROM public.fixture;', 'SELECT pg_sleep(2) FROM public.fixture LIMIT 1;', 'SELECT id FROM public.fixture LIMIT 1; DELETE FROM public.fixture;', 'SELECT id INTO other FROM public.fixture LIMIT 2;','SELECT id FROM public.fixture LIMIT 1000;','SELECT id FROM public.fixture LIMIT 2; --x','WITH q AS (DELETE FROM public.fixture RETURNING id) SELECT id FROM q LIMIT 1;']){
  const p=text===sql+' '?policy:{...policy,approvedQueries:[{sha256:hash(text),expectedRows:1}]};
  assert.equal((await run({...args,draft:{...args.draft,content:text},policy:p})).status,'BLOCKED');
 }
 assert.equal((await run({...args,writeTool:'db_write_suite'})).status,'BLOCKED');
 assert.deepEqual(f.calls,[]);
});
test('session, relation metadata, relation replacement and column guards fail closed; rollback always',async()=>{
 const {createTrial}=await import('../mcp/trial.js');
 for(const options of [{session:{restricted:false}},{session:{tx_readonly:'off'}},{session:{usr:'other'}},
   {relation:{relkind:'v'}},{relation:{relkind:'f'}},{relation:{relrowsecurity:true}},{relation:{independent:false}},
   {changed:{oid:9}},{columns:[{attname:'id',typeschema:'evil',typname:'int4'}]},{columns:[{attname:'id',typeschema:'pg_catalog',typname:'int4'},{attname:'label',typeschema:'pg_catalog',typname:'text',typmod:-1}]}]){
  const f=fake(options);const res=await createTrial({clientFactory:f.factory,env})(args);
  assert.equal(res.status,'BLOCKED');assert.equal(res.verification,'none');assert.ok(!f.calls.includes(sql));assert.deepEqual(f.calls.slice(-2),['ROLLBACK','end']);
 }
});
test('wrong count or driver failure cannot be saved; sanitized failure summary',async()=>{
 const {createTrial}=await import('../mcp/trial.js');
 for(const options of [{count:0},{throwQuery:true}]){
  const f=fake(options);const res=await createTrial({clientFactory:f.factory,env})(args);
  assert.equal(res.status,'FAIL');assert.ok(!JSON.stringify(res).includes('TEST_PRIVATE'));assert.ok(!JSON.stringify(res).includes(env.DB_PASSWORD));
  assert.deepEqual(f.calls.slice(-2),['ROLLBACK','end']);
 }
});
