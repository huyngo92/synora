'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http'),{execFile,spawnSync}=require('node:child_process'),{promisify}=require('node:util');
const run=promisify(execFile);
const draft={name:'Health lookup',method:'GET',urlPath:'/v1/health?scope={{scope}}',expectedStatus:200};
async function prepare(t){
  const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'api-mcp-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const {createTools}=await import('../mcp/tools.js'),tools=createTools({projectRoot:root});
  const invoke=(name,args)=>tools.find(t=>t.name===name).handler(args);
  return {root,tools,invoke};
}
test('MCP lists schemas, creates local collection, validates/writes drafts and guards overwrite',async t=>{
  const {root,tools,invoke}=await prepare(t);assert.equal(tools.length,5);
  for(const tool of tools)assert.ok(tool.inputSchema?.type==='object'&&typeof tool.handler==='function');
  assert.deepEqual(invoke('api_list_collections',{}).collections,[]);
  const c=invoke('api_create_collection',{directory:'automation/demo',name:'Demo API'});
  const validation=invoke('api_validate_request',draft);
  assert.deepEqual(validation.variables,['baseUrl','scope']);assert.match(validation.source,/res.status: eq 200/);
  const w={collectionId:c.id,requestPath:'requests/health.bru',request:draft};
  assert.equal(invoke('api_write_request',w).result,'created');
  assert.throws(()=>invoke('api_write_request',w),/overwrite/);
  assert.equal(invoke('api_write_request',{...w,overwrite:true}).result,'updated');
  assert.deepEqual(invoke('api_describe_collection',{collectionId:c.id}).requestPaths,['requests/health.bru']);
  assert.equal(invoke('api_list_collections',{}).collections[0].requestCount,1);
  assert.ok(!JSON.stringify(invoke('api_describe_collection',{collectionId:c.id})).includes(root));
});
test('MCP denies unsafe paths, nested collections, secret literals, symlink and hardlink writes',async t=>{
  const {root,invoke}=await prepare(t);
  const c=invoke('api_create_collection',{directory:'automation/demo',name:'Demo API'});
  assert.throws(()=>invoke('api_create_collection',{directory:'automation/demo/nested',name:'Nested'}));
  for(const p of ['../escape.bru','environments/private.bru','collection.bru','folder.bru','/tmp/out.bru','node_modules/x.bru'])assert.throws(()=>invoke('api_write_request',{collectionId:c.id,requestPath:p,request:draft}));
  assert.throws(()=>invoke('api_validate_request',{...draft,urlPath:'https://external.invalid/x'}));
  assert.throws(()=>invoke('api_validate_request',{...draft,urlPath:'/x?token=literal'}));
  assert.throws(()=>invoke('api_validate_request',{...draft,method:'POST',jsonBody:{password:'not-a-variable'}}));
  assert.throws(()=>invoke('api_validate_request',{...draft,method:'POST',jsonBody:{password:123}}));
  const dir=path.join(root,'automation','demo'),other=path.join(root,'outside');fs.mkdirSync(other);
  fs.writeFileSync(path.join(other,'private.bru'),'SYNTHETIC_PRIVATE_SENTINEL');
  fs.symlinkSync(other,path.join(dir,'redirect'));
  assert.throws(()=>invoke('api_write_request',{collectionId:c.id,requestPath:'redirect/private.bru',request:draft,overwrite:true}));
  fs.linkSync(path.join(other,'private.bru'),path.join(dir,'hard.bru'));
  assert.throws(()=>invoke('api_write_request',{collectionId:c.id,requestPath:'hard.bru',request:draft,overwrite:true}));
  assert.equal(fs.readFileSync(path.join(other,'private.bru'),'utf8'),'SYNTHETIC_PRIVATE_SENTINEL');
  assert.ok(!JSON.stringify(invoke('api_describe_collection',{collectionId:c.id})).includes('SYNTHETIC_PRIVATE_SENTINEL'));
});
test('MCP generated request executes in actual Bruno CLI against a synthetic local server only',{timeout:60000},async t=>{
  if(spawnSync('bru',['--version'],{timeout:15000}).status!==0){t.skip('Bruno CLI unavailable');return}
  const {root,invoke}=await prepare(t);
  const c=invoke('api_create_collection',{directory:'automation/demo',name:'Demo API'});
  let observed=null;const server=http.createServer((req,res)=>{let body='';req.on('data',b=>body+=b);req.on('end',()=>{observed={method:req.method,url:req.url,authorization:req.headers.authorization,body};res.writeHead(201,{'content-type':'application/json'});res.end('{}')})});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>server.close());
  invoke('api_write_request',{collectionId:c.id,requestPath:'submit.bru',request:{name:'Submit sample',method:'POST',urlPath:'/v1/items/{{itemId}}?scope={{scope}}',expectedStatus:201,bearerVariable:'accessToken',jsonBody:{label:'{{label}}',sample:true,count:2}}});
  const dir=path.join(root,'automation','demo');fs.mkdirSync(path.join(dir,'environments'));
  fs.writeFileSync(path.join(dir,'environments','local.bru'),`vars {\n  baseUrl: http://127.0.0.1:${server.address().port}\n  itemId: sample\n  scope: test\n  accessToken: synthetic-token\n  label: example\n}\n`);
  await run('bru',['run','submit.bru','--env','local','--reporter-json',path.join(root,'fixture-result.json')],{cwd:dir,timeout:30000});
  assert.equal(observed?.method,'POST');assert.equal(observed.url,'/v1/items/sample?scope=test');
  assert.equal(observed.authorization,'Bearer synthetic-token');assert.deepEqual(JSON.parse(observed.body),{label:'example',sample:true,count:2});
});
