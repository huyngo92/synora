#!/usr/bin/env node
'use strict';
const path=require('node:path'),fs=require('node:fs'),{spawnSync}=require('node:child_process');
const M=require('../src/model'),R=require('../src/report'),{loadExtension,writeExcel}=require('../src/local-extension');
const {runCollection,discoverCollections}=require('../src/run');
const {readBranding}=require('@synora-test/core/config'),allure=require('@synora-test/core/allure');
const [, , cmd='studio',...opts]=process.argv;
const usage='synora-api studio --project <directory> --port 7733 [--local-extension <absolute.cjs>]\nsynora-api doctor --project <directory>\nsynora-api list --project <directory>\nsynora-api run --project <directory> --collection-id <id> --environment <name> [--task-filter <path>] [--data-file <path>] [--iteration-count <n>] [--parallel <true|false>] [--local-extension <absolute.cjs>]';
function parse(allowed){
  const out={};for(let i=0;i<opts.length;i+=2){const k=opts[i],v=opts[i+1];if(!allowed.includes(k)||Object.hasOwn(out,k)||v===undefined||v.startsWith('--'))throw Error('Invalid or duplicate option');out[k]=v;}return out;
}
async function main(){
  if(cmd==='--help'||cmd==='help'){console.log(usage);return;}
  const common=['--project'],allowed={studio:[...common,'--port','--max-parallel','--local-extension'],doctor:common,list:common,run:[...common,'--collection-id','--environment','--task-filter','--data-file','--iteration-count','--parallel','--local-extension']}[cmd];
  if(!allowed)throw Error('Use studio, doctor, list or run');
  const a=parse(allowed);const project=fs.realpathSync(path.resolve(a['--project']||process.cwd()));
  if(process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0'||readBranding(project).insecureTLS)throw Error('TLS verification must remain enabled; configure the trusted CA instead');
  if(cmd==='doctor'){
    const result=spawnSync('bru',['--version'],{timeout:15000,encoding:'utf8'});
    console.log(JSON.stringify({node:process.version,bruno:result.status===0?result.stdout.trim():'Unavailable',collections:M.listCollections(project).length},null,2));process.exitCode=result.status===0?0:1;return;
  }
  if(cmd==='list'){console.log(JSON.stringify(discoverCollections(project),null,2));return;}
  const extension=loadExtension(a['--local-extension']);
  if(cmd==='studio'){
    const port=Number(a['--port']??7733),maxParallel=Number(a['--max-parallel']??5);
    if(!Number.isInteger(port)||port<1||port>65535||!Number.isInteger(maxParallel)||maxParallel<1||maxParallel>16)throw Error('Invalid port or concurrency');
    require('../src/server').makeServer({project,maxParallel,reportAdapter:extension}).app.listen(port,'127.0.0.1',()=>console.log('Synora API Studio: http://127.0.0.1:'+port));return;
  }
  const input={project,collectionId:a['--collection-id'],environment:a['--environment']??'',insecure:false};
  if(a['--task-filter']!==undefined)input.taskFilter=a['--task-filter'];
  if(a['--data-file']!==undefined)input.dataFilePath=a['--data-file'];
  if(a['--iteration-count']!==undefined)input.iterationCount=Number(a['--iteration-count']);
  if(a['--parallel']!==undefined){if(!['true','false'].includes(a['--parallel']))throw Error('Parallel must be true or false');input.parallel=a['--parallel']==='true';}
  const result=await runCollection(input);
  const results=path.join(project,'test-results');if(!fs.existsSync(results))fs.mkdirSync(results,{mode:0o700});M.safe(project,results,'dir');
  const direct=path.join(results,'direct');if(!fs.existsSync(direct))fs.mkdirSync(direct,{mode:0o700});M.safe(results,direct,'dir');
  const dir=path.join(direct,result.runId);fs.mkdirSync(dir,{mode:0o700});
  fs.writeFileSync(path.join(dir,'run.json'),JSON.stringify(result,null,2),{mode:0o600,flag:'wx'});
  let excelFormat;
  if(result.data){
    fs.writeFileSync(path.join(dir,'report.json'),JSON.stringify(result.data),{mode:0o600,flag:'wx'});
    fs.writeFileSync(path.join(dir,'report.html'),R.html(result.data,readBranding(project)),{mode:0o600,flag:'wx'});
    excelFormat=await writeExcel(path.join(dir,'report.xlsx'),result.data,extension,{engine:'api',version:1,runId:result.runId});
    allure.writeAllure(dir,result.runId,'api',R.cases(result.data,result),{label:'API collection',runner:'Bruno',environment:result.data.environment||'Default'});
  }
  console.log(JSON.stringify({runId:result.runId,status:result.status,pass:result.pass,exitCode:result.exitCode,reportDir:path.relative(project,dir),excelFormat},null,2));
  process.exitCode=result.pass?0:1;
}
main().catch(e=>{console.error('Synora API: '+e.message);process.exitCode=1});
