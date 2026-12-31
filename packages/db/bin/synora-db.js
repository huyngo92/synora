#!/usr/bin/env node
'use strict';
const path=require('node:path');
const db=require('../src');
function help(){
 console.log('synora-db doctor --project .');
 console.log('synora-db studio --project . --port 7735');
 console.log('synora-db run --project . --suite demo.yml [--scripts script.sql]');
 console.log('Owner-local reviewed mode (explicit, no fallback):');
 console.log('synora-db plan --project <dir> --suite <id.yml> --scope <owner-local.json> [--provider <module> --provider-key <key>]');
 console.log('synora-db run|studio --project <dir> --suite <id.yml> --scope <owner-local.json> --approval <digest> [--provider <module> --provider-key <key>]');
}
function parse(argv){
 const [command,...args]=argv;
 if(!command||['--help','-h','help'].includes(command)||args.includes('--help')||args.includes('-h'))return {command:'help'};
 if(!['doctor','studio','run','plan'].includes(command))throw Error('Unknown database command');
 const allowed={doctor:['--project'],plan:['--project','--suite','--scope','--provider','--provider-key'],run:['--project','--suite','--scripts','--scope','--provider','--provider-key','--approval'],studio:['--project','--port','--suite','--scope','--provider','--provider-key','--approval']}[command];
 const opts=Object.create(null);
 for(let i=0;i<args.length;i+=2){
  if(!allowed.includes(args[i])||Object.hasOwn(opts,args[i])||typeof args[i+1]!=='string'||!args[i+1]||args[i+1].startsWith('--'))throw Error('Invalid database arguments');
  opts[args[i]]=args[i+1];
 }
 const reviewed=command==='plan'||['--scope','--provider','--provider-key','--approval'].some(k=>Object.hasOwn(opts,k))||command==='studio'&&Object.hasOwn(opts,'--suite');
 if(reviewed){
  if(!opts['--project']||!opts['--suite']||!opts['--scope']||opts['--scripts']!==undefined||command!=='plan'&&!/^[a-f0-9]{64}$/.test(opts['--approval']??'')||
     (opts['--provider']===undefined)!==(opts['--provider-key']===undefined))throw Error('Incomplete reviewed scope or approval');
 }
 if(command==='run'&&!opts['--suite'])throw Error('Explicit suite required');
 let port=7735;if(opts['--port']!==undefined){port=Number(opts['--port']);if(!/^\d+$/.test(opts['--port'])||!Number.isInteger(port)||port<1024||port>65535)throw Error('Invalid port');}
 return {command,project:path.resolve(opts['--project']??'.'),opts,reviewed,port};
}
async function main(argv){
 try{
  const {command,project,opts,reviewed,port}=parse(argv);
  if(command==='help'){help();return 0;}
  if(command==='doctor'){
   const c=db.config(project);console.log('Connections: '+Object.keys(c.connections).length+'; suites: '+db.suites(project).length+' (offline check only)');
   for(const [alias,d] of Object.entries(c.connections))console.log(alias+': '+d.driver+' · env '+(Object.values(d.env).every(v=>!!process.env[v])?'configured':'missing'));
   return 0;
  }
  if(reviewed){
   const review={project,suite:opts['--suite'],scope:db.readReviewScope(path.resolve(opts['--scope'])),
    ...(opts['--provider']?{providerFile:path.resolve(opts['--provider']),providerKey:opts['--provider-key']}:{})};
   if(command==='plan'){
    const p=await db.planReviewedSuite(review);
    console.log(JSON.stringify({engine:'db',mode:p.providerMode,version:p.version,environment:p.environment,selected:p.scriptIds.length,writeCount:p.writeScripts.length,digest:p.digest,offlineOnly:true}));
    return 0;
   }
   const reviewedSession=await db.createReviewedSession({...review,approval:{version:1,digest:opts['--approval']}});
   const runtime=db.studio(project,{reviewedSession});
   if(command==='studio'){
    const server=runtime.app.listen(port,'127.0.0.1',()=>console.log('Reviewed Database Studio: http://127.0.0.1:'+port));
    server.once('error',()=>{console.error('Database Studio could not bind the selected port');process.exitCode=1;});
    return 0;
   }
   const entry=runtime.submit({suiteId:reviewedSession.suiteId,scriptIds:[...reviewedSession.scriptIds]});
   const stop=()=>{if(!runtime.store.cancelQueued(entry)){entry.status.cancelled=true;entry.controller?.abort();entry.resume?.();}};
   process.once('SIGINT',stop);process.once('SIGTERM',stop);
   try{while(!entry._finished)await new Promise(r=>setTimeout(r,25));}
   finally{process.removeListener('SIGINT',stop);process.removeListener('SIGTERM',stop);}
   const s=entry.status,r=s.scriptResults??[];
   console.log(JSON.stringify({engine:'db',mode:'reviewed',runId:s.id,selected:s.selectedCount,executed:r.filter(v=>v.transactionStatus!=='NOT_STARTED').length,passed:r.filter(v=>v.status==='PASS').length,transactions:r.map(v=>v.transactionStatus),postCommitFailure:r.some(v=>v.status==='FAIL'&&v.transactionStatus==='COMMITTED'),ok:s.exitCode===0,reportHtmlFile:s.reportHtmlFile,reportExcelFile:s.reportExcelFile,allureReportPath:s.allureReportPath}));
   return s.exitCode===0?0:1;
  }
  if(command==='studio'){
   const server=db.studio(project).app.listen(port,'127.0.0.1',()=>console.log('Database Studio: http://127.0.0.1:'+port));
   server.once('error',()=>{console.error('Database Studio could not bind the selected port');process.exitCode=1;});return 0;
  }
  const suite=db.suite(project,opts['--suite']),scriptIds=opts['--scripts']===undefined?undefined:opts['--scripts'].split(',');
  if(scriptIds?.some(x=>!x)||!db.selection(suite,scriptIds).length)throw Error('No script selected');
  const selected=db.selection(suite,scriptIds),results=await db.runSuite(project,suite,{scriptIds,onResult:x=>console.log(x.status+' '+x.name+' '+x.durationMs+' ms')});
  return results.length!==selected.length||results.some(x=>x.status!=='PASS')?1:0;
 }catch{console.error('Database command refused. Check explicit project, reviewed scope, approval, provider registration, and driver installation.');return 1;}
}
if(require.main===module)main(process.argv.slice(2)).then(code=>{if(code)process.exitCode=code;});
module.exports={main,parse};
