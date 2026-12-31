// Owner-local, programmatic-only transaction runner. Never import this from
// an unrestricted HTTP/MCP request handler or accept approval/datasets from an AI request.
// A pre-registered immutable owner-local Studio session may invoke this runner.
const fs=require('node:fs'),crypto=require('node:crypto'),v8=require('node:v8');
const p=require('./project'),e=require('./engine');
const VERSION=1,MAX_ROWS=10000,MAX_STEPS=20000,MAX_CAPTURE_BYTES=8*1024*1024;
const isRecord=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&[null,Object.prototype].includes(Object.getPrototypeOf(x));
const idPattern=/^[A-Za-z_][A-Za-z0-9_]*$/;
const safeKey=k=>idPattern.test(k)&&!['constructor','prototype','__proto__'].includes(k);
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const canonical=x=>JSON.stringify(x); // reviewed input order is intentionally significant
const fail=reason=>{const err=new Error(reason);err.kind=reason;throw err;};
const check=signal=>{if(signal?.aborted)fail('CANCELLED');};
function validEnv(v){return typeof v==='string'&&/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(v)&&!/(?:^|[._-])(?:prod(?:uction)?[0-9]*|live[0-9]*)(?:$|[._-])/i.test(v);}
function rowsOf(value){
 if(!Array.isArray(value)||!value.length||value.length>MAX_ROWS)throw Error('Invalid reviewed dataset');
 return value.map(row=>{
  if(!isRecord(row)||Object.keys(row).length>1000||Object.keys(row).some(k=>!safeKey(k))||
   Object.values(row).some(v=>v!==null&&!(typeof v==='string'&&Buffer.byteLength(v)<=100000)&&!(typeof v==='number'&&Number.isFinite(v))&&typeof v!=='boolean'))throw Error('Invalid reviewed dataset');
  return Object.fromEntries(Object.entries(row));
 });
}
// Conservative, non-executing lexical screening only; reviewed SQL and test-only
// database privileges remain the authority. Quoted text/comments do not supply binds.
function scrub(sql){
 return sql.replace(/--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|\[(?:\]\]|[^\]])*\]|\$([A-Za-z_]\w*)?\$[\s\S]*?\$\1\$/g,' ');
}
function statementType(sql){
 const body=scrub(sql).trim();
 if(!body||/;|\b(?:COMMIT|ROLLBACK|SAVEPOINT|TRUNCATE|CREATE|ALTER|DROP|GRANT|REVOKE|CALL|EXEC(?:UTE)?|NEXTVAL)\b/i.test(body))throw Error('Unsupported transaction statement');
 if(/^(?:SELECT|WITH)\b/i.test(body)&&/\bSELECT\b/i.test(body)&&!/\b(?:INSERT|UPDATE|DELETE|MERGE|INTO|FOR\s+UPDATE)\b/i.test(body))return 'read';
 if(/^(?:INSERT|UPDATE|DELETE|MERGE)\b/i.test(body)){
  if(/^(?:UPDATE|DELETE)\b/i.test(body)&&!/\bWHERE\b/i.test(body))throw Error('Unscoped update/delete');
  return 'write';
 }
 throw Error('Unsupported transaction statement');
}
function bindPlan(stmts,binding,rows,driver){
 const refs=stmts.map(sql=>{
  const text=scrub(sql);
  if(/\{\{/.test(sql))throw Error('Trusted execution requires static SQL and explicit binds');
  if(driver==='postgres')return [...new Set([...text.matchAll(/\$(\d+)\b/g)].map(m=>Number(m[1])))].sort((a,b)=>a-b);
  const rx=driver==='oracle'?/(?<!:):([A-Za-z_]\w*)/g:/(?<!@)@([A-Za-z_]\w*)/g;
  return [...new Set([...text.matchAll(rx)].map(m=>m[1]))];
 });
 const all=[...new Set(refs.flat())];
 if(!binding){
  if(all.length||rows.length!==1||Object.keys(rows[0]).length)throw Error('Dataset requires reviewed binding');
  return rows.map(()=>stmts.map(()=>undefined));
 }
 const spec=p.binding(binding);
 if(driver==='postgres'){
  if(spec.mode!=='positional'||all.length!==spec.order.length||spec.order.some((_,i)=>!all.includes(i+1))||
   // PG parameters are positional. Each statement may use a contiguous prefix only.
   refs.some(r=>r.some((v,i)=>v!==i+1)))throw Error('Invalid reviewed positional bindings');
  return rows.map(row=>{
   if(Object.keys(row).length!==spec.order.length||spec.order.some(k=>!Object.hasOwn(row,k)))throw Error('Dataset keys do not match binding');
   return refs.map(r=>r.length?spec.order.slice(0,r.length).map(k=>row[k]):undefined);
  });
 }
 if(spec.mode!=='named'||!all.length||all.some(k=>!safeKey(k)))throw Error('Invalid reviewed named bindings');
 return rows.map(row=>{
  if(Object.keys(row).length!==all.length||all.some(k=>!Object.hasOwn(row,k)))throw Error('Dataset keys do not match binding');
  return refs.map(r=>r.length?Object.fromEntries(r.map(k=>[k,row[k]])):undefined);
 });
}
function expectCounts(script,assertions,stmts,isWrite){
 const counts=Object.hasOwn(assertions,script.jestId)?assertions[script.jestId]:stmts.map(()=>script.expectedRows??null);
 if(!Array.isArray(counts)||counts.length!==stmts.length||counts.some(n=>n!==null&&(!Number.isSafeInteger(n)||n<0||n>MAX_ROWS)))throw Error('Invalid row assertions');
 if(isWrite&&(counts.some(n=>n===null)||!Object.hasOwn(assertions,script.jestId)))throw Error('Writable script requires explicit assertion per statement');
 return [...counts];
}
async function compile(project,suiteId,opts={}){
 project=fs.realpathSync(project);
 const configText=p.read(project,'synora.db.json'),suiteText=p.read(project,'suites/'+suiteId);
 const config=p.config(project),suite=p.suite(project,suiteId),environment=opts.environment;
 if(p.read(project,'synora.db.json')!==configText||p.read(project,'suites/'+suiteId)!==suiteText)throw Error('Project changed during review');
 if(!validEnv(environment)||suite.env.length!==1||suite.env[0]!==environment)throw Error('Explicit reviewed test environment required');
 if(opts.scriptIds!==undefined&&(!Array.isArray(opts.scriptIds)||!opts.scriptIds.length))throw Error('Explicit script selection cannot be empty');
 const selected=p.selection(suite,opts.scriptIds),ids=selected.map(s=>s.jestId);
 if(!ids.length||ids.length>1000)throw Error('Invalid reviewed selection');
 const writeScripts=opts.writeScripts??[],datasets=opts.datasets??{},assertions=opts.assertions??{};
 if(!Array.isArray(writeScripts)||new Set(writeScripts).size!==writeScripts.length||writeScripts.some(id=>!ids.includes(id))||
 !isRecord(datasets)||!isRecord(assertions)||[...Object.keys(datasets),...Object.keys(assertions)].some(id=>!ids.includes(id)))throw Error('Invalid reviewed script scope');
 const scriptPlans=[],metadata=[],fingerprints=[];
 function connection(alias,write,fullSql,timeoutMs){
  const def=alias&&Object.hasOwn(config.connections,alias)&&config.connections[alias];
  if(!def||def.allowWrite!==undefined&&typeof def.allowWrite!=='boolean'||write&&def.allowWrite!==true)throw Error('Connection outside reviewed write scope');
  // A read-only invocation never inherits a writable connection flag.
  const resolved={...structuredClone(def),allowWrite:write};const budgets=e.driverTimeouts(fullSql,timeoutMs,resolved.driver);
  return {alias,def:resolved,budgets};
 }
 for(const s of selected){
  const content=p.read(project,s.path),allowWrite=writeScripts.includes(s.jestId),dataFile=s.dataFile?p.read(project,s.dataFile):null;
  const info={id:s.jestId,write:allowWrite};
  if(/\.sql$/i.test(s.path)){
   const stmts=e.splitSQL(content);
   if(!stmts.length||stmts.length>MAX_STEPS)throw Error('No reviewed statements');
   const types=stmts.map(statementType),writes=types.includes('write');
   if(writes!==allowWrite||writes&&(types[0]!=='read'||types.at(-1)!=='read'||stmts.length<3))throw Error('Reviewed write requires read-before-write and read-after-write in one script');
   const target=connection(s.db||config.defaultConnection,writes,content,s.timeoutMs);
   if(Object.hasOwn(datasets,s.jestId)&&!s.binding)throw Error('Override requires declared binding');
   const rows=rowsOf(Object.hasOwn(datasets,s.jestId)?datasets[s.jestId]:await p.data(project,s));
   if(rows.length*stmts.length>MAX_STEPS)throw Error('Reviewed statement limit exceeded');
   const binds=bindPlan(stmts,s.binding,rows,target.def.driver),counts=expectCounts(s,assertions,stmts,writes);
   scriptPlans.push({s,kind:'sql',write:writes,target,stmts,types,binds,counts});
   metadata.push({...info,kind:'sql',aliases:[target.alias],statementCount:stmts.length,datasetCount:rows.length,assertions:counts});
   if(s.dataFile&&p.read(project,s.dataFile)!==dataFile)throw Error('Dataset changed during review');
   fingerprints.push({id:s.jestId,sql:hash(content),dataFile:dataFile===null?null:hash(dataFile),dataset:hash(canonical(rows)),target:target, binding:s.binding??null,counts});
  }else{
   if(allowWrite||Object.hasOwn(datasets,s.jestId)||Object.hasOwn(assertions,s.jestId))throw Error('Comparison is read-only and cannot override SQL datasets');
   const spec=JSON.parse(content);
   if(!Array.isArray(spec.test_cases)||!spec.test_cases.length||spec.test_cases.length>1000)throw Error('Invalid comparison cases');
   const comparisons=spec.test_cases.map(test=>{
    if(!isRecord(test.validation_query))throw Error('Invalid comparison query');
    let entries=Object.entries(test.validation_query);
    if(s.source_db||s.target_db){
     if(!s.source_db||!s.target_db||entries.length!==2||!Object.hasOwn(test.validation_query,'source')||!Object.hasOwn(test.validation_query,'target'))throw Error('Comparison requires explicit source/target queries');
     entries=[[s.source_db,test.validation_query.source],[s.target_db,test.validation_query.target]];
    }
    if(entries.length<2||entries.length>8||new Set(entries.map(([key])=>key)).size!==entries.length)throw Error('Comparison requires distinct reviewed routes');
    return entries.map(([alias,sql])=>{
     if(typeof sql!=='string'||sql.includes('{{'))throw Error('Comparison requires static SQL');
     const split=e.splitSQL(sql);
     if(split.length!==1||statementType(split[0])!=='read')throw Error('Comparison must be read-only');
     const db=connection(alias,false,sql,s.timeoutMs);
     bindPlan(split,undefined,[{}],db.def.driver);
     return {db,sql:split[0]};
    });
   });
   const stmtCount=comparisons.reduce((sum,list)=>sum+list.length,0);
   if(stmtCount>MAX_STEPS)throw Error('Reviewed statement limit exceeded');
   const aliases=[...new Set(comparisons.flatMap(list=>list.map(v=>v.db.alias)))];
   scriptPlans.push({s,kind:'comparison',write:false,comparisons});
   metadata.push({...info,kind:'comparison',aliases,statementCount:stmtCount,datasetCount:comparisons.length});
   fingerprints.push({id:s.jestId,sql:hash(content),aliases});
  }
 }
 // Bind all connection targets used by this plan, including non-secret env target
 // values. Never put credentials or target values into returned plan metadata.
 const aliases=[...new Set(metadata.flatMap(x=>x.aliases))],targets=aliases.map(alias=>{
  const def=config.connections[alias];
  return [alias,Object.entries(def.env).filter(([k])=>['host','port','database','user','connectString','server','service'].includes(k)).map(([k,v])=>[k,process.env[v]??null])];
 });
 if(p.read(project,'synora.db.json')!==configText||p.read(project,'suites/'+suiteId)!==suiteText)throw Error('Project changed during review');
 const projectFingerprint=hash(project),review={version:VERSION,projectFingerprint,suiteId,environment,scriptIds:ids,writeScripts:ids.filter(id=>writeScripts.includes(id)),scripts:metadata};
 // Individual paths/config bytes and immutable prepared values are bound; only
 // hashes of reviewed contents are surfaced. Execution does not reread scripts.
 const digest=hash(canonical([review,hash(configText),hash(suiteText),fingerprints,targets]));
 return {review:{...review,digest},scriptPlans,targets:new Map(targets)};
}
async function planTrustedSuite(project,suiteId,opts={}){
 return (await compile(project,suiteId,opts)).review;
}
function rawSnapshot(x,budget){
 if(!x||typeof x!=='object'||x.rows!==undefined&&!Array.isArray(x.rows)||x.affected!==undefined&&x.affected!==null&&(!Number.isSafeInteger(x.affected)||x.affected<0))fail('DRIVER_RESULT');
 const rows=x.rows??[];
 if(rows.length>MAX_ROWS)fail('RESULT_LIMIT');
 let bytes;try{bytes=v8.serialize(rows);}catch{fail('DRIVER_RESULT');}
 budget.bytes+=bytes.length;
 if(budget.bytes>MAX_CAPTURE_BYTES)fail('RESULT_LIMIT');
 return {rows:v8.deserialize(bytes),affected:x.affected??null};
}
function comparable(v,depth=0){
 if(depth>32)fail('DRIVER_RESULT');
 if(v===null||v===undefined)return [v===null?'null':'undefined'];
 if(typeof v==='number')return ['number',Object.is(v,-0)?'-0':String(v)];
 if(['string','boolean','bigint'].includes(typeof v))return [typeof v,String(v)];
 if(v instanceof Date)return ['date',String(v.getTime())];
 if(v instanceof Uint8Array)return ['bytes',Buffer.from(v).toString('base64')];
 if(Array.isArray(v))return ['array',v.map(x=>comparable(x,depth+1))];
 if(isRecord(v))return ['object',Object.keys(v).sort().map(k=>[k,comparable(v[k],depth+1)])];
 fail('DRIVER_RESULT');
}
function equalRows(a,b){
 // Compare typed rows as a multiset; avoid quadratic scans of larger results.
 if(a.length!==b.length)return false;
 const counts=new Map();
 for(const row of a){const key=canonical(comparable(row));counts.set(key,(counts.get(key)??0)+1);}
 for(const row of b){const key=canonical(comparable(row)),n=counts.get(key)??0;if(!n)return false;if(n===1)counts.delete(key);else counts.set(key,n-1);}
 return !counts.size;
}
async function runTrustedSuite(project,suiteId,opts={}){
 check(opts.signal);
 const {review,scriptPlans,targets}=await compile(project,suiteId,opts);
 // The owner must retain an exact independently reviewed plan. This is not a
 // grant, an AI token, or proof that a database is safe to write.
 if(!isRecord(opts.approval)||opts.approval.version!==VERSION||opts.approval.digest!==review.digest)throw Error('Trusted DB plan approval mismatch');
 if(opts.onRawResult!==undefined&&typeof opts.onRawResult!=='function'||opts.onResult!==undefined&&typeof opts.onResult!=='function'||opts.connect!==undefined&&typeof opts.connect!=='function'||opts.before!==undefined&&typeof opts.before!=='function')throw Error('Invalid owner-local hook');
 const connect=opts.connect??require('./drivers').connect,results=[];
 for(const [i,plan] of scriptPlans.entries()){
  if(opts.before){
    try{check(opts.signal);await opts.before(structuredClone(plan.s),i,scriptPlans.length);check(opts.signal);}
    catch{results.push({id:plan.s.jestId,name:plan.s.label,status:'FAIL',transactionStatus:'NOT_STARTED',error:'Reviewed run paused or cancelled before script',steps:[],durationMs:0,summary:'0 statements; FAIL'});break;}
  }
  if(opts.signal?.aborted){results.push({id:plan.s.jestId,name:plan.s.label,status:'FAIL',transactionStatus:'NOT_STARTED',error:'Cancelled before script',steps:[],durationMs:0,summary:'0 statements; FAIL'});break;}
  const started=Date.now(),adapters=new Map(),steps=[],raw=[],budget={bytes:0};
  const result={id:plan.s.jestId,name:plan.s.label,status:'PASS',steps,transactionStatus:'NOT_STARTED'};
  let commitStarted=false,rollbackFailed=false,committed=false,closeFailed=false;
  async function execute(db,sql,params,expected,statementIndex,datasetIndex,type){
   check(opts.signal);
   let adapter=adapters.get(db.alias);
   if(!adapter){
    if(targets.get(db.alias).some(([key,value])=>(process.env[db.def.env[key]]??null)!==value))fail('TARGET_CHANGED');
    adapter=await connect(structuredClone(db.def),{...db.budgets,signal:opts.signal,alias:db.alias});
    // Even an incomplete adapter must be tracked for best effort cleanup.
    if(adapter&&typeof adapter==='object')adapters.set(db.alias,adapter);
    result.transactionStatus='ACTIVE';
    if(!adapter||!['execute','commit','rollback','close'].every(k=>typeof adapter[k]==='function'))fail('DRIVER_CONTRACT');
   }
   check(opts.signal);const st=Date.now();
   const step={label:'Row '+(datasetIndex+1)+' / statement '+(statementIndex+1),db:db.alias,sql:'[not recorded]',rows:[]};
   steps.push(step);
   try{
    const output=await adapter.execute(sql,params);check(opts.signal);
    if(type==='read'&&!Array.isArray(output?.rows))fail('DRIVER_RESULT');
    const x=rawSnapshot(output,budget);
    const count=type==='write'?x.affected:x.rows.length;
    step.rowCount=count??0;
    if(type==='write'&&count===null)fail('DRIVER_RESULT');
    if(expected!==null&&expected!==undefined&&count!==expected)fail('ASSERTION');
    if(opts.onRawResult)raw.push({alias:db.alias,statementIndex,datasetIndex,...x});
    return x;
   }catch(error){step.error=error?.kind==='ASSERTION'?'Row count assertion failed':error?.kind==='CANCELLED'?'Cancelled':'Statement failed';throw error;}
   finally{step.durationMs=Date.now()-st;}
  }
  try{
   if(plan.kind==='sql'){
    for(const [ri,bindings] of plan.binds.entries())for(const [si,sql] of plan.stmts.entries())await execute(plan.target,sql,bindings[si],plan.counts[si],si,ri,plan.types[si]);
   }else{
    for(const [ri,queries] of plan.comparisons.entries()){
     const list=[];for(const [si,q] of queries.entries())list.push(await execute(q.db,q.sql,undefined,null,si,ri,'read'));
     if(list.some(x=>!equalRows(x.rows,list[0].rows)))fail('ASSERTION');
    }
   }
   check(opts.signal);
   commitStarted=true;
   for(const adapter of adapters.values())await adapter.commit();
   committed=true;result.transactionStatus='COMMITTED';check(opts.signal);
  }catch(err){
   result.status='FAIL';result.error=err?.kind==='ASSERTION'?'Data assertion failed':err?.kind==='CANCELLED'?'Cancelled':err?.kind==='RESULT_LIMIT'?'Raw result exceeds reviewed bounds':'Execution or transaction failed';
   if(!committed){
    for(const adapter of adapters.values())try{await adapter.rollback();}catch{rollbackFailed=true;}
    if(adapters.size)result.transactionStatus=commitStarted||rollbackFailed?'UNKNOWN':'ROLLED_BACK';
   }
  }finally{
   for(const adapter of adapters.values())try{await adapter.close();}catch{closeFailed=true;}
  }
  if(closeFailed){result.status='FAIL';result.error='Connection cleanup failed';}
  else if(committed&&opts.signal?.aborted){result.status='FAIL';result.error='Cancelled after commit';}
  // No raw output is delivered from an assertion/transaction/cancelled script.
  // The callback runs after commit+close. Its failure cannot undo a commit.
  if(result.status==='PASS'&&opts.onRawResult){
   try{check(opts.signal);await opts.onRawResult({scriptId:plan.s.jestId,steps:raw});check(opts.signal);}
   catch{result.status='FAIL';result.error=opts.signal?.aborted?'Cancelled after commit':'Private result sink failed after commit';}
  }
  result.durationMs=Date.now()-started;result.summary=steps.length+' statements; '+result.status;
  results.push(result);
  if(opts.onResult)try{await opts.onResult(structuredClone(result));}catch{result.status='FAIL';result.error='Private report sink failed';result.summary=steps.length+' statements; FAIL';}
  // Do not continue after a failed script: the caller can inspect committed
  // prior scripts and request a new reviewed run. Never replay writes.
  if(result.status==='FAIL')break;
 }
 return results;
}
module.exports={planTrustedSuite,runTrustedSuite};
