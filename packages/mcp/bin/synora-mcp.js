#!/usr/bin/env node
import {parseArgs} from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {serve} from '../src/server.js';
try {
  const {values}=parseArgs({options:{project:{type:'string'},tool:{type:'string'},'allow-write':{type:'boolean'},'test-record':{type:'boolean'},policy:{type:'string'},mode:{type:'string'},'init-policy':{type:'boolean'},help:{type:'boolean',short:'h'}},strict:true});
  if(values.help){process.stdout.write('Usage: synora-mcp --project <directory> [--tool api|web|db|master|mobile] [--mode planned | --mode approved --policy /absolute/synora.ai.local.json | --mode full-access --policy /absolute/synora.ai.local.json | --allow-write | --test-record --policy /absolute/synora.ai.local.json | --init-policy --policy /absolute/synora.ai.local.json]\n');}
  else if(values['init-policy']) {
    if(values['allow-write']||values['test-record']||(values.mode&&!['approved','full-access','full'].includes(values.mode))||values.tool||typeof process.getuid!=='function'||!values.project||!values.policy||!path.isAbsolute(values.policy)||!values.policy.endsWith('.local.json')||fs.realpathSync(path.dirname(values.policy))!==path.dirname(values.policy))throw Error('Invalid policy destination');
    const root=fs.realpathSync(path.resolve(values.project));
    if(!fs.statSync(root).isDirectory()||root===path.parse(root).root)throw Error('Invalid project');
    const full=['full-access','full'].includes(values.mode);
    const base={version:1,projectRoot:root,environment:'synthetic',approvedTestEnvironment:false,engines:Object.fromEntries(['api','web','db','mobile','master'].map(e=>[e,{enabled:false,...(full?{aiToken:randomBytes(32).toString('hex')}: {})}]))};
    fs.writeFileSync(values.policy,JSON.stringify({...base,...(full?{fullAccessApproved:false,allConfiguredTargetsAreTest:false,maxRuns:20}:{maxTrials:10,proofTtlSeconds:300})},null,2)+'\n',{flag:'wx',mode:0o600});
    process.stdout.write('Disabled AI control policy created. Review and enable approved test targets manually.\n');
  }
  else {
    if(!values.project)throw Error('project required');
    await serve({project:values.project,tool:values.tool,allowWrite:values['allow-write']===true,testRecord:values['test-record']===true,policyFile:values.policy,mode:values.mode});
  }
} catch {
  process.stderr.write('Synora MCP startup failed. Check the explicit project path, engine directories and installed adapters.\n');
  process.exitCode=1;
}
