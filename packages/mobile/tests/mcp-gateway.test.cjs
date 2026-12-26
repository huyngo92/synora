const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const flow='version: 1\nid: demo\nname: Demo\n---\n- assertVisible:\n    ref: demo.label\n';
const suite='version: 1\nname: Demo suite\nconfig:\n  environment: synthetic\n  devices: [example]\n  maxParallel: 1\ngroups:\n  - name: Demo\n    flows:\n      - file: flows/demo.yml\n';
test('offline Mobile MCP authoring: validation, create, inspect, overwrite CAS, nested suite',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'synora-gateway-mobile-'));
 try{
  const {createTools}=await import('../mcp/tools.js');
  const tools=Object.fromEntries(createTools({projectRoot:root}).map(t=>[t.name,t.handler]));
  const validate=tools.mobile_validate_yaml,save=tools.mobile_save_yaml,inspect=tools.mobile_describe_artifact,list=tools.mobile_list_artifacts;
  assert.equal(validate({file:'flows/demo.yml',yaml:flow}).steps,1);
  assert.equal(save({file:'flows/demo.yml',yaml:flow}).saved,true);
  const digest=inspect({file:'flows/demo.yml'}).sha256;
  assert.equal(digest.length,64);assert.equal(inspect({file:'flows/demo.yml'}).yaml,undefined);
  assert.throws(()=>save({file:'flows/demo.yml',yaml:flow}),/overwrite/);
  assert.throws(()=>save({file:'flows/demo.yml',yaml:flow,overwrite:true,expectedSha256:'0'.repeat(64)}),/changed/);
  assert.equal(save({file:'flows/demo.yml',yaml:flow.replace('name: Demo','name: Updated'),overwrite:true,expectedSha256:digest}).overwritten,true);
  assert.equal(save({file:'suites/synthetic/demo.yml',yaml:suite}).cases,1);
  assert.equal(list().artifacts.length,2);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('offline Mobile MCP denies credential literals, helpers, path escapes, unknown nested flows and private files',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'synora-gateway-mobile-'));
 const outside=fs.mkdtempSync(path.join(os.tmpdir(),'synora-gateway-outside-'));
 try{
  const {createTools}=await import('../mcp/tools.js');
  const tools=Object.fromEntries(createTools({projectRoot:root}).map(t=>[t.name,t.handler]));
  const save=tools.mobile_save_yaml,validate=tools.mobile_validate_yaml;
  assert.throws(()=>save({file:'../escape.yml',yaml:flow}),/outside/);
  assert.throws(()=>save({file:'flows/auth/login.yml',yaml:flow}),/outside/);
  assert.throws(()=>validate({file:'flows/demo.yml',yaml:flow.replace('assertVisible:\n    ref: demo.label','inputText: literal')}),/policy|variable/);
  assert.throws(()=>validate({file:'flows/demo.yml',yaml:flow.replace('assertVisible:\n    ref: demo.label','inputText: "${SECRET:TEST_PASSWORD}"')}),/protected/);
  assert.throws(()=>validate({file:'flows/demo.yml',yaml:flow.replace('assertVisible:\n    ref: demo.label','runScript:\n    name: demo.helper')}),/plugins/);
  assert.throws(()=>validate({file:'suites/synthetic/demo.yml',yaml:suite}),/missing/);
  fs.mkdirSync(path.join(root,'flows'));fs.symlinkSync(outside,path.join(root,'flows','escape'));
  assert.throws(()=>save({file:'flows/escape/demo.yml',yaml:flow}),/Unsafe/);
  fs.writeFileSync(path.join(root,'flows','hidden.local.yml'),flow);
  assert.equal(tools.mobile_list_artifacts().artifacts.length,0);
  assert.equal(fs.readdirSync(outside).length,0);
 }finally{fs.rmSync(root,{recursive:true,force:true});fs.rmSync(outside,{recursive:true,force:true});}
});
