#!/usr/bin/env node
'use strict';
const path=require('node:path');
const {studioArgs}=require('@synora-test/core/studio-project');
try {
  const input=process.argv.slice(2);
  if(input.some(x=>['--suite','--scope','--provider','--provider-key','--approval'].includes(x))&&!input.some(x=>x==='--project'||x.startsWith('--project=')))throw Error('Reviewed Studio requires an explicit project');
  const resolved=studioArgs('db',path.resolve(__dirname,'..'),input);
  if(resolved.help){console.log(resolved.text);process.exit(0);}
  if(resolved.defaulted)console.log('Synora db local workspace: '+resolved.project);
  process.argv=[process.execPath,path.resolve(__dirname,'../bin/synora-db.js'),'studio',...resolved.args];
  require('../bin/synora-db.js').main(process.argv.slice(2)).then(code=>{if(code)process.exitCode=code;});
}catch(e){console.error(e.message);process.exitCode=2;}
