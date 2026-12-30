const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {planTrustedSuite,runTrustedSuite}=require('../src');
function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'synora-db-reviewed-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.mkdirSync(path.join(root,'suites'));fs.mkdirSync(path.join(root,'scripts'));
 const put=(rel,v)=>fs.writeFileSync(path.join(root,rel),typeof v==='string'?v:JSON.stringify(v));
 put('synora.db.json',{connections:{demo:{driver:'postgres',allowWrite:true,env:{}},second:{driver:'postgres',env:{}}},defaultConnection:'demo'});
 put('scripts/seed.sql','SELECT $1 AS id; INSERT INTO sample (id, marker) VALUES ($1, $2); SELECT $1 AS id;');
 put('scripts/seed.data.json',[{id:3,marker:'synthetic-local-row'}]);
 put('scripts/check.sql','SELECT $1 AS id;');
 put('scripts/check.data.json',[{id:3}]);
 put('scripts/compare.json',{test_cases:[{validation_query:{source:'SELECT id FROM sample',target:'SELECT id FROM sample'}}]});
 put('suites/all.yml','env: [test]\nscripts:\n  - path: scripts/seed.sql\n    binding: {mode: positional, order: [id, marker]}\n  - path: scripts/check.sql\n    binding: {mode: positional, order: [id]}\n    expectedRows: 1\n  - path: scripts/compare.json\n    source_db: demo\n    target_db: second\n');
 return {root,put};
}
const writeOpts={environment:'test',scriptIds:['seed.sql'],writeScripts:['seed.sql'],assertions:{'seed.sql':[0,1,1]},datasets:{'seed.sql':[{id:4,marker:'synthetic-private-value'}]}};
const readOpts={environment:'test',scriptIds:['check.sql']};
const compareOpts={environment:'test',scriptIds:['compare.json']};
function connector({calls=[],rows,affected=1,controller,abortAt,failCommit,failRollback,failClose}={}){
 let n=0;
 return async(def,opts)=>{
  calls.push(['connect',opts.alias,def.allowWrite]);
  return {execute:async(sql,params)=>{
   ++n;calls.push(['execute',opts.alias,sql,params]);
   if(n===abortAt)controller.abort();
   return /^INSERT/.test(sql)?{rows:[],affected}:{rows:rows?rows(n,opts.alias):[{id:4,marker:'private-runtime-row'}]};
  },commit:async()=>{calls.push(['commit',opts.alias]);if(failCommit)throw Error('commit private error');},rollback:async()=>{calls.push(['rollback',opts.alias]);if(failRollback)throw Error('rollback private error');},close:async()=>{calls.push(['close',opts.alias]);if(failClose)throw Error('close private error');}};
 };
}
test('trusted write plan binds exact project, selection, values and all assertions; raw captured once after commit/close',async t=>{
 const {root}=fixture(t),calls=[],raw=[];
 const approval=await planTrustedSuite(root,'all.yml',writeOpts);
 assert.deepEqual(approval.scripts,[{id:'seed.sql',write:true,kind:'sql',aliases:['demo'],statementCount:3,datasetCount:1,assertions:[0,1,1]}]);
 assert.doesNotMatch(JSON.stringify(approval),/synthetic-private-value|synthetic-local-row|INSERT INTO sample/);
 const result=await runTrustedSuite(root,'all.yml',{...writeOpts,approval,connect:connector({calls,rows:n=>n===1?[]:[{id:4,marker:'private-runtime-row'}]}),onRawResult:async payload=>{
  assert.deepEqual(calls.at(-1),['close','demo']);raw.push(payload);
 }});
 assert.equal(result[0].status,'PASS');assert.equal(result[0].transactionStatus,'COMMITTED');
 assert.deepEqual(calls,[['connect','demo',true],['execute','demo','SELECT $1 AS id',[4]],['execute','demo','INSERT INTO sample (id, marker) VALUES ($1, $2)',[4,'synthetic-private-value']],['execute','demo','SELECT $1 AS id',[4]],['commit','demo'],['close','demo']]);
 assert.equal(raw.length,1);assert.equal(raw[0].steps.length,3);assert.equal(raw[0].steps[2].rows[0].marker,'private-runtime-row');
 assert.doesNotMatch(JSON.stringify(result),/private-runtime-row|synthetic-private-value|INSERT INTO sample/);
 assert.deepEqual(result[0].steps.map(s=>s.rowCount),[0,1,1]);assert(result[0].steps.every(s=>s.rows.length===0));
});
test('no approval, changed dataset/config/sql, invalid scope or malformed later row fail before connect',async t=>{
 const {root,put}=fixture(t),approval=await planTrustedSuite(root,'all.yml',writeOpts);let connects=0;
 const connect=async()=>{++connects;throw Error('unexpected driver');};
 await assert.rejects(runTrustedSuite(root,'all.yml',{...writeOpts,connect}),/approval mismatch/);
 await assert.rejects(runTrustedSuite(root,'all.yml',{...writeOpts,approval,connect,datasets:{'seed.sql':[{id:5,marker:'different'}]}}),/approval mismatch/);
 await assert.rejects(runTrustedSuite(root,'all.yml',{...writeOpts,approval,connect,datasets:{'seed.sql':[{id:4,marker:'valid'},{id:5}]}}),/Dataset keys/);
 await assert.rejects(runTrustedSuite(root,'all.yml',{...writeOpts,approval,connect,writeScripts:[]}),/Reviewed write/);
 await assert.rejects(runTrustedSuite(root,'all.yml',{...writeOpts,approval,connect,assertions:{}}),/explicit assertion/);
 await assert.rejects(runTrustedSuite(root,'all.yml',{...writeOpts,approval,connect,environment:'production'}),/test environment/);
 put('scripts/seed.sql','SELECT $1; INSERT INTO sample (id, marker) VALUES ($1, $2); SELECT $1;');
 await assert.rejects(runTrustedSuite(root,'all.yml',{...writeOpts,approval,connect}),/approval mismatch/);
 put('scripts/seed.sql','SELECT $1; DELETE FROM sample; SELECT $1;');
 await assert.rejects(runTrustedSuite(root,'all.yml',{...writeOpts,approval,connect}),/Unscoped/);
 put('scripts/seed.sql','SELECT $1; COMMIT; SELECT $1;');
 await assert.rejects(runTrustedSuite(root,'all.yml',{...writeOpts,approval,connect}),/Unsupported/);
 assert.equal(connects,0);
});
test('write mismatch and cancellation rollback before commit and never emit raw data',async t=>{
 const {root}=fixture(t),approval=await planTrustedSuite(root,'all.yml',writeOpts);
 for(const scenario of ['assertion','cancel']){
  const calls=[],raw=[],controller=new AbortController();
  const results=await runTrustedSuite(root,'all.yml',{...writeOpts,approval,signal:controller.signal,connect:connector({calls,rows:n=>n===1?[]:[{id:4}],affected:scenario==='assertion'?0:1,controller,abortAt:scenario==='cancel'?2:undefined}),onRawResult:x=>raw.push(x)});
  assert.equal(results[0].status,'FAIL');assert.equal(results[0].transactionStatus,'ROLLED_BACK');assert.equal(raw.length,0);
  assert(!calls.some(c=>c[0]==='commit'));assert.deepEqual(calls.slice(-2),[['rollback','demo'],['close','demo']]);
 }
});
test('commit/rollback/close uncertainty is honest; private sink failure never pretends to rollback committed write',async t=>{
 const {root}=fixture(t),approval=await planTrustedSuite(root,'all.yml',writeOpts);
 for(const scenario of ['commit','rollback','close','sink']){
  const calls=[];
  const result=(await runTrustedSuite(root,'all.yml',{...writeOpts,approval,connect:connector({calls,rows:n=>n===1?[]:[{id:4}],affected:scenario==='rollback'?0:1,failCommit:scenario==='commit',failRollback:scenario==='rollback',failClose:scenario==='close'}),onRawResult:()=>{if(scenario==='sink')throw Error('private original message');else assert.fail('unexpected raw data');}}))[0];
  assert.equal(result.status,'FAIL'); assert.equal(result.transactionStatus,['commit','rollback'].includes(scenario)?'UNKNOWN':'COMMITTED');
  assert.doesNotMatch(JSON.stringify(result),/private original message|private error/);
  if(scenario==='sink')assert(!calls.some(c=>c[0]==='rollback'));
 }
});
test('read-only routes are explicit even on configured writable connection; exact comparison preserves multiplicity',async t=>{
 const {root}=fixture(t),approval=await planTrustedSuite(root,'all.yml',compareOpts),calls=[],raw=[];
 const values=[{id:1,label:'synthetic'},{id:2,label:null},{id:1,label:'synthetic'}];
 let result=await runTrustedSuite(root,'all.yml',{...compareOpts,approval,connect:connector({calls,rows:(_,alias)=>alias==='demo'?values:values.slice().reverse()}),onRawResult:x=>raw.push(x)});
 assert.equal(result[0].status,'PASS');assert.deepEqual(calls.filter(c=>c[0]==='connect'),[['connect','demo',false],['connect','second',false]]);assert.equal(raw.length,1);
 result=await runTrustedSuite(root,'all.yml',{...compareOpts,approval,connect:connector({rows:(_,alias)=>alias==='demo'?values:values.slice(0,2)}),onRawResult:()=>assert.fail('unexpected raw output')});
 assert.equal(result[0].status,'FAIL');assert.equal(result[0].transactionStatus,'ROLLED_BACK');
});
test('identity/target environment and selected original data file are tied to approval; read schema cannot escalate',async t=>{
 const {root,put}=fixture(t);process.env.SYNORA_REVIEW_TEST_HOST='local-a';
 t.after(()=>delete process.env.SYNORA_REVIEW_TEST_HOST);
 put('synora.db.json',{connections:{demo:{driver:'postgres',allowWrite:true,env:{host:'SYNORA_REVIEW_TEST_HOST'}}},defaultConnection:'demo'});
 const approval=await planTrustedSuite(root,'all.yml',readOpts);
 process.env.SYNORA_REVIEW_TEST_HOST='local-b';
 await assert.rejects(runTrustedSuite(root,'all.yml',{...readOpts,approval,connect:()=>assert.fail('connect')}),/approval mismatch/);
 process.env.SYNORA_REVIEW_TEST_HOST='local-a';
 put('scripts/check.data.json',[{id:5}]);
 await assert.rejects(runTrustedSuite(root,'all.yml',{...readOpts,approval,connect:()=>assert.fail('connect')}),/approval mismatch/);
 put('scripts/check.data.json',[{id:3}]);
 const calls=[];
 const res=await runTrustedSuite(root,'all.yml',{...readOpts,approval,connect:connector({calls})});
 assert.equal(res[0].status,'PASS');assert.deepEqual(calls[0],['connect','demo',false]);
});
