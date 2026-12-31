const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),express=require('express');
const p=require('./project'),{runSuite}=require('./engine'),{reports}=require('./report'),{assertReviewedSession}=require('./reviewed');
function studio(project,opts={}){project=fs.realpathSync(project);const reviewed=opts.reviewedSession===undefined?null:assertReviewedSession(opts.reviewedSession,project);if(reviewed&&opts.connect!==undefined)throw Error('Reviewed session owns connection provider');const visibleSuite=id=>{const suite=p.suite(project,id);if(!reviewed)return suite;if(id!==reviewed.suiteId)throw Error('Suite outside approved scope');const scripts=suite.scripts.filter(s=>reviewed.scriptIds.includes(s.jestId));if(scripts.length!==reviewed.selectedCount||JSON.stringify(scripts.map(s=>s.jestId))!==JSON.stringify(reviewed.scriptIds)||suite.env.length!==1||suite.env[0]!==reviewed.environment||!suite.active)throw Error('Reviewed suite changed');return {...suite,count:scripts.length,scripts};};const {RunStore}=require('@synora-test/core/run-store');const {mountStudio,renderPdf}=require('@synora-test/studio');const {localOnly}=require('@synora-test/core/http');const {createAiFullGuard,verifyAiFullPermission}=require('@synora-test/core/ai-full');const app=express(),dir=path.join(project,'.synora','db','reports');for(const folder of ['.synora','.synora/db','.synora/db/reports']){const target=path.join(project,folder);if(!fs.existsSync(target))fs.mkdirSync(target,{mode:0o700});if(!fs.lstatSync(target).isDirectory()||fs.realpathSync(target)!==target)throw Error('Unsafe report directory');}const assertFullApproval=e=>{if(!e.aiFull)return;const a=e.aiFullApproval;if(!a)throw Error('AI full approval missing');const checked=verifyAiFullPermission({engine:'db',projectRoot:project,port:a.port,token:a.token});if(checked.enginePolicy.environment!==e.status.env)throw Error('AI full approval changed');};const store=new RunStore({dir,maxParallel:1,onCancelQueued:e=>{delete e.aiFullApproval;},filesOf:s=>[...([s.reportHtmlFile,s.reportExcelFile].filter(Boolean).map(f=>path.join(dir,path.basename(f)))),path.join(dir,'allure',s.id)],launch:entry=>{const s=entry.status;entry.controller=new AbortController();entry.debugContinue=false;Promise.resolve().then(async()=>{assertFullApproval(entry);const suite=entry.aiFull?p.suite(project,s.suiteId):entry.suite;if(entry.aiFull&&(!suite.active||suite.env.length!==1||suite.env[0]!==s.env))throw Error('AI suite approval changed');const before=async(script,i,total)=>{assertFullApproval(entry);if(entry.aiFull){const now=p.suite(project,s.suiteId);if(!now.active||now.env.length!==1||now.env[0]!==s.env||!now.scripts.some(x=>x.jestId===script.jestId))throw Error('AI suite approval changed');}entry.debugState={debugMode:s.debug,isPaused:false,currentIdx:i,totalScripts:total,currentScript:script.label};store.append(entry,'[DB Runner] Script '+(i+1)+'/'+total);if(s.debug&&i>0&&!entry.debugContinue){entry.debugState.isPaused=true;await new Promise(resolve=>entry.resume=resolve);entry.debugState.isPaused=false;}};const onResult=r=>{s.scriptResults.push(r);store.append(entry,(r.status==='PASS'?'✅':'❌')+' Script '+s.scriptResults.length+' '+r.status+' ('+r.durationMs+' ms)');store.update();};const results=reviewed?await reviewed.run({signal:entry.controller.signal,before,onResult}):await runSuite(project,suite,{scriptIds:s.scriptIds,connect:opts.connect,signal:entry.controller.signal,before,onResult});s.scriptResults=results;if(reviewed&&results.some(r=>r.status==='FAIL'&&r.transactionStatus==='COMMITTED'))store.append(entry,'[DB Runner] Post-commit failure: committed work cannot be rolled back. Do not retry automatically.');s.exitCode=results.length!==s.selectedCount||results.some(r=>r.status!=='PASS')||s.cancelled?1:0;await reports(dir,s);s.status=s.cancelled?'error':'done';}).catch(async()=>{s.status='error';s.exitCode=1;store.append(entry,'[DB Runner] Execution failed or reviewed inputs changed');if(reviewed)try{await reports(dir,s);}catch{}}).finally(()=>{delete entry.aiFullApproval;store.finish(entry);});}});store.load();
 app.disable('x-powered-by');app.use(localOnly);app.use(express.json({limit:'1mb'}));
 mountStudio(app,{project,toolLabel:'DB Studio',engineLabel:'Database',runnerHtml:path.join(__dirname,'public','runner.html')});
 app.get('/api/suites',(_,res)=>res.json((reviewed?[visibleSuite(reviewed.suiteId)]:p.suites(project)).map(({scripts,...s})=>s)));
 app.get('/api/suite/*',(req,res)=>res.json(visibleSuite(req.params[0])));
 app.patch('/api/suite-meta',(req,res)=>reviewed?res.status(403).json({error:'Reviewed suite metadata is immutable'}):res.json(p.meta(project,req.body.id,req.body)));
 const dataFile=f=>{if(!p.suites(project).some(s=>s.scripts.some(x=>x.dataFile===f)))throw Error('Not a declared dataset');return p.file(project,f);};
 app.get('/api/file',(req,res)=>reviewed?res.status(403).json({error:'Reviewed datasets are private'}):res.json({content:fs.readFileSync(dataFile(req.query.path),'utf8')}));
 app.put('/api/file',(req,res)=>{if(reviewed)return res.status(403).json({error:'Reviewed datasets are immutable'});const f=dataFile(req.body.path);if(typeof req.body.content!=='string')throw Error('Content required');if(f.endsWith('.json'))JSON.parse(req.body.content);fs.writeFileSync(f,req.body.content,{mode:0o600});res.json({ok:true});});
 const approvedEnvironment=env=>typeof env==='string'&&env===env.trim()&&/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(env)&&!/(?:^|[._-])(?:prod(?:uction)?[0-9]*|live[0-9]*)(?:$|[._-])/i.test(env);
 const submit=(body,aiFull=false,aiFullApproval)=>{
  if(!body||typeof body!=='object'||Array.isArray(body))throw Error('Invalid run selection');
  if(reviewed){
   if(aiFull||!Object.keys(body).every(k=>['suiteId','scriptIds','debug'].includes(k))||body.suiteId!==reviewed.suiteId||
      body.scriptIds!==undefined&&(!Array.isArray(body.scriptIds)||(body.scriptIds.length&&JSON.stringify(body.scriptIds)!==JSON.stringify(reviewed.scriptIds))))throw Error('Exact reviewed selection required');
   // Studio sends [] to select every visible row. Visible rows are exactly the
   // immutable approved script IDs, not all scripts of the underlying suite.
  }
  if(body.vars&&(typeof body.vars!=='object'||Object.keys(body.vars).length))throw Error('Runtime variable injection not supported; use declared datasets');
  if(aiFull&&(!Object.keys(body).every(k=>['suiteId','scriptIds','environment'].includes(k))||!approvedEnvironment(body.environment)||
    (body.scriptIds!==undefined&&(!Array.isArray(body.scriptIds)||!body.scriptIds.length||body.scriptIds.length>1000))))throw Error('Invalid AI run selection');
  const suite=visibleSuite(body.suiteId);
  // Validate exact environment in the same submission that supplies the native runner's suite.
  // Never infer an environment from filenames, and never modify suite metadata to make a run eligible.
  if(aiFull&&(suite.env.length!==1||suite.env[0]!==body.environment))throw Error('Suite not explicitly assigned to the approved environment');
  const selected=p.selection(suite,body.scriptIds);
  if(!selected.length||aiFull&&(selected.length>1000||suite.count>1000))throw Error('Invalid selected scripts');
  p.config(project);
  const s={id:crypto.randomUUID(),suiteId:suite.id,suiteName:suite.name,suiteFile:suite.relativePath,env:suite.env.join(', '),debug:!aiFull&&body.debug===true,scriptIds:reviewed||aiFull?selected.map(x=>x.jestId):body.scriptIds||[],selectedCount:selected.length,totalCount:suite.count,scriptResults:[]};
  return store.enqueue(s,{suite,aiFull,...(aiFull?{aiFullApproval}:{})});
 };
 app.post('/api/run',(req,res)=>res.json(store.pub(submit(req.body))));
 const entry=id=>{const e=store.get(id);if(!e)throw Error('Run missing');return e;};
 const cancel=e=>{if(!store.cancelQueued(e)&&e.status.status==='running'){e.status.cancelled=true;e.controller.abort();e.resume?.();}};
 const aiEntry=(id,policy)=>{const e=entry(id);if(e.aiFull!==true||!policy||e.status.env!==policy.environment)throw Error('Not an approved AI full run');return e;};
 const aiSummary=e=>{
  const s=store.pub(e),rs=Array.isArray(s.scriptResults)?s.scriptResults:[];
  const result={runId:s.id,status:s.status,selectedCount:s.selectedCount,totalCount:s.totalCount,completedCount:rs.length,
   passCount:rs.filter(x=>x.status==='PASS').length,failCount:rs.filter(x=>x.status==='FAIL').length,cancelled:s.cancelled===true};
  if(Number.isInteger(s.exitCode))result.exitCode=s.exitCode;
  if(Number.isInteger(s.queuePosition)&&s.queuePosition>=1)result.queuePosition=s.queuePosition;
  return result;
 };
 app.use('/api/ai/full',reviewed?((req,res)=>res.status(403).json({error:'Owner-local reviewed session is not an AI Full scope'})):createAiFullGuard({engine:'db',projectRoot:project}));
 app.get('/api/ai/identity',(_,res)=>res.json({engine:'db',projectFingerprint:crypto.createHash('sha256').update(project,'utf8').digest('hex')}));
 app.post('/api/ai/full/list',(req,res)=>{
  if(!req.body||Object.keys(req.body).length!==1||!approvedEnvironment(req.body.environment)||req.body.environment!==req.aiFullPolicy?.environment)throw Error('Invalid AI list scope');
  const all=p.suites(project).filter(x=>x.active&&x.env.length===1&&x.env[0]===req.body.environment&&x.count>=1&&x.count<=1000);
  res.json({suites:all.slice(0,100).map(x=>({suiteId:x.id,scriptCount:x.count})),truncated:all.length>100});
 });
 app.post('/api/ai/full/run',(req,res)=>{if(!req.body||req.body.environment!==req.aiFullPolicy?.environment)throw Error('AI environment outside approved policy');res.json(aiSummary(submit(req.body,true,{port:req.socket.localPort,token:req.aiFullPolicy.aiToken})));});
 app.get('/api/ai/full/run/:id/status',(req,res)=>res.json(aiSummary(aiEntry(req.params.id,req.aiFullPolicy))));
 app.delete('/api/ai/full/run/:id',(req,res)=>{const e=aiEntry(req.params.id,req.aiFullPolicy);cancel(e);res.json(aiSummary(e));});
 store.installRoutes(app);
 app.get('/api/run/:id/status',(req,res)=>res.json(store.pub(entry(req.params.id))));
 app.get('/api/run/:id/stream',(req,res)=>store.stream(req,res,entry(req.params.id)));
 app.delete('/api/run/:id',(req,res)=>{cancel(entry(req.params.id));res.json({ok:true});});
 app.get('/api/run/:id/debug/state',(req,res)=>res.json(entry(req.params.id).debugState||{}));
 app.post('/api/run/:id/debug/:action',(req,res)=>{const e=entry(req.params.id);if(!['next','continue'].includes(req.params.action))throw Error('Invalid action');if(req.params.action==='continue')e.debugContinue=true;e.resume?.();res.json({ok:true});});
 app.get('/reports/pdf/:id',async(req,res,next)=>{try{const e=entry(req.params.id),f=e.status.reportHtmlFile;if(!f)throw Error('Report unavailable');const html=fs.readFileSync(path.join(dir,path.basename(f)),'utf8');res.type('pdf').attachment('database-report.pdf').send(await renderPdf(html));}catch{res.status(503).json({error:'PDF unavailable. Use HTML Print / Save PDF.'});}});
 app.use('/reports',express.static(dir,{dotfiles:'deny',index:false,setHeaders:res=>res.set('X-Content-Type-Options','nosniff')}));
 app.use((err,req,res,next)=>res.status(400).json({error:'Invalid database Studio request'}));return {app,store,submit};}
module.exports={studio};
