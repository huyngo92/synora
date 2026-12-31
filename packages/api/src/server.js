'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawn}=require('node:child_process');
const express=require('express');
const {readBranding}=require('@synora-test/core/config');
const {localOnly}=require('@synora-test/core/http');
const {createAiFullGuard}=require('@synora-test/core/ai-full');
const {mountStudio,renderPdf}=require('@synora-test/studio');
const allure=require('@synora-test/core/allure');
const M=require('./model'),R=require('./report');
const {runCollection,discoverCollections}=require('./run');
const ID=/^[a-f0-9-]{36}$/;
// An optional Excel adapter is a trusted, programmatic local host extension. It receives
// the normalized report only, never a raw Bruno report or secret environment values.
function makeServer({project=process.cwd(),brunoExecutable='bru',maxParallel=5,reportAdapter,responseProvider}={}){
  if(responseProvider!==undefined)throw Error('Raw responses require the owner-local runCollection API');
  if(reportAdapter!==undefined&&typeof reportAdapter?.excel!=='function')throw Error('Invalid local report adapter');
  project=fs.realpathSync(project);M.safe(project,project,'dir');
  const brand=readBranding(project);if(brand.insecureTLS||process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0')throw Error('TLS verification must remain enabled');if(brand.footer==='Synora Web Studio')brand.footer='Synora API Studio';
  const results=path.join(project,'test-results');if(!fs.existsSync(results))fs.mkdirSync(results,{mode:0o700});
  M.safe(project,results,'dir');
  const history=path.join(results,'history.json'),runs=new Map(),queue=[];
  if(fs.existsSync(history)){
    const list=M.read(results,history);if(!Array.isArray(list))throw Error('Invalid history');
    for(const s of list){if(!s||!ID.test(s.id)||!['queued','running','done','error'].includes(s.status))continue;if(['queued','running'].includes(s.status)){s.status='error';s.interrupted=true;s.endedAt=new Date().toISOString()}runs.set(s.id,{status:s,lines:[]})}
  }
  function atomic(file,content){M.safe(project,results,'dir');const temp=path.join(results,'.tmp-'+crypto.randomUUID());try{fs.writeFileSync(temp,content,{mode:0o600,flag:'wx'});if(fs.existsSync(file))M.safe(results,file);fs.renameSync(temp,file)}finally{if(fs.existsSync(temp))fs.unlinkSync(temp)}}
  function list(){return [...runs.values()].sort((a,b)=>b.status.queuedAt.localeCompare(a.status.queuedAt))}
  function persist(){atomic(history,JSON.stringify(list().map(r=>r.status),null,2))}
  const file=(id,ext)=>path.join(results,id+'.'+ext);
  const active=e=>['queued','running'].includes(e.status.status);
  const status=e=>({...e.status,queuePosition:e.status.status==='queued'?queue.indexOf(e.status.id)+1:undefined});
  const append=(e,line)=>{e.lines.push(line);if(e.lines.length>5000)e.lines.shift()};
  function getLines(e){if(e.lines.length)return e.lines;try{return fs.readFileSync(M.safe(results,file(e.status.id,'log')),'utf8').split('\n')}catch{return []}}
  function finish(e){e.process=null;e.status.endedAt=new Date().toISOString();try{atomic(file(e.status.id,'log'),e.lines.join('\n'));persist()}catch{}pump()}
  function pump(){while([...runs.values()].filter(e=>e.status.status==='running').length<maxParallel&&queue.length){const e=runs.get(queue.shift());if(e?.status.status==='queued')void launch(e)}}
  function complete(e,code,rawDir,rawPath){
    return (async()=>{
      const s=e.status;s.exitCode=Number.isInteger(code)?code:null;
      try{
        if(s.cancelled){s.status='error';append(e,'Run cancelled');return}
        let data;try{data=M.normalizeReport(M.read(rawDir,rawPath),s.collectionName,s.environment,e.source)}catch{}
        if(!data||!data.totalRequests){s.status='error';append(e,'Bruno did not produce request results. Check collection setup and local CLI.');return}
        fs.rmSync(rawDir,{recursive:true,force:true});rawDir=undefined;
        const {groups,...summary}=data;s.summary=summary;const outcome=code===0||summary.failCount||summary.errorCount?'done':'error';
        // A non-zero exit with no failed requests is an infrastructure error.
        
        atomic(file(s.id,'json'),JSON.stringify(data));s.reportJsonPath='/reports/'+s.id+'.json';
        atomic(file(s.id,'html'),R.html(data,brand));s.reportHtmlPath='/reports/'+s.id+'.html';s.reportPdfPath='/api/run/'+s.id+'/pdf';
        const xlsx=file(s.id,'xlsx');try{
          const format=await require('./local-extension').writeExcel(xlsx,data,reportAdapter,{
            owner:e.source?.owner?.slice()||[],startedAt:s.startedAt,endedAt:new Date().toISOString(),evidence:s.id+'.html'
          });
          if(reportAdapter&&format==='standard')append(e,'Custom Excel report unavailable; using standard format');
          s.reportExcelPath='/reports/'+s.id+'.xlsx';
        }catch{append(e,'Excel report unavailable')}
        if(allure.writeAllure(results,s.id,'api',R.cases(data,s),{label:'API collection',runner:'Bruno',environment:s.environment||'Default'}))s.allureReportPath='/reports/allure/'+s.id+'/allure.html';
        append(e,'Results: '+summary.passCount+' passed, '+summary.failCount+' failed, '+summary.errorCount+' errors');s.status=s.cancelled?'error':outcome;
      }catch{append(e,'Report generation failed');s.status='error'}finally{if(rawDir)fs.rmSync(rawDir,{recursive:true,force:true});finish(e)}
    })()
  }
  async function launch(e){
    const s=e.status;s.status='running';s.startedAt=new Date().toISOString();append(e,'Starting Bruno collection');try{persist()}catch{}
    let temp,raw;try{
      if(readBranding(project).insecureTLS||process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0')throw Error('TLS verification required');
      const c=M.listCollections(project).find(x=>x.id===s.collectionId);if(!c)throw Error('Unavailable');
      temp=fs.mkdtempSync(path.join(results,'.bruno-'));raw=path.join(temp,'report.json');
      const args=M.argsFor(project,c,e.config,raw);e.source={dir:c.dir,review:allure.reviewedTitle,owner:c.owner};
      const childEnv={...process.env};delete childEnv.NODE_TLS_REJECT_UNAUTHORIZED;delete childEnv.SYNORA_AI_FULL_POLICY;
      e.process=spawn(brunoExecutable,args,{cwd:c.dir,env:childEnv,stdio:['ignore','pipe','pipe'],shell:false});e.config=null;
      let completed=false,timer;const close=code=>{if(completed)return;completed=true;clearTimeout(timer);void complete(e,code,temp,raw)};
      let buffered='';e.process.stdout.on('data',buf=>{buffered+=buf.toString();if(buffered.length>65536)buffered=buffered.slice(-65536);const lines=buffered.split('\n');buffered=lines.pop();for(const line of lines){const m=line.match(/\(([1-5]\d\d)[^)]*\)\s*-\s*(\d+)\s*ms/);if(m)append(e,'Request completed: HTTP '+m[1]+' · '+m[2]+' ms')}});
      e.process.stderr.on('data',()=>{});e.process.on('error',()=>close(null));e.process.on('close',close);
      timer=setTimeout(()=>{append(e,'Run deadline exceeded');e.process?.kill('SIGTERM');setTimeout(()=>e.process?.kill('SIGKILL'),3000).unref()},30*60*1000).unref();
    }catch{e.config=null;append(e,'Invalid collection setup or unavailable Bruno CLI');if(temp)fs.rmSync(temp,{recursive:true,force:true});s.status='error';finish(e)}
  }
  const app=express();app.disable('x-powered-by');app.use(localOnly);app.use(express.json({limit:'128kb'}));
  app.use('/api/ai/full',createAiFullGuard({engine:'api',projectRoot:project}));
  app.get('/assets/api-legacy.css',(_q,r)=>r.sendFile(path.resolve(__dirname,'../public/assets/api-legacy.css')));
  mountStudio(app,{project,branding:brand,toolLabel:'API Studio',engineLabel:'Bruno · REST / SOAP',runnerHtml:path.resolve(__dirname,'../public/runner.html')});
  const getC=(q,r)=>{const c=M.listCollections(project).find(x=>x.id===q.params.id);if(!c)r.status(404).json({error:'Collection not found'});return c};
  const getE=(q,r)=>{const e=runs.get(q.params.id);if(!e)r.status(404).json({error:'Run not found'});return e};
  app.get('/api/ai/identity',(_q,r)=>r.json({engine:'api',projectFingerprint:crypto.createHash('sha256').update(project).digest('hex')}));
  app.get('/api/collections',(_q,r)=>r.json(M.listCollections(project).map(M.publicCollection)));
  for(const [route,key] of [['folders','folders'],['data-files','dataFiles'],['count','taskCount']])app.get('/api/collections/:id/'+route,(q,r)=>{const c=getC(q,r);if(c){const x=M.info(project,c)[key];r.json(key==='taskCount'?{taskCount:x}:x)}});
  app.get('/api/collections/:id/envs',(q,r)=>{const c=getC(q,r);if(c)r.json(c.environments)});
  app.patch('/api/collection-meta',(q,r)=>{
    const c=M.listCollections(project).find(x=>x.id===q.body?.id);if(!c)return r.status(404).json({error:'Collection not found'});
    const owner=q.body.owner;if(!Array.isArray(owner)||owner.length>30||owner.some(o=>typeof o!=='string'||o.length>100||/[\x00-\x1f]/.test(o)))return r.status(400).json({error:'Invalid owners'});
    const p=M.safe(project,path.join(c.dir,'bruno.json')),data=M.read(project,p),tmp=path.join(c.dir,'.metadata-'+crypto.randomUUID());
    try{data.synora={...data.synora,owner};fs.writeFileSync(tmp,JSON.stringify(data,null,2)+'\n',{mode:0o600,flag:'wx'});fs.renameSync(tmp,p)}finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp)}
    r.json({...M.publicCollection(c),owner});
  });
  // Full Access has a separate native entry point: the exact operator environment
  // is required and raw user-facing status/configuration is never returned here.
  function aiStatus(e){
    const s=status(e),out={id:s.id,status:s.status};
    if(s.cancelled===true)out.cancelled=true;if(s.interrupted===true)out.interrupted=true;
    if(s.exitCode===null||Number.isInteger(s.exitCode)&&Math.abs(s.exitCode)<=255)out.exitCode=s.exitCode;
    if(Number.isInteger(s.queuePosition)&&s.queuePosition>=0&&s.queuePosition<=100)out.queuePosition=s.queuePosition;
    if(s.summary&&typeof s.summary==='object'){
      const summary={};
      for(const k of ['totalRequests','passCount','failCount','errorCount','passRate','totalDuration'])if(Number.isFinite(s.summary[k])&&s.summary[k]>=0&&s.summary[k]<=(k==='passRate'?100:1_000_000_000))summary[k]=s.summary[k];
      if(Object.keys(summary).length)out.summary=summary;
    }
    return out;
  }
  function aiConfig(body,policy){
    if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!['collectionId','environment','insecure','taskFilter','dataFilePath','iterationCount','parallel'].includes(k)))throw Error();
    if(typeof body.collectionId!=='string'||! /^[A-Za-z0-9_-]{1,500}$/.test(body.collectionId)||typeof body.environment!=='string'||body.environment.length>100||/[\x00-\x1f\x7f]/.test(body.environment)||body.insecure!==false)throw Error();
    if(!policy||policy.enabled!==true||typeof policy.environment!=='string'||body.environment!==policy.environment)throw Error();
    if(body.environment===''&&policy.allowNoEnvironment!==true)throw Error();
    const maxIterations=policy.maxIterations===undefined?100:policy.maxIterations;
    if(!Number.isInteger(maxIterations)||maxIterations<1||maxIterations>10000)throw Error();
    for(const k of ['taskFilter','dataFilePath'])if(body[k]!==undefined&&(typeof body[k]!=='string'||!body[k]||body[k].length>400||/[\x00-\x1f\x7f]/.test(body[k])))throw Error();
    if(body.parallel!==undefined&&typeof body.parallel!=='boolean')throw Error();
    if(body.dataFilePath&&(!Number.isInteger(body.iterationCount)||body.iterationCount<1||body.iterationCount>maxIterations))throw Error();
    if(!body.dataFilePath&&(body.iterationCount!==undefined||body.parallel===true))throw Error();
    return {...body};
  }
  function enqueue(q,r,aiFull=false){
    if(q.body&&['responseProvider','reportAdapter','capture','requestPaths','includeHeaders','rawResponse'].some(k=>Object.hasOwn(q.body,k)))return r.status(400).json({error:'Owner-local providers are not available over HTTP'});
    let cfg;try{cfg=aiFull?aiConfig(q.body,q.aiFullPolicy):q.body||{}}catch{return r.status(400).json({error:'Invalid API Full execution arguments'})}
    if(!cfg||typeof cfg!=='object'||Array.isArray(cfg)||Object.entries(cfg).some(([k,v])=>/^(insecure|insecure[-_]?tls|ignore[-_]?https[-_]?errors|rejectUnauthorized|verifySsl|verifyTLS)$/i.test(k)&&(k==='insecure'?v!==false&&v!==undefined:true)))return r.status(400).json({error:'TLS verification required'});
    const c=M.listCollections(project).find(x=>x.id===cfg.collectionId);
    if(!c)return r.status(404).json({error:'Collection not found'});
    if(queue.length>=100)return r.status(429).json({error:'Queue full'});
    try{M.argsFor(project,c,cfg,'report.json')}catch{return r.status(400).json({error:'Invalid collection scope, environment, data or unsafe project file'})}
    const id=crypto.randomUUID(),now=new Date().toISOString(),e={status:{id,status:'queued',queuedAt:now,startedAt:now,collectionId:c.id,collectionName:c.name,collectionPath:c.relativePath,environment:cfg.environment||'',taskFilter:cfg.taskFilter||'',dataFilePath:cfg.dataFilePath||'',iterationCount:cfg.iterationCount,parallel:cfg.parallel===true,insecure:cfg.insecure===true},lines:[],config:cfg,aiFull};
    runs.set(id,e);queue.push(id);append(e,'Run queued');persist();pump();r.json(aiFull?aiStatus(e):status(e));
  }
  app.post('/api/run',(q,r)=>enqueue(q,r));
  app.post('/api/ai/full/run',(q,r)=>enqueue(q,r,true));
  const getAiE=(q,r)=>{const e=runs.get(q.params.id);if(!e||e.aiFull!==true){r.status(404).json({error:'Full run not found'});return null}return e};
  app.get('/api/ai/full/run/:id/status',(q,r)=>{const e=getAiE(q,r);if(e)r.json(aiStatus(e))});
  app.get('/api/runs',(_q,r)=>r.json(list().map(status)));
  app.get('/api/history',(_q,r)=>r.json({runs:list().map(status),maxParallel,running:list().filter(e=>e.status.status==='running').length,queued:queue.length}));
  app.get('/api/run/:id/status',(q,r)=>{const e=getE(q,r);if(e)r.json(status(e))});
  app.get('/api/run/:id/log',(q,r)=>{const e=getE(q,r);if(e)r.json({status:status(e),lines:getLines(e)})});
  app.get('/api/run/:id/results',(q,r)=>{const e=getE(q,r);if(e)try{r.json(M.read(results,file(e.status.id,'json')))}catch{r.json({groups:[]})}});
  app.get('/api/run/:id/stream',(q,r)=>{
    const e=getE(q,r);if(!e)return;r.set({'Content-Type':'text/event-stream','Cache-Control':'no-store','Connection':'keep-alive'});r.flushHeaders();let sent=0,last='';
    const tick=()=>{const lines=getLines(e);for(;sent<lines.length;sent++)r.write('data: '+JSON.stringify(lines[sent])+'\n\n');const s=JSON.stringify(status(e));if(s!==last){last=s;r.write('event: status\ndata: '+s+'\n\n')}if(!active(e)){r.write('event: done\ndata: '+s+'\n\n');clearInterval(timer);r.end()}};
    const timer=setInterval(tick,250);q.on('close',()=>clearInterval(timer));tick()
  });
  function cancel(e,r){if(!e)return;if(active(e)){e.status.cancelled=true;if(e.status.status==='queued'){e.status.status='error';e.config=null;const i=queue.indexOf(e.status.id);if(i>=0)queue.splice(i,1);append(e,'Cancelled before start');finish(e)}else if(e.process){e.process.kill('SIGTERM');setTimeout(()=>e.process?.kill('SIGKILL'),3000).unref()}}r.json({ok:true})}
  app.delete('/api/run/:id',(q,r)=>cancel(getE(q,r),r));
  app.delete('/api/ai/full/run/:id',(q,r)=>cancel(getAiE(q,r),r));
  function remove(id){const e=runs.get(id);if(!e||active(e)||!ID.test(id))return false;for(const ext of ['json','html','xlsx','log'])try{fs.unlinkSync(M.safe(results,file(id,ext)))}catch{}allure.removeAllure(results,id);runs.delete(id);persist();return true}
  app.delete('/api/history/:id',(q,r)=>{const e=getE(q,r);if(!e)return;if(active(e))return r.status(409).json({error:'Active run'});r.json({ok:remove(q.params.id)})});
  app.post('/api/history/delete',(q,r)=>{const ids=q.body?.all===true?list().filter(e=>!active(e)).map(e=>e.status.id):Array.isArray(q.body?.ids)?q.body.ids.filter(id=>typeof id==='string'):[];const deleted=[],skipped=[];for(const id of ids)(remove(id)?deleted:skipped).push(id);r.json({deleted,skipped})});
  app.get('/reports/:name',(q,r)=>{const match=/^([a-f0-9-]{36})\.(json|html|xlsx)$/.exec(q.params.name);if(!match||!runs.has(match[1]))return r.status(404).end();try{r.sendFile(M.safe(results,file(match[1],match[2])))}catch{r.status(404).end()}});
  app.get('/reports/allure/:id/allure.html',async(q,r)=>{const e=getE(q,r);if(!e)return;try{if(!allure.allureReady(results,e.status.id))throw Error();r.sendFile(M.safe(results,await allure.generateAllure(results,e.status.id)))}catch{r.status(503).json({error:'Allure 3 unavailable; use the HTML report'})}});
  app.get('/api/run/:id/pdf',async(q,r)=>{const e=getE(q,r);if(!e)return;try{const h=fs.readFileSync(M.safe(results,file(e.status.id,'html')),'utf8');r.attachment(e.status.id+'.pdf').type('application/pdf').send(await renderPdf(h))}catch{r.status(503).json({error:'PDF unavailable; open HTML report and use Print / Save as PDF'})}});
  app.use((err,_q,r,_next)=>r.status(err.status===400?400:500).json({error:'Request could not be completed'}));
  return {app,runs,results,project};
}
module.exports={makeServer,runCollection,discoverCollections};
