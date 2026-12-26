#!/usr/bin/env node
'use strict';
const path=require('node:path');
const {studioArgs}=require('@synora-test/core/studio-project');
try {
  const resolved=studioArgs('mobile',path.resolve(__dirname,'..'),process.argv.slice(2));
  if(resolved.help){console.log(resolved.text);process.exit(0);}
  if(resolved.defaulted)console.log('Synora mobile local workspace: '+resolved.project);
  process.argv=[process.execPath,path.resolve(__dirname,'../bin/synora-mobile.js'),'studio',...resolved.args];
  require('../bin/synora-mobile.js');
}catch(e){console.error(e.message);process.exitCode=2;}
