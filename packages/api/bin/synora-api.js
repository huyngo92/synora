#!/usr/bin/env node
'use strict';
const path=require('node:path'),fs=require('node:fs'),{spawnSync}=require('node:child_process');
const [, , cmd='studio',...opts]=process.argv;
function arg(name,def){const i=opts.indexOf(name);return i<0?def:opts[i+1]}
try{
  if(!['studio','doctor','--help','help'].includes(cmd))throw Error('Use studio or doctor');
  if(cmd==='--help'||cmd==='help'){console.log('synora-api studio --project <directory> --port 7733\nsynora-api doctor --project <directory>');process.exit(0)}
  const project=fs.realpathSync(path.resolve(arg('--project',process.cwd())));
  if(cmd==='doctor'){
    const result=spawnSync('bru',['--version'],{timeout:15000,encoding:'utf8'});
    const cols=require('../src/model').listCollections(project);
    console.log(JSON.stringify({node:process.version,bruno:result.status===0?result.stdout.trim():'Unavailable',collections:cols.length},null,2));process.exitCode=result.status===0?0:1;
  }else{
    const port=Number(arg('--port',7733));if(!Number.isInteger(port)||port<1||port>65535)throw Error('Invalid port');
    require('../src/server').makeServer({project}).app.listen(port,'127.0.0.1',()=>console.log('Synora API Studio: http://127.0.0.1:'+port));
  }
}catch(e){console.error('Synora API: '+e.message);process.exitCode=1}
