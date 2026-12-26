import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {engines,createGateway} from '../src/server.js';
const cli=fileURLToPath(new URL('../bin/synora-mcp.js',import.meta.url));
async function connect(root,extra=[]){
  const transport=new StdioClientTransport({command:process.execPath,args:[cli,'--project',root,...extra],stderr:'pipe'});
  const client=new Client({name:'gateway-test',version:'1.0.0'});
  await client.connect(transport);
  return client;
}
test('real stdio MCP protocol: five engine discovery, read-only default, schema guards, authoring opt-in', {timeout:30000},async t=>{
  const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'synora-mcp-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  for(const e of engines) fs.mkdirSync(path.join(root,e));
  const reader=await connect(root);
  try{
    const {tools}=await reader.listTools();
    for(const e of engines)assert.ok(tools.some(x=>x.name.startsWith(e+'_')),e);
    assert.ok(tools.every(x=>x.annotations.readOnlyHint));
    assert.ok(!tools.some(x=>/_(write|save|create)_/.test(x.name)));
    const list=tools.find(x=>x.name==='master_list_workflows');
    const res=await reader.callTool({name:list.name,arguments:{}});
    assert.ok(!res.isError);
    assert.equal((await reader.callTool({name:list.name,arguments:{unexpected:'value'}})).isError,true);
    assert.equal((await reader.callTool({name:'master_save_workflow',arguments:{}})).isError,true);
  }finally{await reader.close()}
  const writer=await connect(root,['--allow-write']);
  try{
    const {tools}=await writer.listTools();
    for(const e of engines)assert.ok(tools.some(x=>x.name.startsWith(e+'_')&&!x.annotations.readOnlyHint),e);
    const name='master_save_workflow',args={file:'fixture.yml',text:'name: Fixture\nsteps:\n  - id: read\n    tool: set\n    with:\n      vars:\n        sample: hello\n'};
    const res=await writer.callTool({name,arguments:args});
    assert.ok(!res.isError,JSON.stringify(res));
    assert.equal(JSON.parse(res.content[0].text).saved,true);
    assert.equal(fs.existsSync(path.join(root,'master','scenarios','fixture.yml')),true);
    assert.equal((await writer.callTool({name,arguments:args})).isError,true);
    assert.equal((await writer.callTool({name,arguments:{...args,file:'../escape.yml'}})).isError,true);
  }finally{await writer.close()}
  const single=await connect(path.join(root,'db'),['--tool','db']);
  try{assert.ok((await single.listTools()).tools.every(x=>x.name.startsWith('db_')))}finally{await single.close()}
});

test('combined gateway rejects cross-engine symlink aliases',async t=>{
  const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'synora-mcp-alias-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  for(const e of engines.filter(x=>x!=='api'))fs.mkdirSync(path.join(root,e));
  fs.symlinkSync(path.join(root,'web'),path.join(root,'api'));
  await assert.rejects(createGateway({project:root}),/must not escape/);
});
