import {PACKAGE_ROOT} from '../../src/paths';
import {studioAssets} from '../../src/studio-assets';
import {registerWirelessAdb} from './wireless-adb-routes';
import express,{Request,Response,NextFunction} from 'express';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {z} from 'zod/v3';
import {FLOWS,SUITES,LEGACY_SUITES,ROOT,RESULTS,yamlPath,suitePath,suiteRelativePath,SMOKE_SUITE_ALIAS,SMOKE_SUITE_PATH} from '../../src/paths';
import {MobileProvider,assertReviewedProvider,assertProviderTarget,discoverProviderAccounts,providerState,resolveProviderDataset,profileBinding} from '../../src/provider';
import {engineProvenance} from '../../src/reports/report';
import {loadFlow,loadSuite,loadCatalog,validateGraph,validateDraft} from '../../src/schema/load';
import {DataContext,environment,environments,profile,profiles} from '../../src/data/resolve';
import {checkAppiumReady} from '../../src/engine/device-gate';
import {runFlow,RunOptions} from '../../src/engine/run';
import {prepare} from '../../src/engine/prepare';
import {cachedDiagnostics,diagnoseProfile,cachedDeviceInfo,labDeviceInfo,cachedUnconfigured,discoverUnconfigured,discoverCandidates,unconfigured} from '../../src/engine/studio-device';
import {enrollDevice,EnrollmentError} from '../../src/engine/lab-enrollment';
import {AppiumServerError,StudioServerPool} from '../../src/platform/appium-server';
import {runSuite,prepareSuite,suiteSelection,suiteProgressPlan,suiteCaseDescriptors,SuiteCaseDescriptor} from '../../src/engine/suite';
import {ProgressTracker,ProgressPlan,ProgressEvent,createProgressPlan,progressResult,terminalProgress,now} from '../../src/engine/progress';
import {datasetMetadata,datasetValues,businessData,valuesForDataset} from '../../src/data/datasets';
import {DebugGate} from '../../src/engine/debug';
import {Status,Report,Summary} from '../../src/reports/report';
import {renderMobileReport} from '../../src/reports/html-report';
import {renderMobilePdf} from '../../src/reports/pdf-report';
import {allureLink,generateAllure} from '../../src/reports/allure';
import {suiteOwnership,HistoryCandidate,historyScope} from '../../src/reports/history';
import {discoverSuiteAccounts,AccountDiscovery,AccountDependencies} from '../../src/auth/user-catalog';
import {vars,Profile,selectionId,selectedSuiteCaseIds,selectedUserId} from '../../src/schema/model';
import {LabReservations,LabClaim,claimsConflict} from '../../src/engine/lab-reservations';
import {isDeviceLeased,effectiveDriverPorts,leaseKeys,physicalDeviceKey,appiumEndpoint,inspectDeviceLease,reclaimStaleLease,LeaseRecoveryError,acquire,Lease} from '../../src/session/lease';
import {sessionLogLines} from '../../src/platform/appium-log';
import {PreviewPool,PreviewCapture} from '../../src/platform/device-preview';
import {RecorderSession} from '../../src/recorder/session';
import {isPublicFlowId,isPublicFlowPathPart,readFlowSource} from './flow-source';
import {updateSuiteOwners} from './suite-owner';
import {suiteOwners,suiteOwnerList} from '../../src/schema/model';
import {hasRegisteredHelpers} from '../../src/commands/registry';
import {projectPluginLoaded} from '../../src/commands/plugin';
const masterDataSchema=z.object({SYNTHETIC_FIXTURE_ID:z.string().regex(/^fixture-[A-Za-z0-9]{1,32}$/)}).strict();
const input=z.object({flow:z.string().optional(),suite:z.string().optional(),device:z.string().optional(),devices:z.array(z.string().min(1).max(200)).min(1).max(64).optional(),env:selectionId.optional(),dataset:selectionId.optional(),data:vars.optional(),masterData:masterDataSchema.optional(),debug:z.boolean().default(false),caseEvidence:z.boolean().optional(),selectedCaseIds:selectedSuiteCaseIds.optional(),selectedUser:selectedUserId.optional()}).strict().refine(v=>Boolean(v.flow)!==Boolean(v.suite),'Specify exactly one flow or suite');
// Full Access uses separately scoped native execution. Credentials/data/evidence
// overrides remain absent; the gateway sets the exact operator environment.
const aiFullInput=z.object({flow:z.string().min(1).max(240).optional(),suite:z.string().min(1).max(240).optional(),device:z.string().min(1).max(200).optional(),devices:z.array(z.string().min(1).max(200)).min(1).max(8).optional(),env:selectionId,selectedCaseIds:selectedSuiteCaseIds.optional()}).strict().refine(v=>Boolean(v.flow)!==Boolean(v.suite),'Specify exactly one published flow or suite').refine(v=>Boolean(v.device)!==Boolean(v.devices),'Specify exactly one device or matrix');
type RunInput=z.infer<typeof input>;
type Run={id:string;aiFull?:boolean;aiFullScope?:string;aiFullCheck?:()=>boolean;flowFingerprint?:string;suiteFingerprint?:string;accountScope?:{role:string;core:string};claim:LabClaim;selected:Map<string,Profile>;status:Status;startedAt:string;input:RunInput;lines:string[];listeners:Set<Response>;abort:AbortController;debug:DebugGate;progress:ProgressTracker;progressTimer?:ReturnType<typeof setTimeout>;reportHtmlPath?:string;summary?:unknown};
const terminal=(s:Status)=>!['queued','running'].includes(s);
const reportId=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const reportFiles=new Set(['report.html','summary.json','junit.xml']);
const reportStatuses=new Set<Status>(['queued','running','passed','failed','error','cancelled']);
function reportPath(id:string,file:string){
  if(!reportId.test(id)||!reportFiles.has(file))throw new Error('Invalid report path');
  const dir=path.join(RESULTS,id),target=path.join(dir,file);
  // lstat denies symlinks even when the target is inside the report root.
  if(!fs.lstatSync(RESULTS).isDirectory()||!fs.lstatSync(dir).isDirectory()||!fs.lstatSync(target).isFile())throw new Error('Invalid report path');
  return target;
}
export function createApp(deps:{provider?:MobileProvider;open?:typeof RecorderSession.open;run?:typeof runFlow;profile?:typeof profile;profiles?:typeof profiles;environment?:typeof environment;environments?:typeof environments;dataset?:typeof datasetValues;accountCatalog?:AccountDependencies['catalog'];datasetMetadata?:typeof datasetMetadata;ready?:typeof checkAppiumReady;diagnose?:typeof diagnoseProfile;pool?:StudioServerPool;capturePreview?:PreviewCapture;deviceInfo?:typeof labDeviceInfo;discoverDevices?:typeof discoverUnconfigured;discoverCandidates?:typeof discoverCandidates;enrollDevice?:typeof enrollDevice;leased?:typeof isDeviceLeased;leaseState?:typeof inspectDeviceLease;recoverLease?:typeof reclaimStaleLease;acquireViewerLease?:(p:Profile)=>Lease}={}){
  const provider=deps.provider;assertReviewedProvider(provider);
  if(provider&&projectPluginLoaded())throw new Error('Do not combine provider and global plugin');
  const isLeased=deps.leased??isDeviceLeased;
  const leaseState=deps.leaseState??(deps.leased?((p:Profile)=>isLeased(p)?'unknown' as const:'idle' as const):inspectDeviceLease);
  const getProfile=deps.profile??profile,getEnvironment=deps.environment??environment,getDataset=provider&&providerState(provider)?.resolveDataset?((env:string|undefined,id:string)=>resolveProviderDataset(provider,env,id)):deps.dataset??datasetValues;let opening=0;
  const app=express();app.enable('case sensitive routing');const runs=new Map<string,Run>();const lab=new LabReservations();let queuedRetry:ReturnType<typeof setTimeout>|undefined;
  const records=new Map<string,RecorderSession>();
  const pool=deps.pool??new StudioServerPool(),diagnostics=cachedDiagnostics(deps.diagnose);
  const managedRun=Boolean(deps.pool)||!deps.run,managedOpen=Boolean(deps.pool)||!deps.open;
  const releases=new Map<string,()=>Promise<void>>(),recordClaims=new Map<string,string>();
  type SessionState={owner:string;tag?:string;profile:Profile};
  const activeSessions=new Map<string,SessionState>(),recentSessions=new Map<string,SessionState>();
  // An inline Vysor viewer holds both scheduler and cross-process physical/port
  // leases until explicitly closed. A vanished browser MUST NOT auto-release:
  // a suspended cross-origin viewer might still be controlling the device.
  const vysorViewers=new Map<string,{token:string;claim:LabClaim;profile:Profile;lease:Lease}>();
  function sameProfile(a:Profile,b:Profile){return physicalDeviceKey(a)===physicalDeviceKey(b)&&appiumEndpoint(a).key===appiumEndpoint(b).key&&a.appId===b.appId&&JSON.stringify(effectiveDriverPorts(a))===JSON.stringify(effectiveDriverPorts(b));}
  function sessionState(device:string,owner:string,active:boolean,tag?:string,selected?:Profile){
    if(active&&selected){
      const state={owner,tag:tag&&/^[a-f0-9]{8}$/.test(tag)?tag:undefined,profile:selected};
      activeSessions.set(device,state);recentSessions.delete(device);recentSessions.set(device,state);
      if(recentSessions.size>64)recentSessions.delete(recentSessions.keys().next().value!);
    }else if(activeSessions.get(device)?.owner===owner)activeSessions.delete(device);
  }
  function attributedSession(device:string,p:Profile){
    const state=activeSessions.get(device)??recentSessions.get(device);
    return state&&sameProfile(state.profile,p)?state:undefined;
  }
  const preview=new PreviewPool(deps.capturePreview),deviceInfo=cachedDeviceInfo(deps.deviceInfo);
  const unconfiguredDevices=cachedUnconfigured(deps.discoverDevices??(deps.profiles?async()=>[]:discoverUnconfigured));
  // Use a fresh probe for a real connection, not the short-lived display cache.
  async function connectable(selected:ReturnType<typeof profile>){
    const detail=await (deps.diagnose??diagnoseProfile)(selected);
    if(detail.driver==='missing'||['offline','unauthorized','not_found','developer_mode_off','unconfigured'].includes(detail.transport))
      throw new AppiumServerError(detail.guidance.join(' ')||'Thiết bị chưa sẵn sàng. Kiểm tra kết nối và cấu hình.');
  }
  app.disable('x-powered-by');
  // Only loopback browser origins/hosts; non-browser master adapter has no Origin.
  app.use((req,res,next)=>{
    const host=req.hostname;
    const origin=req.get('origin');
    if(!['localhost','127.0.0.1','::1','[::1]'].includes(host)|| (origin&&origin!==`http://${req.get('host')}`)){res.status(403).json({error:'Local access only'});return;}
    res.setHeader('Cache-Control','no-store');res.setHeader('X-Frame-Options','DENY');res.setHeader('Content-Security-Policy',"frame-ancestors 'none'; frame-src 'self' https://app.vysor.io; object-src 'none'; base-uri 'none'");res.setHeader('X-Content-Type-Options','nosniff');
    if(!['GET','HEAD','OPTIONS'].includes(req.method)&&req.method!=='DELETE'&&!req.is('application/json')){res.status(415).json({error:'JSON required'});return;}
    next();
  });
  app.use(express.json({limit:'512kb'}));
  // Human-run private project code is an explicit local capability, never
  // available through Full Access, even when a valid operator policy exists.
  app.use('/api/ai/full',(_req,res,next)=>{if(provider||projectPluginLoaded()||hasRegisteredHelpers()){res.status(403).json({error:'AI Full Access unavailable in a project-plugin Studio'});return;}next();});
  // Private-provider Studio does not expose interactive recorder, live preview or
  // mirroring during authentication. Use the separate generic reviewed recorder.
  app.use((req,res,next)=>{if(provider&&(/^\/api\/record(?:\/|$)/i.test(req.path)||/^\/api\/lab\/[^/]+\/(?:vysor|preview|frame|log)(?:\/|$)/i.test(req.path))){res.status(403).json({error:'Interactive private-provider device viewing disabled'});return;}next();});
  app.use('/api/ai/full',require('@synora-test/core/ai-full').createAiFullGuard({engine:'mobile',projectRoot:ROOT}));
  registerWirelessAdb(app);
  require('@synora-test/studio').mountStudio(app,{project:ROOT,toolLabel:'Mobile Studio',engineLabel:'Appium'});
  app.use('/brand',express.static(studioAssets()));
  // Same shared runner route as the API, Web and Database tools.
  app.use('/synora-ui',express.static(studioAssets()));
  app.use(express.static(path.join(PACKAGE_ROOT,'tools/public')));
  app.get('/health',(_req,res)=>res.json({ok:true,engine:engineProvenance(!!provider)}));
  app.get('/api/ai/identity',(_req,res)=>res.json({engine:'mobile',projectFingerprint:createHash('sha256').update(fs.realpathSync(ROOT)).digest('hex')}));
  app.get('/api/devices',(_req,res)=>res.json(Object.entries((deps.profiles??profiles)()).map(([id,p])=>({id,platform:p.platform,configured:!p.udid.startsWith('REPLACE_')&&!p.appId.startsWith('REPLACE_'),allowEvidence:p.allowEvidence,allowLiveView:!provider&&p.allowLiveView}))));
  app.get('/api/environments',(_req,res)=>res.json(Object.keys((deps.environments??environments)())));
  app.get('/api/datasets',(_req,res,next)=>{try{res.json((deps.datasetMetadata??datasetMetadata)());}catch(e){next(e);}});
  function discover(suite:boolean,includeArchived=false){
    const result:{id:string;name:string;relativePath:string;active?:boolean;archived?:boolean;owner?:string[];cases?:SuiteCaseDescriptor[];account?:ReturnType<typeof discoverProviderAccounts>['account'];users?:ReturnType<typeof discoverProviderAccounts>['users'];lifecycle?:{setup:string;teardown:string};tags:string[];env?:string[];dataset?:string;datasets?:string[];devices?:string[];maxParallel?:number;flowDatasets?:{flow:string;dataset:string}[]}[]=[];
    const seen=new Set<string>();
    function walk(dir:string){
      let entries:fs.Dirent[];
      try{entries=fs.readdirSync(dir,{withFileTypes:true});}
      catch(error){
        // A concurrent test/author may remove a transient subdirectory during discovery.
        if((error as NodeJS.ErrnoException).code==='ENOENT'&&dir!==FLOWS)return;
        throw error;
      }
      for(const entry of entries){
        if(entry.isSymbolicLink()||(!suite&&!isPublicFlowPathPart(entry.name)))continue;
        const full=path.join(dir,entry.name);
        if(entry.isDirectory()){if(suite||full!==LEGACY_SUITES)walk(full);continue;}
        if(!/\.ya?ml$/.test(entry.name)||/\.draft\.ya?ml$/i.test(entry.name))continue;
        if(!entry.isFile())continue;
        const rel=suite?suiteRelativePath(full).replace(/^suites\/smoke\.yml$/,SMOKE_SUITE_PATH):path.relative(FLOWS,full).replace(/\\/g,'/');
        if(seen.has(rel))continue;seen.add(rel);
        // Parameterized migration blocks are callable from runFlow but not standalone scenarios.
        if(!suite&&!isPublicFlowId(rel))continue;
        try{if(!suite&&fs.lstatSync(full).nlink!==1)continue;if(suite){const s=loadSuite(full,provider);if(s.archived&&!includeArchived)continue;result.push({...(provider?discoverProviderAccounts(provider,s):discoverSuiteAccounts(s,{dataset:getDataset,catalog:deps.accountCatalog})),archived:s.archived,owner:suiteOwners(s.owner),cases:suiteCaseDescriptors(full,s),lifecycle:s.lifecycle?{setup:s.lifecycle.setup.file,teardown:s.lifecycle.teardown.file}:undefined,id:rel===SMOKE_SUITE_PATH?SMOKE_SUITE_ALIAS:rel,name:s.name,relativePath:rel,active:s.active,tags:s.tags,env:s.config.environment?[s.config.environment]:[],dataset:s.config.dataset,datasets:s.config.datasets,devices:s.config.devices,maxParallel:s.config.maxParallel,flowDatasets:s.groups.flatMap(g=>g.flows.filter(f=>f.dataset).map(f=>({flow:f.file,dataset:f.dataset!})))});}
          else{const f=loadFlow(full);result.push({id:rel,name:f.header.name,relativePath:rel,tags:f.header.tags});}}catch{/* invalid drafts do not appear in discovery */}
      }
    }if(suite){for(const root of [SUITES,LEGACY_SUITES])if(fs.existsSync(root)&&fs.lstatSync(root).isDirectory())walk(root);}else walk(FLOWS);return result;
  }
  app.get('/api/flows',(_req,res)=>res.json(discover(false)));
  app.get('/api/flows/source',(req,res,next)=>{
    try{
      const {flow}=z.object({flow:z.string().max(240)}).strict().parse(req.query);
      res.json(readFlowSource(flow));
    }catch(error){next(error);}
  });
  app.get('/api/suites',(req,res)=>res.json(discover(true,req.query.includeArchived==='true')));
  function scopedPolicy(p:any){
    const keys=['enabled','studioOrigin','environment','devices','allowAllDevices','aiToken'];
    if(!p||Object.keys(p).some(k=>!keys.includes(k))||p.enabled!==true||!selectionId.safeParse(p.environment).success||
      /(?:^|[-_.])(?:prod(?:uction)?|live)(?:$|[-_.]|\d)/i.test(p.environment)||typeof p.aiToken!=='string'||! /^[0-9a-f]{64}$/.test(p.aiToken))throw new Error('AI Full Access policy unavailable');
    const all=p.allowAllDevices===true;
    const validDevice=(id:unknown):id is string=>typeof id==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,159}$/.test(id);
    if(all?Object.hasOwn(p,'devices'):!Array.isArray(p.devices)||!p.devices.length||p.devices.length>100||!p.devices.every(validDevice)||new Set(p.devices).size!==p.devices.length||Object.hasOwn(p,'allowAllDevices')&&p.allowAllDevices!==false)throw new Error('Explicit AI Full Access device scope required');
    const allowed:Set<string>|undefined=all?undefined:new Set(p.devices);
    const fingerprint=createHash('sha256').update(JSON.stringify([p.environment,all?'all':[...allowed!].sort(),p.aiToken])).digest('hex');
    return {environment:p.environment as string,allowed,fingerprint};
  }
  function aiFullScope(req:Request){
    // Common guard authenticates the loopback request and loads the operator's
    // private engine policy. Never accept scope fields from a run body.
    return scopedPolicy((req as Request&{aiFullPolicy?:unknown}).aiFullPolicy);
  }
  const publicSuiteId=(id:string)=>id.length<=240&&id.startsWith('suites/')&&/\.ya?ml$/.test(id)&&id.split('/').every(isPublicFlowPathPart);
  function regularFullArtifact(file:string){
    const st=fs.lstatSync(file);
    if(!st.isFile()||st.nlink!==1||fs.realpathSync(file)!==file)throw new Error('Unsafe full execution artifact');
  }
  function configuredProfile(p:Profile){return !p.udid.startsWith('REPLACE_')&&!p.appId.startsWith('REPLACE_');}
  app.get('/api/ai/full/list',(req,res,next)=>{try{
    const scope=aiFullScope(req);
    getEnvironment(scope.environment);
    const devices=Object.entries((deps.profiles??profiles)()).filter(([id,p])=>configuredProfile(p)&&(!scope.allowed||scope.allowed.has(id))).map(([id,p])=>({id,platform:p.platform}));
    const eligible=new Set(devices.map(d=>d.id));
    const flows=discover(false).filter(f=>{try{regularFullArtifact(yamlPath(FLOWS,f.id));return true;}catch{return false;}}).map(f=>({id:f.id}));
    const suites=discover(true).filter(s=>{try{if(!s.active||s.archived||!s.env||s.env.length!==1||s.env[0]!==scope.environment||!publicSuiteId(s.id))return false;regularFullArtifact(suitePath(s.id));return true;}catch{return false;}})
      .map(s=>({id:s.id,environment:s.env![0],devices:s.devices?.filter(d=>eligible.has(d))??[],caseIds:s.cases?.filter(c=>c.enabled).map(c=>c.id)??[]})).filter(s=>s.devices.length&&s.caseIds.length);
    res.json({devices,environments:[scope.environment],flows,suites});
  }catch(e){next(e);}});
  app.patch('/api/suite-meta',(req,res,next)=>{
    try{
      const body=z.object({id:z.string().max(240),owner:suiteOwnerList,expectedOwner:suiteOwnerList}).strict().parse(req.body);
      const owner=updateSuiteOwners(body.id,body.owner,body.expectedOwner);
      res.json({owner});
    }catch(error){next(error);}
  });
  app.get('/api/runs',(req,res)=>{
    // One history entry per submitted suite or standalone flow. Child diagnostics
    // are maintained on disk; optionally list them separately for investigation.
    const metrics=(item:any,isSuite:boolean)=>{
      if(!item||typeof item!=='object')return undefined;
      const rows=isSuite&&Array.isArray(item.summaries)?item.summaries:item.steps;
      if(!Array.isArray(rows))return undefined;
      const steps=rows.flatMap((r:any)=>r&&reportStatuses.has(r.status)?[{status:r.status}]:[]);
      const planned=isSuite?(item.matrix?.planned??item.planned):undefined;
      return {flowId:isSuite?'suite':undefined,steps,planned:Number.isInteger(planned)&&planned>=steps.length?planned:undefined,endedAt:typeof item.endedAt==='string'?item.endedAt:undefined};
    };
    const memory=[...runs.values()].reverse().map(r=>({id:r.id,runId:r.id,kind:r.input.suite?'suite':'flow',status:r.status,reportHtmlPath:r.reportHtmlPath,allureReportPath:terminal(r.status)?allureLink(r.id):undefined,
      name:r.input.suite?suiteRelativePath(r.input.suite):path.relative(FLOWS,r.input.flow!),device:r.input.device??(r.input.suite?r.claim.devices.join(', '):undefined),env:r.input.env,dataset:r.input.dataset,startedAt:r.startedAt,engine:engineProvenance(!!provider),summary:metrics(r.summary,Boolean(r.input.suite)),selection:r.input.suite?historyScope({selectedUser:r.input.selectedUser,devices:r.claim.devices,...r.accountScope}):undefined,waitReason:waitingReason(r)}));
    const saved:HistoryCandidate[]=fs.existsSync(RESULTS)&&fs.lstatSync(RESULTS).isDirectory()?fs.readdirSync(RESULTS,{withFileTypes:true}).filter(d=>d.isDirectory()&&reportId.test(d.name)).flatMap(d=>{
      try{const item=JSON.parse(fs.readFileSync(reportPath(d.name,'summary.json'),'utf8'));return reportStatuses.has(item.status)?[{id:d.name,summary:item}]:[];}catch{return [];}
    }):[];
    const owners=suiteOwnership(saved,new Set(memory.filter(r=>r.kind==='suite').map(r=>r.id)));
    const includeCases=req.query.includeCaseReports==='true';
    const history=saved.filter(({id})=>!runs.has(id)&&(includeCases||!owners.has(id))).map(({id,summary:item})=>{
      const suiteRunId=owners.get(id),kind=item.flowId==='suite'?'suite':suiteRunId?'suite-case':'flow';
      return {id,runId:id,kind,suiteRunId,status:item.status,reportHtmlPath:'/reports/'+id+'/report.html',allureReportPath:allureLink(id),name:typeof item.name==='string'?item.name:undefined,device:typeof item.device==='string'?item.device:undefined,env:typeof item.environment==='string'?item.environment:undefined,dataset:typeof item.dataset==='string'?item.dataset:undefined,startedAt:typeof item.startedAt==='string'?item.startedAt:undefined,engine:item.engine?.name==='@synora-test/mobile'&&/^[0-9]+\.[0-9]+\.[0-9]+(?:[-+.][A-Za-z0-9.-]+)?$/.test(item.engine.version)&&['generic','owner-provider'].includes(item.engine.mode)?{name:item.engine.name,version:item.engine.version,mode:item.engine.mode}:undefined,summary:metrics(item,kind==='suite'),selection:kind==='suite'?historyScope(item.selection):undefined};
    });
    const parent=includeCases&&typeof req.query.suiteRunId==='string'?req.query.suiteRunId:undefined;
    if(parent&&!reportId.test(parent)){res.status(400).json({error:'Invalid suite run ID'});return;}
    const list=parent?[...memory.filter(r=>r.kind==='suite'&&r.id===parent),...history.filter(r=>(r.kind==='suite'&&r.id===parent)||r.suiteRunId===parent)]:[...memory,...history];
    res.json(list.sort((a,b)=>(Date.parse(b.startedAt??'')||0)-(Date.parse(a.startedAt??'')||0)));
  });
  const route=(fn:(req:Request,res:Response)=>unknown)=>(req:Request,res:Response,next:NextFunction)=>{Promise.resolve().then(()=>fn(req,res)).catch(next);};
  app.get('/api/readiness',route(async(req,res)=>{
    const {device,env}=z.object({device:z.string().min(1),env:z.string().min(1)}).strict().parse(req.query);
    let selected;try{selected=getProfile(device);assertProviderTarget(provider,device,selected,env);}catch{res.json({profile:false,appium:false,credentials:'unknown',totp:'manual',evidence:false,...unconfigured});return;}
    const credentials='unknown',totpStatus='manual';
    const [appium,details]=await Promise.all([(deps.ready??checkAppiumReady)(selected).then(()=>true,()=>false),diagnostics(selected)]);
    res.json({profile:true,appium,credentials,totp:totpStatus,evidence:selected.allowEvidence&&env==='synthetic',...details,
      guidance:[...details.guidance,...(!appium?['Appium chưa sẵn sàng. Studio sẽ thử khởi động khi chạy hoặc mở Recorder.']:[])]});
  }));
  // A unified local lab view: never return hardware IDs, app IDs, secret config, or raw logs.
  app.get('/api/lab/status',route(async(req,res)=>{
    const refresh=req.query.refresh==='1';
    const configuredProfiles=(deps.profiles??profiles)();
    const discovery=unconfiguredDevices(configuredProfiles,refresh);
    const devices=await Promise.all(Object.keys(configuredProfiles).map(async id=>{
      let p:Profile;try{p=getProfile(id);}catch{return {id,configured:false,transport:'unconfigured',driver:'unknown',busy:false,allowLiveView:false,server:'stopped',model:id,version:'unknown',connection:'unconfigured'};}
      try{leaseKeys(p);}catch{return {id,configured:false,platform:p.platform,transport:'unconfigured',driver:'unknown',busy:false,allowLiveView:false,server:'stopped',model:id,version:'unknown',connection:'invalid ports',guidance:['Kiểm tra cấu hình driver port và Appium listener.']};}
      const [detail,info,ready]=await Promise.all([diagnostics(p,refresh),deviceInfo(p,refresh), (deps.ready??checkAppiumReady)(p).then(()=>true,()=>false)]);
      const server=pool.diagnostics(p),owner=lab.owner(p),leased=isLeased(p),leaseStatus=leaseState(p),state=attributedSession(id,p),active=state&&activeSessions.get(id)===state;
      return {id,configured:true,platform:p.platform,transport:detail.transport,driver:detail.driver,guidance:detail.guidance,...info,
        allowLiveView:!provider&&p.allowLiveView,vysor:{externalAllowed:!provider&&externalAllowed(p),iframeAllowed:!provider&&iframeAllowed(p),viewerOpen:vysorViewers.has(id),
          available:externalAllowed(p)&&['online','paired'].includes(detail.transport)&&viewerIdle(id,p,viewerClaims(id,p)),
          shouldClose:viewerShouldClose(id,p)||vysorViewers.has(id)&&detail.transport!=='online'},busy:Boolean(owner)||leased,sessionState:active?'active':owner?'reserved':leased?'external':'idle',sessionTag:active?state?.tag:undefined,owner:owner?{kind:owner.kind,id:owner.kind==='run'?owner.id:undefined}:undefined,
        externalLease:!owner&&leased,leaseStatus,recoveryAllowed:leaseStatus==='stale'&&canRecoverLease(id,p),server:ready?(server.state==='owned'?'owned':'external'):server.state==='external'?'stopped':server.state,serverReady:ready,serverRefs:server.refs,logCount:sessionLogLines(server.lines,state?.tag).length,
        ports:effectiveDriverPorts(p)};
    }));
    res.json({checkedAt:new Date().toISOString(),capacity:lab.capacity,used:lab.used,devices,vysorHeld:[...vysorViewers.keys()],unconfigured:await discovery,runs:[...runs.values()].filter(r=>!terminal(r.status)).map(r=>({id:r.id,device:r.input.device,devices:r.claim.devices,name:r.input.suite?suiteRelativePath(r.input.suite):path.relative(FLOWS,r.input.flow!),status:r.status,startedAt:r.startedAt,waitReason:waitingReason(r)}))});
  }));
  function canRecoverLease(id:string,p:Profile){
    try{
      if(!sameProfile(getProfile(id),p)||lab.owner(p)||pool.diagnostics(p).refs!==0||[...activeSessions.values()].some(s=>physicalDeviceKey(s.profile)===physicalDeviceKey(p)))return false;
      const probe=lab.plan('recovery-check','record',new Map([[id,p]]));
      return ![...runs.values()].some(r=>!terminal(r.status)&&claimsConflict(r.claim,probe));
    }catch{return false;}
  }
  // Explicit owner action; never reclaim merely because an old lock is visible.
  app.post('/api/lab/recover-lease',route(async(req,res)=>{
    const {device}=z.object({device:z.string().min(1).max(200),confirm:z.literal(true)}).strict().parse(req.body);
    if(deps.profiles&&!deps.recoverLease){res.status(403).json({error:'Phục hồi lease không được bật trong fixture.'});return;}
    const p=getProfile(device);
    if(!canRecoverLease(device,p)){res.status(409).json({error:'Dừng mọi run đang chờ/chạy trên thiết bị trước khi phục hồi lease.'});return;}
    try{const recovered=await (deps.recoverLease??reclaimStaleLease)(p,{canRecover:()=>canRecoverLease(device,p)});res.json(recovered);}
    catch(e){if(e instanceof LeaseRecoveryError){res.status(409).json({error:e.message});return;}throw e;}
  }));
  // A human explicitly chooses a discovered device and reviewed app profile. Never
  // accepts a raw serial from the browser, nor registers/launches any device.
  app.post('/api/lab/enroll',route(async(req,res)=>{
    const body=z.object({token:z.string().regex(/^[a-f0-9]{32}$/),profileId:z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/),templateId:z.string().min(1).max(200)}).strict().parse(req.body);
    if(deps.profiles&&!deps.enrollDevice)throw new Error('Enrollment is disabled for this fixture');
    const current=(deps.profiles??profiles)();
    const candidate=(await (deps.discoverCandidates??discoverCandidates)(current)).find(c=>c.device.token===body.token);
    if(!candidate){res.status(400).json({error:'Device changed or disconnected; refresh discovery'});return;}
    try{(deps.enrollDevice??enrollDevice)(body.profileId,body.templateId,candidate);}
    catch(error){if(error instanceof EnrollmentError){res.status(400).json({error:error.message});return;}throw error;}
    res.status(201).json({id:body.profileId});
  }));
  app.get('/api/lab/:device/log',route((req,res)=>{if(provider){res.status(403).json({error:'Private-provider device logs disabled; use normalized run events'});return;}
    const p=getProfile(req.params.device),server=pool.diagnostics(p),state=attributedSession(req.params.device,p),active=state&&activeSessions.get(req.params.device)===state;
    res.json({...server,scope:active?'active-session':state?'last-session':'endpoint',lines:sessionLogLines(server.lines,state?.tag)});
  }));
  const vysorHome='https://app.vysor.io/#/';
  const externalAllowed=(p:Profile)=>configuredProfile(p)&&p.allowLiveView&&p.allowVysor===true;
  const iframeAllowed=(p:Profile)=>externalAllowed(p)&&p.platform==='android'&&p.allowVysorSyntheticIframe===true&&/^[A-Za-z0-9_.-]{1,200}$/.test(p.udid)&&!p.udid.startsWith('emulator-');
  function viewersPolicySame(a:Profile,b:Profile){return sameProfile(a,b)&&a.allowLiveView===b.allowLiveView&&a.allowVysor===b.allowVysor&&a.allowVysorSyntheticIframe===b.allowVysorSyntheticIframe;}
  function viewerClaims(id:string,p:Profile){return lab.plan(randomUUID(),'viewer',new Map([[id,p]]));}
  function viewerIdle(id:string,p:Profile,claim:LabClaim){
    return !lab.owner(p)&&!isLeased(p)&&leaseState(p)==='idle'&&lab.available(claim)&&recorderMayClaim(claim)&&
      ![...activeSessions.values()].some(s=>physicalDeviceKey(s.profile)===physicalDeviceKey(p))&&
      ![...runs.values()].some(r=>!terminal(r.status)&&claimsConflict(r.claim,claim));
  }
  function viewerShouldClose(id:string,p:Profile){
    const v=vysorViewers.get(id);
    return !!v&&(!viewersPolicySame(v.profile,p)||!iframeAllowed(p)||[...runs.values()].some(r=>!terminal(r.status)&&claimsConflict(r.claim,v.claim)));
  }
  async function preflightVysor(id:string,inline:boolean){
    const p=getProfile(id);
    if(!(inline?iframeAllowed(p):externalAllowed(p)))throw new AppiumServerError('Vysor chưa được bật trong profile local / synthetic demo.');
    if(inline&&deps.profiles&&!deps.acquireViewerLease)throw new AppiumServerError('Inline viewer is disabled for this fixture.');
    const claim=viewerClaims(id,p);
    if(!viewerIdle(id,p,claim))throw new AppiumServerError('Thiết bị hoặc driver port đang bận / có run chờ. Đóng viewer trước khi chạy.');
    const detail=await (deps.diagnose??diagnoseProfile)(p);
    if(!['online','paired'].includes(detail.transport))throw new AppiumServerError('Thiết bị chưa kết nối.');
    if(inline){
      const info=await (deps.deviceInfo??labDeviceInfo)(p);
      if(detail.transport!=='online'||info.connection!=='USB')throw new AppiumServerError('Vysor iframe chỉ dành cho Android USB synthetic đã kết nối.');
    }
    const current=getProfile(id);
    if(!viewersPolicySame(p,current)||!viewerIdle(id,current,claim))throw new AppiumServerError('Thiết bị hoặc profile đã thay đổi.');
    return {p:current,claim};
  }
  app.post('/api/lab/:device/vysor/external',route(async(req,res)=>{
    z.object({confirm:z.literal(true)}).strict().parse(req.body);
    const {p}=await preflightVysor(req.params.device,false);
    // Generic official link only; never return a UDID or Share/MCP token.
    res.json({url:vysorHome,requiresDesktop:p.platform==='ios'});
  }));
  app.post('/api/lab/:device/vysor/viewer/open',route(async(req,res)=>{
    z.object({confirmSyntheticDemo:z.literal(true)}).strict().parse(req.body);
    const id=req.params.device,{p,claim}=await preflightVysor(id,true);
    if(res.destroyed)return;
    // Exclusive in-process claim first, then actual cross-process lease. No
    // Appium startup or device-side commands (other than read-only preflight).
    if(!lab.claim(claim))throw new AppiumServerError('Thiết bị đang bận.');
    let held:Lease|undefined;
    try{held=(deps.acquireViewerLease??acquire)(p);}
    catch{lab.release(claim.id);work();throw new AppiumServerError('Không thể giữ lease thiết bị / port.');}
    const token=randomUUID();
    const v={token,claim,profile:p,lease:held};vysorViewers.set(id,v);
    if(res.destroyed){vysorViewers.delete(id);held.release();lab.release(claim.id);work();return;}
    // This is the ONLY endpoint that intentionally discloses a synthetic
    // device serial, inside the exact vendor URL and only after lease+opt-in.
    res.status(201).json({token,url:'https://app.vysor.io/#/device/'+encodeURIComponent(p.udid)});
  }));
  app.post('/api/lab/:device/vysor/viewer/close',route((req,res)=>{
    const body=z.union([z.object({token:z.string().regex(reportId)}).strict(),z.object({confirmAllViewersClosed:z.literal(true)}).strict()]).parse(req.body);
    const id=req.params.device,v=vysorViewers.get(id);
    if(!v||('token' in body&&body.token!==v.token))throw new AppiumServerError('Viewer lease không khớp.');
    // Token is normal close after iframe destruction; explicit confirmation
    // is crash/reload Recovery only, user attests ALL Vysor viewers closed.
    vysorViewers.delete(id);v.lease.release();lab.release(v.claim.id);work();res.json({ok:true});
  }));
  app.get('/api/lab/:device/frame',route(async(req,res)=>{
    const site=req.get('sec-fetch-site');
    if(site&&site!=='same-origin'&&site!=='none'){res.status(403).json({error:'Local same-origin viewer only'});return;}
    const p=getProfile(req.params.device);
    if(!p.allowLiveView){res.status(403).json({error:'Local live view disabled for this profile'});return;}
    if(lab.owner(p)?.kind==='viewer'){res.status(409).json({error:'Close Vysor viewer before native preview'});return;}
    const state=activeSessions.get(req.params.device);
    if(state&&(!sameProfile(state.profile,p)||!state.profile.allowLiveView)){res.status(409).json({error:'Device profile changed during session; preview unavailable'});return;}
    const active=Boolean(state)&&(!managedRun&&!managedOpen||pool.diagnostics(p).refs>0);
    const frame=await preview.get(state?.profile??p,active,state?state.owner+':'+(state.tag??'session'):'idle');
    // Session/profile can change while a frame is loading. Never return a
    // delayed old frame into the next owner's view.
    const current=getProfile(req.params.device);
    if(lab.owner(current)?.kind==='viewer'||activeSessions.get(req.params.device)!==state||!sameProfile(current,p)||!current.allowLiveView){res.status(409).json({error:'Device session changed; refresh preview'});return;}
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');res.setHeader('Content-Type',frame.contentType);res.end(frame.bytes);
  }));
  function line(r:Run,message:string){r.lines.push(message);if(r.lines.length>2000)r.lines.splice(0,r.lines.length-2000);for(const res of r.listeners)res.write('data: '+JSON.stringify(message)+'\n\n');}
  function runValues(body:RunInput){
    const base=getEnvironment(body.env),values=body.dataset?valuesForDataset(body.env,body.dataset,getEnvironment,getDataset):base;
    if(!body.masterData)return {...values,...businessData(base,body.data)};
    if(!body.flow||body.suite||body.data||body.dataset||body.env!=='synthetic'||!loadFlow(body.flow).header.config?.masterFixtureInput||Object.hasOwn(values,'SYNTHETIC_FIXTURE_ID'))throw new Error('Master fixture mapping denied');
    return {...values,...body.masterData};
  }
  function progressLine(r:Run,res?:Response){
    if(!res&&!r.listeners.size)return;
    const message='event: progress\ndata: '+JSON.stringify(r.progress.snapshot())+'\n\n';
    if(res)res.write(message);else for(const listener of r.listeners)listener.write(message);
  }
  function progress(r:Run,event:ProgressEvent){
    r.progress.apply(event);
    if(!r.listeners.size||r.progressTimer)return;
    // A full safe snapshot at most 5 times/second; polling always sees the latest state.
    r.progressTimer=setTimeout(()=>{r.progressTimer=undefined;progressLine(r);},200);r.progressTimer.unref();
  }
  function finish(r:Run){
    r.progress.apply({kind:'finish',status:terminalProgress(r.status),at:now()});
    if(r.progressTimer){clearTimeout(r.progressTimer);r.progressTimer=undefined;}
    progressLine(r);for(const res of r.listeners){res.write('event: done\ndata: {}\n\n');res.end();}r.listeners.clear();
  }
  function recordStartupFailure(r:Run){
    try{if(fs.existsSync(path.join(RESULTS,r.id,'summary.json')))return;
      const summary:Summary={runId:r.id,engine:engineProvenance(!!provider),name:'Mobile run',flowId:r.input.suite?'suite':'unknown',device:r.input.device??'matrix',environment:r.input.env,dataset:r.input.dataset,...(r.input.suite?{selection:{selectedCaseIds:r.input.selectedCaseIds,selectedUser:r.input.selectedUser,devices:r.claim.devices,...r.accountScope}}:{}),status:r.status,startedAt:r.startedAt,sourceHash:'',steps:[],error:r.status==='cancelled'?'Run cancelled before execution':'Configuration or infrastructure lifecycle error'};
      new Report(summary).finish();r.summary=summary;r.reportHtmlPath=summary.reportHtmlPath;
    }catch{/* Report writing must not change terminal status. */}
  }
  async function executeRun(r:Run){
    try{
      if(provider)for(const [name,p] of r.selected){const current=getProfile(name);if(profileBinding(current)!==profileBinding(p))throw new Error('Queued profile changed');assertProviderTarget(provider,name,current,r.input.env);}
      if(r.aiFull&&!r.aiFullCheck?.()){r.abort.abort();throw new Error('AI Full Access approval revoked');}
      const {flow,suite,device,devices,env,dataset,data,debug,caseEvidence,selectedCaseIds,selectedUser}=r.input;
      if(flow){
        const options:RunOptions={provider,caseEvidence:caseEvidence===true&&!r.input.masterData&&!debug,file:flow,device:device!,profile:r.selected.get(device!)!,values:runValues(r.input),environment:env,dataset,catalog:loadCatalog(),signal:r.abort.signal,runId:r.id,progressKey:'1.1',onProgress:e=>progress(r,e),onSession:(active,tag)=>sessionState(device!,r.id,active,tag,r.selected.get(device!)),onEvent:m=>line(r,m),beforeStep:debug?(id,command,signal)=>r.debug.before(id,command,signal):undefined};
        if(managedRun||r.aiFull||provider){options.prepared=prepare(flow,options.profile,options.values,options.catalog,true,provider);if((r.aiFull||provider)&&options.prepared.sourceHash!==r.flowFingerprint)throw new Error('Full flow changed after submission');progress(r,{kind:'plan',cases:[createProgressPlan({device:device!,platform:options.profile.platform,key:'1.1',ordinal:1,total:1,prepared:options.prepared})]});if(managedRun)await connectable(options.profile);}
        const execute=()=>{progress(r,{kind:'case-start',key:'1.1',at:now()});return (deps.run??runFlow)(options);};
        const result=managedRun?await pool.use([options.profile],r.abort.signal,execute):await execute();
        r.status=result.status;r.reportHtmlPath=result.reportHtmlPath;r.summary=result;progress(r,progressResult('1.1',result));
      }else{
        const result=await runSuite(suite!,{provider,selectedCaseIds,selectedUser,expectedSuiteFingerprint:r.suiteFingerprint,caseEvidence:caseEvidence===true,device,devices,env,dataset,data,signal:r.abort.signal,runId:r.id,parallelLimit:r.claim.slots,onProgress:e=>progress(r,e),onSession:(name,active,tag)=>sessionState(name,r.id,active,tag,r.selected.get(name)),onEvent:m=>line(r,m),withServers:managedRun?async(ps,action)=>{for(const selected of ps)await connectable(selected);await pool.use(ps,r.abort.signal,action);}:undefined}, {profile:id=>{const p=r.selected.get(id);if(!p)throw new Error('Device reservation changed');return p;},environment:getEnvironment,dataset:getDataset,accountCatalog:deps.accountCatalog,catalog:loadCatalog,run:deps.run??runFlow});
        r.status=result.status;r.summary=result;r.reportHtmlPath=result.reportHtmlPath;
      }
    }catch(error){r.status=r.abort.signal.aborted?'cancelled':'error';line(r,error instanceof AppiumServerError?error.message:'Run failed during configuration or infrastructure lifecycle');recordStartupFailure(r);}
    finally{for(const name of r.claim.devices)sessionState(name,r.id,false);finish(r);lab.release(r.id);work();}
  }
  // Conflict-aware FIFO: unrelated devices can bypass an older job waiting on
  // a physical lease; never bypass on any overlapping resource. An older
  // currently resource-ready matrix waiting only for slots gets priority, so
  // repeated one-slot jobs cannot starve it.
  const externallyBlocked=(r:Run)=>managedRun&&[...r.selected.values()].some(p=>isLeased(p));
  function waitingReason(r:Run){
    if(r.status!=='queued')return undefined;
    if(!lab.resourcesAvailable(r.claim))return 'Đang chờ phiên sử dụng cùng thiết bị hoặc driver port kết thúc.';
    if(externallyBlocked(r)){
      if([...r.selected.values()].some(p=>leaseState(p)==='stale'))return 'Lease cũ của tiến trình đã thoát đang chặn thiết bị. Hủy run đang chờ, vào Device Lab → Phục hồi lease cũ, rồi chạy lại.';
      return 'Thiết bị/port bị giữ bởi CLI, MCP hoặc lease chưa xác nhận đã đóng. Kiểm tra Device Lab.';
    }
    if(!lab.fits(r.claim))return 'Đang chờ slot chạy song song.';
    return 'Đang chờ lịch phân bổ thiết bị.';
  }
  function work(){
    if(queuedRetry){clearTimeout(queuedRetry);queuedRetry=undefined;}
    const waiting:LabClaim[]=[];
    for(const r of runs.values()){
      if(r.status!=='queued')continue;
      if(r.aiFull&&!r.aiFullCheck?.()){
        r.abort.abort();r.status='cancelled';recordStartupFailure(r);finish(r);continue;
      }
      if(waiting.some(c=>claimsConflict(c,r.claim))||!lab.resourcesAvailable(r.claim)||externallyBlocked(r)){waiting.push(r.claim);continue;}
      if(!lab.fits(r.claim))break;
      if(!lab.claim(r.claim))continue;
      r.status='running';void executeRun(r);
    }
    if([...runs.values()].some(r=>r.status==='queued')){
      queuedRetry=setTimeout(work,1000);queuedRetry.unref();
    }
  }
  function recorderMayClaim(claim:LabClaim){
    for(const r of runs.values())if(r.status==='queued'){
      if(claimsConflict(r.claim,claim))return false;
      if(lab.resourcesAvailable(r.claim)&&!externallyBlocked(r)&&lab.used+claim.slots+r.claim.slots>lab.capacity)return false;
    }
    return true;
  }
  function submitRun(req:Request,res:Response,aiFull=false){
    const body=input.parse(aiFull?{...aiFullInput.parse(req.body),debug:false,caseEvidence:false}:req.body);let plan:ProgressPlan[]=[],suiteFingerprint:string|undefined,flowFingerprint:string|undefined,scopeFingerprint:string|undefined,scopeCheck:(()=>boolean)|undefined;
    if(aiFull){
      // Strictly bind explicit configuration before the native queue accepts work.
      // The gateway supplies policy-approved profiles; this route independently
      // verifies the suite's declaration and denies implicit device selection.
      const scope=aiFullScope(req);
      if(!body.env||body.env!==scope.environment)throw new Error('Operator environment required');
      getEnvironment(body.env);scopeFingerprint=scope.fingerprint;
      const port=req.socket.localPort,token=req.get('x-synora-ai-token');
      scopeCheck=()=>{try{
        const verified=require('@synora-test/core/ai-full').verifyAiFullPermission({engine:'mobile',projectRoot:ROOT,port,token});
        return scopedPolicy(verified.enginePolicy).fingerprint===scope.fingerprint;
      }catch{return false;}};
      if(!scopeCheck())throw new Error('AI Full Access approval revoked');
      const names=body.device?[body.device]:body.devices!;
      if(new Set(names).size!==names.length||names.some(name=>(scope.allowed&&!scope.allowed.has(name))||!configuredProfile(getProfile(name))))throw new Error('Configured explicit devices required');
      if(body.flow){
        if(!body.device||body.devices||!isPublicFlowId(body.flow))throw new Error('Public flow and one device required');
        regularFullArtifact(yamlPath(FLOWS,body.flow));
      }else{
        if(!body.suite||!publicSuiteId(body.suite))throw new Error('Public suite required');
        const target=suitePath(body.suite);regularFullArtifact(target);
        const selectedSuite=loadSuite(target);
        if(!selectedSuite.active||selectedSuite.archived||selectedSuite.config.environment!==body.env||names.some(name=>!selectedSuite.config.devices.includes(name)))throw new Error('Suite environment or device mismatch');
      }
    }
    if(provider&&(aiFull||body.masterData||body.data&&Object.keys(body.data).length||body.debug))throw new Error('Provider runs prohibit AI, raw overrides and debug');
    if(body.flow){if(body.selectedUser)throw new Error('User selection requires a catalog-scoped suite');if(body.selectedCaseIds)throw new Error('Case selection requires a suite');if(body.devices)throw new Error('Flow requires a single device; submit separate flow runs');body.flow=yamlPath(FLOWS,body.flow);validateGraph(body.flow,[],{steps:0},provider);if(!body.device)throw new Error('Device required');assertProviderTarget(provider,body.device,getProfile(body.device),body.env);}
    else{body.suite=suitePath(body.suite!);const suite=loadSuite(body.suite,provider);if(!suite.active)throw new Error('Inactive suite');if(body.debug)throw new Error('Debug only supports one flow');
      if(body.masterData)throw new Error('Master fixture mapping denied');
      const selected=suiteSelection(suite,body);body.env=selected.env;body.dataset=selected.dataset;
      // Validate every flow/data/device combination before claiming a device or queuing.
      const preflight=prepareSuite(body.suite,{...body,provider},{profile:getProfile,environment:getEnvironment,dataset:getDataset,accountCatalog:deps.accountCatalog,catalog:loadCatalog,run:deps.run??runFlow});plan=suiteProgressPlan(preflight.jobs);body.selectedCaseIds=preflight.selectedCaseIds;body.selectedUser=preflight.selectedUser;suiteFingerprint=preflight.fingerprint;
    }
    if(body.masterData||(body.flow&&(body.dataset||body.data)))runValues(body);
    if([...runs.values()].filter(r=>!terminal(r.status)).length>=20){res.status(429).json({error:'Queue full'});return;}
    const id=randomUUID(),suite=body.suite?loadSuite(body.suite,provider):undefined;
    const selectedNames=body.device?[body.device]:body.devices??suite!.config.devices;
    const selected=new Map(selectedNames.map(name=>[name,getProfile(name)]));
    for(const [name,p] of selected)assertProviderTarget(provider,name,p,body.env);
    if(selected.size!==selectedNames.length)throw new Error('Duplicate device profiles');
    const claim=lab.plan(id,'run',selected,Math.min(selected.size,suite?.config.maxParallel??1));
    if(body.flow){const p=selected.get(body.device!)!,header=loadFlow(body.flow).header;let prepared;try{prepared=prepare(body.flow,p,runValues(body),loadCatalog(),true,provider);if(aiFull||provider)flowFingerprint=prepared.sourceHash;}catch(error){if(aiFull||provider)throw error;/* Configuration errors remain handled by the real run, but retain safe case identity. */}
      plan=[createProgressPlan({device:body.device!,platform:p.platform,key:'1.1',ordinal:1,total:1,prepared,id:header.id,name:header.name})];}
    const r:Run={id,aiFull,aiFullScope:scopeFingerprint,aiFullCheck:scopeCheck,flowFingerprint,suiteFingerprint,accountScope:suite?.config.account?{role:suite.config.account.role,core:suite.config.account.core}:undefined,claim,selected,status:'queued',startedAt:new Date().toISOString(),input:body,lines:[],listeners:new Set(),abort:new AbortController(),debug:new DebugGate(body.debug),progress:new ProgressTracker(plan)};
    runs.set(r.id,r);res.status(202).json({runId:r.id});work();
  }
  app.post('/api/run',route((req,res)=>submitRun(req,res)));
  app.post('/api/ai/full/run',route((req,res)=>submitRun(req,res,true)));
  function get(req:Request){const run=runs.get(req.params.id);if(!run)throw new Error('Unknown run');return run;}
  app.get('/api/run/:id/status',route((req,res)=>{const r=get(req);res.json({id:r.id,runId:r.id,kind:r.input.suite?'suite':'flow',status:r.status,reportHtmlPath:r.reportHtmlPath,allureReportPath:terminal(r.status)?allureLink(r.id):undefined,env:r.input.env,dataset:r.input.dataset,selection:r.input.suite?{selectedCaseIds:r.input.selectedCaseIds,selectedUser:r.input.selectedUser,devices:r.claim.devices,...r.accountScope}:undefined,summary:r.summary,progress:r.progress.snapshot(),waitReason:waitingReason(r)});}));
  function fullRun(req:Request){const r=get(req),scope=aiFullScope(req);if(!r.aiFull||r.aiFullScope!==scope.fingerprint)throw new Error('Not an AI Full Access run in the approved scope');return r;}
  app.get('/api/ai/full/run/:id/status',route((req,res)=>{const r=fullRun(req);res.json({runId:r.id,kind:r.input.suite?'suite':'flow',status:r.status,counts:r.progress.snapshot().counts});}));
  app.delete('/api/ai/full/run/:id',route((req,res)=>{const r=fullRun(req);if(!terminal(r.status)){r.abort.abort();if(r.status==='queued'){r.status='cancelled';recordStartupFailure(r);finish(r);work();}}res.json({ok:true});}));
  // Shared runner terminal uses the same already-sanitized events as the live stream.
  app.get('/api/run/:id/log',route((req,res)=>{
    const r=runs.get(req.params.id);
    if(r){res.json({lines:r.lines});return;}
    const saved=JSON.parse(fs.readFileSync(reportPath(req.params.id,'summary.json'),'utf8'));
    if(!reportStatuses.has(saved.status))throw new Error('Invalid report status');
    res.json({lines:[]});
  }));
  app.get('/api/run/:id/stream',route((req,res)=>{
    const r=get(req);res.setHeader('Content-Type','text/event-stream');res.setHeader('Connection','keep-alive');res.flushHeaders();
    for(const message of r.lines)res.write('data: '+JSON.stringify(message)+'\n\n');
    progressLine(r,res);
    if(terminal(r.status)){res.write('event: done\ndata: {}\n\n');res.end();return;}
    r.listeners.add(res);req.on('close',()=>r.listeners.delete(res));
  }));
  const cancel=route((req,res)=>{const r=get(req);if(!terminal(r.status)){r.abort.abort();if(r.status==='queued'){r.status='cancelled';recordStartupFailure(r);finish(r);work();}}res.json({ok:true});});
  app.delete('/api/run/:id',cancel);app.post('/api/run/:id/cancel',cancel);
  app.get('/api/run/:id/debug/state',route((req,res)=>res.json(get(req).debug.state())));
  app.post('/api/run/:id/debug/next',route((req,res)=>{const r=get(req);if(r.status!=='running'||!r.debug.state().paused)throw new Error('Debug run is not paused');r.debug.next();res.json({ok:true});}));
  app.post('/api/run/:id/debug/continue',route((req,res)=>{const r=get(req);if(r.status!=='running'||!r.debug.state().paused)throw new Error('Debug run is not paused');r.debug.continue();res.json({ok:true});}));
  app.get('/reports/:id/allure.html',route(async(req,res)=>{
    // Only completed locally saved reports; generate on demand without device access.
    const saved=JSON.parse(fs.readFileSync(reportPath(req.params.id,'summary.json'),'utf8'));
    if(!reportStatuses.has(saved.status)||!terminal(saved.status)||!allureLink(req.params.id))throw new Error('Allure results unavailable');
    try{const html=await generateAllure(req.params.id);res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer');res.sendFile(html);}catch{res.status(503).type('text').send('Allure 3 unavailable. Use the original Synora HTML report. Check Node >=22.18.0 and npm ci in the repository root.');}
  }));
  // Render historical summaries with the current brand without rewriting their
  // saved HTML/JSON. Only exact owned children are opened (never path guesses).
  function savedReport(id:string):Summary|undefined{
    try{
      const file=reportPath(id,'summary.json'),stat=fs.lstatSync(file);
      if(stat.nlink!==1||stat.size>16*1024*1024)return;
      const v=JSON.parse(fs.readFileSync(file,'utf8'));
      if(v.runId!==id||!reportStatuses.has(v.status)||!terminal(v.status)||typeof v.name!=='string'||typeof v.flowId!=='string'||!Array.isArray(v.steps)||v.steps.some((t:any)=>!t||typeof t.id!=='string'||typeof t.command!=='string'||typeof t.status!=='string')||v.suiteChildren!==undefined&&(!Array.isArray(v.suiteChildren)||v.suiteChildren.some((c:any)=>!c||typeof c.key!=='string'||typeof c.runId!=='string'||typeof c.device!=='string'||typeof c.flowId!=='string'||typeof c.completed!=='boolean')))return;
      return v as Summary;
    }catch{return;}
  }
  function reportDocument(summary:Summary,print=false){
    const children:Summary[]=[];
    if(summary.flowId==='suite')for(const c of summary.suiteChildren??[]){
      if(!c.completed||!reportId.test(c.runId)||c.runId===summary.runId)continue;
      const child=savedReport(c.runId);
      if(child?.suiteRunId===summary.runId&&child.suiteCaseKey===c.key&&child.device===c.device&&child.flowId===c.flowId)children.push(child);
    }
    return renderMobileReport(summary,children,{print,allureAvailable:Boolean(allureLink(summary.runId))});
  }
  let pdfBusy=false;
  app.get('/reports/:id/report.pdf',route(async(req,res)=>{
    const site=req.get('sec-fetch-site');
    if(site&&site!=='same-origin'&&site!=='none'){res.status(403).type('text').send('Local report export only');return;}
    const summary=savedReport(req.params.id);
    if(!summary){res.status(404).type('text').send('Report summary unavailable. Open the saved HTML and choose In / PDF.');return;}
    if(pdfBusy){res.status(429).type('text').send('Another PDF export is running. Try again shortly.');return;}
    pdfBusy=true;
    try{
      const pdf=await renderMobilePdf(reportDocument(summary,true));
      res.setHeader('Content-Disposition','attachment; filename="Synora-Mobile-'+summary.runId+'.pdf"');
      res.type('application/pdf').send(pdf);
    }catch{res.status(503).type('text').send('PDF export unavailable. Open HTML report and use In / PDF (Save as PDF). Install Playwright Chromium or Google Chrome for direct download.');}
    finally{pdfBusy=false;}
  }));
  app.get('/reports/:id/report.html',route((req,res)=>{
    const original=reportPath(req.params.id,'report.html');
    const summary=savedReport(req.params.id);
    if(summary){try{res.type('html').send(reportDocument(summary));return;}catch{/* Preserve a readable original on invalid legacy summary. */}}
    res.sendFile(original);
  }));
  app.get('/reports/:id/:file',route((req,res)=>{
    res.sendFile(reportPath(req.params.id,req.params.file));
  }));
  const draftInput=z.object({file:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*\.ya?ml$/i),yaml:z.string().max(500000)}).strict();
  function reviewDraft(body:z.infer<typeof draftInput>){
    const target=yamlPath(path.join(FLOWS,'record'),body.file,false);
    const flow=validateDraft(body.yaml,target);
    const digest=createHash('sha256').update(body.file).update('\0').update(body.yaml).digest('hex');
    return {target,digest,flow};
  }
  app.post('/api/draft/validate',route((req,res)=>{
    const body=draftInput.parse(req.body),review=reviewDraft(body);
    res.json({valid:true,id:review.flow.header.id,steps:review.flow.steps.length,digest:review.digest});
  }));
  app.post('/api/draft/save',route((req,res)=>{
    const {digest,...body}=draftInput.extend({digest:z.string().regex(/^[a-f0-9]{64}$/)}).parse(req.body);
    const review=reviewDraft(body);
    if(digest!==review.digest)throw new Error('Draft changed since review');
    fs.writeFileSync(review.target,body.yaml,{flag:'wx',mode:0o600});
    res.json({file:path.relative(FLOWS,review.target)});
  }));
  app.post('/api/record/start',route(async(req,res)=>{
    const {device,env}=z.object({device:z.string(),env:z.string().optional()}).strict().parse(req.body);
    if(records.size+opening>=3)throw new Error('Recorder capacity reached');
    const selected=getProfile(device);assertProviderTarget(provider,device,selected,env);const claim=lab.plan(randomUUID(),'record',new Map([[device,selected]]));
    if(!recorderMayClaim(claim)||!lab.claim(claim))throw new AppiumServerError('Thiết bị hoặc driver port đang bận; chọn thiết bị khác hoặc chờ run hiện tại.');
    let retained=false;
    opening++;try{
      const catalog=loadCatalog(),values=getEnvironment(env);
      if(managedOpen)await connectable(selected);
      const release=managedOpen?await pool.acquire(selected):async()=>{};
      let session:RecorderSession;
      try{session=await (deps.open??RecorderSession.open)({...selected,allowEvidence:selected.allowEvidence&&env==='synthetic'},catalog,values);}
      catch(error){await release();throw error;}
      records.set(session.id,session);releases.set(session.id,release);recordClaims.set(session.id,claim.id);sessionState(device,claim.id,true,session.sessionTag,selected);retained=true;
      if(res.destroyed){await closeRecorder(session.id);return;}
      res.json({id:session.id});
    }finally{opening--;if(!retained){lab.release(claim.id);work();}}
  }));
  function record(req:Request){const r=records.get(req.params.id);if(!r)throw new Error('Unknown recorder');return r;}
  app.get('/api/record/:id/inspect',route(async(req,res)=>res.json(await record(req).inspect())));
  app.post('/api/record/:id/action',route(async(req,res)=>res.json(await record(req).action(req.body))));
  app.post('/api/record/:id/draft',route((req,res)=>res.json({yaml:record(req).draft(req.body)})));
  async function closeRecorder(id:string){
    const session=records.get(id);if(!session)throw new Error('Unknown recorder');
    await session.close();await releases.get(id)?.();releases.delete(id);records.delete(id);const claim=recordClaims.get(id);if(claim){for(const [name,owner] of activeSessions)if(owner.owner===claim)activeSessions.delete(name);lab.release(claim);}recordClaims.delete(id);work();
  }
  app.delete('/api/record/:id',route(async(req,res)=>{await closeRecorder(req.params.id);res.json({ok:true});}));
  app.use((_err:unknown,_req:Request,res:Response,_next:NextFunction)=>{if(!res.headersSent)res.status(400).json({error:_err instanceof AppiumServerError?_err.message:'Invalid request, device unavailable, or evidence denied by policy. Review local configuration.'});});
  return app;
}
export function startServer(port=Number(process.env.SYNORA_MOBILE_PORT??7737),deps:Parameters<typeof createApp>[0]={}){
  if(!Number.isSafeInteger(port)||port<1||port>65535)throw new Error('Invalid port');
  return createApp(deps).listen(port,'127.0.0.1',()=>console.log('Synora Mobile Studio http://127.0.0.1:'+port));
}
if(require.main===module)startServer();
