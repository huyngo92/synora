const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
test('DB MCP authoring: create/validate/overwrite/confinement; no DB configuration required',async()=>{
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'synora-db-mcp-')));
 const outside=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'synora-db-outside-')));
 try{
  const {createTools}=await import('../mcp/tools.js');const tools=createTools({projectRoot:root});const call=(name,args)=>tools.find(t=>t.name===name).handler(args);
  const script={path:'scripts/demo/check.sql',content:'SELECT 1;'};
  assert.equal(call('db_validate_script',script).statementCount,1);
  assert.equal(call('db_write_script',script).created,true);
  assert.throws(()=>call('db_write_script',script),/overwrite/);
  assert.equal(call('db_write_script',{...script,content:'SELECT 2;',overwrite:true}).overwritten,true);
  assert.equal(call('db_validate_script',{path:'scripts/insert.sql',content:'INSERT INTO demo VALUES (1);'}).requiresWritePermission,true);
  assert.throws(()=>call('db_write_script',{path:'scripts/../escape.sql',content:'SELECT 1;'}));
  assert.throws(()=>call('db_write_script',{path:'scripts/credentials.json',content:'{"test_cases":[]}'}));
  fs.symlinkSync(outside,path.join(root,'scripts/link'),'dir');
  assert.throws(()=>call('db_write_script',{path:'scripts/link/escape.sql',content:'SELECT 1;'}),/Unsafe/);
  assert.equal(fs.existsSync(path.join(outside,'escape.sql')),false);
  const hard=path.join(root,'scripts/hard.sql');fs.linkSync(path.join(root,'scripts/demo/check.sql'),hard);
  assert.throws(()=>call('db_write_script',{path:'scripts/hard.sql',content:'SELECT 3;',overwrite:true}),/Unsafe/);fs.unlinkSync(hard);
  const suite={path:'suites/test/demo.yml',content:'name: Demo\nscripts:\n  - path: scripts/demo/check.sql\n    db: demo\n    expectedRows: 1\n'};
  assert.equal(call('db_validate_suite',suite).enabledCount,1);
  assert.equal(call('db_write_suite',suite).created,true);
  assert.throws(()=>call('db_write_suite',{...suite,content:'name: Invalid\nscripts:\n  - path: scripts/not-found.sql\n'}),/missing/);
  assert.equal(require('../src/project').suite(root,'test/demo.yml').count,1);
  fs.writeFileSync(path.join(root,'scripts','sample.data.json'),'[{"password":"NEVER_RETURN_THIS"}]');
  fs.writeFileSync(path.join(root,'synora.db.json'),'{"secret":"NEVER_RETURN_THIS"}');
  const listed=call('db_list_assets',{});assert.equal(listed.assets.length,2);assert.doesNotMatch(JSON.stringify(listed),/NEVER_RETURN_THIS|sample.data|synora.db/);
  assert.equal(fs.readFileSync(path.join(root,'scripts/demo/check.sql'),'utf8'),'SELECT 2;');
  assert.equal(tools.some(t=>/execute|run|connect/.test(t.name)),false);
 }finally{fs.rmSync(root,{recursive:true,force:true});fs.rmSync(outside,{recursive:true,force:true});}
});
