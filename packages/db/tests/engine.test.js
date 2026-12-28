const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const e=require('../src/engine'),p=require('../src/project');
test('split SQL preserves quoted semicolon and Oracle block',()=>{assert.deepEqual(e.splitSQL("SELECT 'a;b'; SELECT 2;"),["SELECT 'a;b'","SELECT 2"]);assert.equal(e.splitSQL('BEGIN\n NULL;\n END;\n/\nSELECT 1;').length,2);assert.throws(()=>e.splitSQL("SELECT '"));});
test('templates escape values and reject unsafe bare input',()=>{assert.equal(e.render("SELECT '{{x}}'",{x:"a'b"}),"SELECT 'a''b'");assert.throws(()=>e.render('SELECT {{x}}',{x:'1;DELETE'}));assert.equal(e.canRead('SELECT 1'),true);assert.equal(e.canRead('UPDATE x SET y=1'),false);});
test('suite selection and mock engine: commit, assertion, write guard',async()=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'synora-db-'));try{fs.mkdirSync(path.join(root,'scripts'));fs.mkdirSync(path.join(root,'suites'));fs.writeFileSync(path.join(root,'synora.db.json'),JSON.stringify({connections:{demo:{driver:'postgres',env:{}}},defaultConnection:'demo'}));fs.writeFileSync(path.join(root,'scripts','a.sql'),'SELECT 1;');fs.writeFileSync(path.join(root,'scripts','b.sql'),'DELETE FROM x;');fs.writeFileSync(path.join(root,'suites','x.yml'),'name: Demo\nscripts:\n  - path: scripts/a.sql\n    expectedRows: 1\n  - path: scripts/b.sql\n');let s=p.suite(root,'x.yml'),calls=0,commits=0;const connect=async()=>({execute:async()=>{calls++;return {rows:[{x:1}]};},commit:async()=>commits++,close:async()=>{}});assert.throws(()=>p.selection(s,['no.sql']));assert.throws(()=>p.selection(s,['a.sql','a.sql']));assert.throws(()=>p.file(root,'../x'));const r=await e.runSuite(root,s,{connect,scriptIds:['b.sql','a.sql']});assert.deepEqual(r.map(x=>x.status),['PASS','FAIL']);assert.equal(calls,1);assert.equal(commits,1);assert.deepEqual(r[0].steps[0].rows,[]);assert.equal(r[0].steps[0].rowCount,1);}finally{fs.rmSync(root,{recursive:true,force:true});}});

test('explicit positional and named dataset binds preserve values and never interpolate or record payload',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'synora-db-binds-'));
 try{
  fs.mkdirSync(path.join(root,'scripts'));fs.mkdirSync(path.join(root,'suites'));
  fs.writeFileSync(path.join(root,'synora.db.json'),JSON.stringify({connections:{pg:{driver:'postgres',env:{}},ora:{driver:'oracle',env:{}}}}));
  for(const [name,sql] of [['pos','SELECT $1 AS a, $2 AS b;'],['named','-- @timeout-ms: 90000\n-- @oracle-call-timeout-ms: 50000\nSELECT :alpha AS a FROM dual;']]){
   fs.writeFileSync(path.join(root,'scripts',name+'.sql'),sql);
   fs.writeFileSync(path.join(root,'scripts',name+'.data.json'),JSON.stringify([{beta:4,alpha:"value'with;quote"}]));
  }
  fs.writeFileSync(path.join(root,'suites','bind.yml'),'scripts:\n  - path: scripts/pos.sql\n    db: pg\n    binding: {mode: positional, order: [alpha, beta]}\n  - path: scripts/named.sql\n    db: ora\n    binding: {mode: named}\n');
  let binds=[],budgets=[],commit=0;
  const connect=async(def,opts)=>{budgets.push([def.driver,opts.timeoutMs,opts.oracleCallTimeoutMs]);return {execute:async(sql,params)=>{binds.push([sql,params]);return {rows:[{marker:"private-row"}],affected:17};},commit:async()=>commit++,close:async()=>{}};};
  const results=await e.runSuite(root,p.suite(root,'bind.yml'),{connect});
  assert.deepEqual(results.map(r=>r.status),['PASS','PASS']);
  assert.deepEqual(binds[0],['SELECT $1 AS a, $2 AS b',["value'with;quote",4]]);
  assert.deepEqual(binds[1][1],{beta:4,alpha:"value'with;quote"});
  assert.deepEqual(budgets,[['postgres',60000,undefined],['oracle',90000,50000]]);
  assert.equal(commit,2);
  assert.equal(results[0].steps[0].rowCount,1);
  assert.doesNotMatch(JSON.stringify(results),/private-row|value'with|SELECT/);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('invalid dataset binding and Oracle call timeout are rejected before any connection; cancellation rolls back',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'synora-db-guard-'));
 try{
  fs.mkdirSync(path.join(root,'scripts'));fs.mkdirSync(path.join(root,'suites'));
  fs.writeFileSync(path.join(root,'synora.db.json'),JSON.stringify({connections:{demo:{driver:'postgres',env:{}}},defaultConnection:'demo'}));
  fs.writeFileSync(path.join(root,'scripts','check.sql'),'SELECT $1;');
  fs.writeFileSync(path.join(root,'scripts','check.data.json'),JSON.stringify([{a:1},{z:2}]));
  fs.writeFileSync(path.join(root,'suites','check.yml'),'scripts:\n  - path: scripts/check.sql\n    binding: {mode: positional, order: [a]}\n');
  let connects=0;const shouldNotConnect=async()=>{connects++;throw Error('unexpected connect');};
  const suite=p.suite(root,'check.yml');
  assert.equal((await e.runSuite(root,suite,{connect:shouldNotConnect}))[0].status,'FAIL');
  assert.equal(connects,0);
  fs.writeFileSync(path.join(root,'scripts','check.data.json'),JSON.stringify([{a:1}]));
  fs.writeFileSync(path.join(root,'scripts','check.sql'),'-- @oracle-call-timeout-ms: 50000\nSELECT $1;');
  assert.equal((await e.runSuite(root,suite,{connect:shouldNotConnect}))[0].status,'FAIL');
  assert.equal(connects,0);
  assert.throws(()=>e.driverTimeouts('-- @oracle-call-timeout-ms: 50000',60000,'oracle'));
  assert.throws(()=>p.binding({mode:'positional',order:['a','a']}));
  assert.throws(()=>p.binding({mode:'named',order:['a']}));
  fs.writeFileSync(path.join(root,'scripts','check.sql'),'SELECT $1;');
  let committed=0,rolledBack=0;
  const controller=new AbortController();
  const result=await e.runSuite(root,suite,{signal:controller.signal,connect:async()=>({execute:async()=>{controller.abort();return {rows:[{n:1}]};},commit:async()=>committed++,rollback:async()=>rolledBack++,close:async()=>{}})});
  assert.equal(result[0].status,'FAIL');assert.equal(committed,0);assert.equal(rolledBack,1);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
