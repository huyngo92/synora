import {MobileProvider,assertReviewedProvider,assertProviderTarget,resolveProviderDataset,providerState} from './provider';
import {loadProjectPlugin} from './commands/plugin';
import fs from 'node:fs';
import path from 'node:path';
import {FLOWS,ROOT,yamlPath,suitePath,isSuitePath,suiteRelativePath} from './paths';
import {loadSuite,validateGraph,resolveSuiteFlow,loadCatalog} from './schema/load';
import {profile,profiles,environment} from './data/resolve';
import {runFlow} from './engine/run';
import {runSuite,prepareSuite,suiteSelection} from './engine/suite';
import {businessData,valuesForDataset,migrateLegacyDatasets} from './data/datasets';
import {prepare} from './engine/prepare';
import {vars} from './schema/model';
import {checkAppiumReady} from './engine/device-gate';
import {deviceDoctor} from './engine/device-doctor';
import {AppiumServerError,withAppiumServers} from './platform/appium-server';
import {Cancelled} from './engine/errors';
import {readAiDraft,approveAiDraft} from './mcp/review';
function parseArgs(args:string[]){
  const command=args.shift()??'help';let file:string|undefined;const options:Record<string,string>={};
  while(args.length){const a=args.shift()!;if(a.startsWith('--')){
    if(!['--device','--env','--dataset','--data','--port','--digest','--request','--policy','--model','--planner','--case-evidence','--cases','--user'].includes(a)||!args.length)throw new Error('Invalid option');
    options[a.slice(2)]=args.shift()!;
  }else if(file)throw new Error('Unexpected positional argument');else file=a;}
  return {command,file,options};
}
function target(input?:string,forceSuite=false){
  if(!input)throw new Error('Missing YAML path');
  const normalized=input.replace(/\\/g,'/').replace(/^flows\//,'');
  return forceSuite||normalized.startsWith('suites/')||isSuitePath(normalized)?suitePath(normalized):yamlPath(FLOWS,normalized);
}
function exit(status:string){return status==='passed'?0:status==='failed'?1:status==='cancelled'?130:2;}
export async function runMobileCli(args:string[],provider?:MobileProvider){
  assertReviewedProvider(provider);
  const {command,file,options}=parseArgs([...args]);
  if(provider&&!['validate','run','suite','studio','help'].includes(command))throw new Error('Provider unavailable in AI, recorder or administrative CLI modes');
  if(provider&&process.env.SYNORA_MOBILE_PLUGIN)throw new Error('Do not combine provider and global plugin');
  if(process.env.SYNORA_MOBILE_PLUGIN){
    if(!['validate','run','suite','studio'].includes(command))throw new Error('Project plugins are available only for explicit human-run validation/execution and Studio');
    loadProjectPlugin(process.env.SYNORA_MOBILE_PLUGIN);
  }
  if(command==='help'){console.log('synora-mobile [--project <dir>] [--plugin <file.cjs>] doctor | device-gate <flow> --device <profile> --env <name> | validate <flow/suite> | run <flow> --device <profile> [--env <name>] [--case-evidence on|off] | suite <suite> [--dataset <name>] [--case-evidence on|off] [--cases id1,id2] [--user user-id] | author-ai <file> --device <profile> --env synthetic --policy <reviewed.yml> --request <synthetic intent> [--planner stable|guided|semantic] | review-ai <file> | approve-ai <file> --digest <digest> | migrate-datasets | allure <runId> | studio | record | mcp');return 0;}
  if(command==='migrate-datasets'){if(file||Object.keys(options).length)throw new Error('Expected migrate-datasets without arguments');const result=migrateLegacyDatasets();console.log('Dataset migration: '+result.created+' environment files created, '+result.existing+' existing files kept; legacy catalog preserved.');return 0;}
  if(command==='allure'){if(!file||Object.keys(options).length)throw new Error('Expected allure <runId>');const {generateAllure}=await import('./reports/allure');try{console.log('Allure 3: '+await generateAllure(file,true));return 0;}catch{console.error('Allure 3 unavailable. Check local Node >=22.18.0 and workspace dependencies. Existing reports are unchanged.');return 2;}}
  if(command==='doctor'){
    console.log('Node '+process.version+'; root '+ROOT);
    deviceDoctor();
    for(const file of ['devices.local.yml','environments.local.yml'])console.log(file+': '+(fs.existsSync(path.join(ROOT,'configs',file))?'present':'missing; copy example before use'));
    for(const [name,p] of Object.entries(profiles()))console.log(name+' '+p.platform+' '+(p.udid.startsWith('REPLACE_')||p.appId.startsWith('REPLACE_')?'unconfigured':'configured'));
    console.log('Discovery only; run device-gate and verify the approved device, app and account before opening a session.');
    return 0;
  }
  if(command==='studio'||command==='record'){const {startServer}=await import('../tools/src/server');startServer(options.port===undefined?undefined:Number(options.port),{provider});return undefined;}
  if(command==='mcp'){await import('./mcp/server').then(m=>m.startMcp());return undefined;}
  if(command==='author-ai'){
    const {author,validatePolicy,validateCatalog}=await import('./ai/author');
    const {localPlanner}=await import('./ai/ollama');
    const {readYaml}=await import('./schema/load');
    const {RecorderSession}=await import('./recorder/session');
    if(!file||!options.device||options.env!=='synthetic'||!options.policy||!options.request)throw new Error('Missing synthetic authoring arguments');
    if(Object.keys(options).some(k=>!['device','env','policy','request','model','planner'].includes(k)))throw new Error('Unsupported authoring option');
    const variant=options.planner??'stable';
    if(variant!=='stable'&&variant!=='guided'&&variant!=='semantic')throw new Error('Unsupported authoring planner');
    const selected=profile(options.device);
    if(!selected.allowAiAutomation||!selected.allowEvidence||!selected.allowAiEvidence)throw new Error('AI authoring consent required');
    const docs=readYaml(path.resolve(options.policy));if(docs.length!==1)throw new Error('Expected one reviewed policy document');
    const policy=validatePolicy(docs[0]),catalog=validateCatalog(policy,loadCatalog(),selected);
    const controller=new AbortController(),cancel=()=>controller.abort();
    process.once('SIGINT',cancel);process.once('SIGTERM',cancel);
    try{
      const result=await author({request:options.request,policy,planner:localPlanner(options.model,11434,variant),routing:variant!=='stable'?'goal-reachable':'adaptive',file,signal:controller.signal,
        open:async signal=>{
          const session=await RecorderSession.open(selected,catalog,environment('synthetic'));
          const abort=()=>session.cancelPending();signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
          return {inspect:()=>session.inspectForAi(),action:s=>session.action(s,true),draft:async m=>session.draft(m),close:async()=>{signal.removeEventListener('abort',abort);await session.close();}};
        }});
      console.log(JSON.stringify(result));return 0;
    }finally{process.removeListener('SIGINT',cancel);process.removeListener('SIGTERM',cancel);}
  }
  if(command==='review-ai'){if(!file)throw new Error('Missing staged filename');const r=readAiDraft(file);console.log(r.yaml+'\nApproval digest: '+r.digest);return 0;}
  if(command==='approve-ai'){if(!file||!options.digest)throw new Error('Missing reviewed filename or digest');console.log('Published '+approveAiDraft(file,options.digest));return 0;}
  const resolved=target(file,command==='suite');const selectedCaseIds=options.cases?.split(',');if((selectedCaseIds||options.user)&&!isSuitePath(resolved))throw new Error('Case selection requires a suite');const catalog=loadCatalog();
  const dataPath=options.data?path.resolve(options.data):undefined;
  const dataFile=dataPath===path.join(ROOT,'data','legacy-synthetic.example.json')&&!fs.existsSync(dataPath)?path.join(ROOT,'data','synthetic','legacy-synthetic.example.json'):dataPath;
  const data=dataFile?vars.parse(JSON.parse(fs.readFileSync(dataFile,'utf8'))):{};
  const flowValues=()=>{if(provider&&Object.keys(data).length)throw new Error('Provider runtime overrides denied');const base=environment(options.env);return options.dataset?{...(provider&&providerState(provider)?.resolveDataset?{...base,...businessData(base,resolveProviderDataset(provider,options.env,options.dataset))}:valuesForDataset(options.env,options.dataset)),...businessData(base,data)}:{...base,...data};};
  if(command==='device-gate'){
    if(!options.device||!options.env)throw new Error('Device gate requires device and environment');
    const selected=profile(options.device);
    prepare(resolved,selected,flowValues(),catalog);
    await checkAppiumReady(selected);
    console.log('Device configuration and Appium readiness valid; no session opened');return 0;
  }
  if(command==='validate'){
    if(isSuitePath(resolved)){
      const suite=loadSuite(resolved,provider);for(const group of suite.groups)for(const entry of group.flows)validateGraph(resolveSuiteFlow(resolved,entry.file),[],{steps:0},provider);
      if(suite.lifecycle)for(const hook of [suite.lifecycle.setup,suite.lifecycle.teardown])validateGraph(resolveSuiteFlow(resolved,hook.file),[],{steps:0},provider);
      suiteSelection(suite,{device:options.device,env:options.env,dataset:options.dataset});
      if(options.device||options.env||options.dataset||options.data||selectedCaseIds||options.user)prepareSuite(resolved,{provider,selectedCaseIds,selectedUser:options.user,device:options.device,env:options.env,dataset:options.dataset,data});
    }else{
      validateGraph(resolved,[],{steps:0},provider);
      if(options.device){const selected=profile(options.device);assertProviderTarget(provider,options.device,selected,options.env);prepare(resolved,selected,flowValues(),catalog,true,provider);}
    }
    console.log('Valid: '+(isSuitePath(resolved)?suiteRelativePath(resolved):path.relative(FLOWS,resolved)));return 0;
  }
  if(options['case-evidence']&&!['on','off'].includes(options['case-evidence']))throw new Error('Invalid case evidence option');
  const caseEvidence=options['case-evidence']!=='off';
  const controller=new AbortController();const cancel=()=>controller.abort();process.once('SIGINT',cancel);process.once('SIGTERM',cancel);
  try{
    if(command==='run'){
      if(!options.device)throw new Error('Required --device <profile>');
      const selected=profile(options.device),values=flowValues();
      assertProviderTarget(provider,options.device,selected,options.env);const prepared=prepare(resolved,selected,values,catalog,true,provider);
      const result=await withAppiumServers([selected],()=>runFlow({provider,caseEvidence,file:resolved,device:options.device,profile:selected,values,environment:options.env,dataset:options.dataset,catalog,prepared,signal:controller.signal,onEvent:console.log}),controller.signal,{onEvent:console.log});
      console.log(JSON.stringify(result,null,2));return exit(result.status);
    }
    if(command==='suite'){
      const result=await runSuite(resolved,{provider,caseEvidence,selectedCaseIds,selectedUser:options.user,device:options.device,env:options.env,dataset:options.dataset,data,signal:controller.signal,onEvent:console.log,
        withServers:(profiles,run)=>withAppiumServers(profiles,run,controller.signal,{onEvent:console.log})});
      console.log(JSON.stringify(result,null,2));return exit(result.status);
    }
    throw new Error('Unknown command');
  }finally{process.removeListener('SIGINT',cancel);process.removeListener('SIGTERM',cancel);}
}
if(require.main===module)runMobileCli(process.argv.slice(2)).then(code=>{if(code!==undefined)process.exitCode=code;}).catch(error=>{
  if(error instanceof Cancelled){console.error('Run cancelled');process.exitCode=130;return;}
  console.error(error instanceof AppiumServerError?error.message:'Command failed: invalid arguments/configuration or infrastructure error. Run validate/doctor and inspect local profiles.');process.exitCode=2;
});
