'use strict';
// Owner-local registration only. No module paths, provider keys, approval
// scopes, or raw rows may be supplied by HTTP, MCP or AI requests.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),v8=require('node:v8');
const {planTrustedSuite,runTrustedSuite}=require('./trusted');
const VERSION=1,MAX_SCOPE_BYTES=2*1024*1024,MAX_MODULE_BYTES=2*1024*1024,MAX_CAPTURE_BYTES=16*1024*1024;
const record=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&[null,Object.prototype].includes(Object.getPrototypeOf(v));
const hash=v=>crypto.createHash('sha256').update(v).digest('hex');
function check(ok,message){if(!ok)throw Error(message);}
function regularFile(input,max){
 check(typeof input==='string'&&input&&path.isAbsolute(input),'Owner-local absolute file path required');
 const f=path.resolve(input),st=fs.lstatSync(f);
 check(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&st.size<=max&&fs.realpathSync(f)===f,'Invalid owner-local review file');
 const fd=fs.openSync(f,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
 try{const before=fs.fstatSync(fd),bytes=fs.readFileSync(fd),after=fs.fstatSync(fd);
  check(before.isFile()&&before.nlink===1&&before.size<=max&&before.size===bytes.length&&before.mtimeMs===after.mtimeMs,'Owner-local file changed');
  return {file:f,bytes};
 }finally{fs.closeSync(fd);}
}
function readReviewScope(file){return JSON.parse(regularFile(path.resolve(file),MAX_SCOPE_BYTES).bytes.toString('utf8'));}
function validatedScope(scope){
 const keys=['environment','scriptIds','writeScripts','assertions','datasets'];
 check(record(scope)&&Object.keys(scope).every(k=>keys.includes(k)),'Explicit reviewed scope required');
 check(Array.isArray(scope.scriptIds)&&scope.scriptIds.length>0&&scope.scriptIds.length<=1000&&new Set(scope.scriptIds).size===scope.scriptIds.length&&scope.scriptIds.every(v=>typeof v==='string'&&v.length>0&&v.length<=500),'Explicit nonempty script selection required');
 return structuredClone(scope);
}
function providerIdentity(file,key){
 if(file===undefined&&key===undefined)return {mode:'native'};
 check(typeof key==='string'&&/^[A-Za-z][A-Za-z0-9_.-]{0,127}$/.test(key),'Explicit owner-local provider key required');
 check(typeof file==='string'&&/\.(?:cjs|js)$/.test(file),'Explicit owner-local provider module required');
 const m=regularFile(file,MAX_MODULE_BYTES);
 return {mode:'owner-local',key,file:m.file,fileHash:hash(m.bytes),pathHash:hash(m.file)};
}
function providerFingerprint(v){return v.mode==='native'?{mode:v.mode}:{mode:v.mode,key:v.key,moduleHash:v.fileHash,pathHash:v.pathHash};}
async function compile(review){
 check(record(review)&&Object.keys(review).every(k=>['project','suite','scope','providerFile','providerKey','approval'].includes(k)),'Invalid owner-local review arguments');
 check(typeof review.project==='string'&&review.project&&typeof review.suite==='string'&&review.suite,'Explicit project/suite required');
 const project=fs.realpathSync(path.resolve(review.project)),scope=validatedScope(review.scope);
 check(fs.statSync(project).isDirectory(),'Invalid review project');
 const provider=providerIdentity(review.providerFile,review.providerKey);
 const trusted=await planTrustedSuite(project,review.suite,scope);
 check(JSON.stringify(scope.scriptIds)===JSON.stringify(trusted.scriptIds),'Reviewed script order must match suite order');
 // Bind the exact trusted plan and module identity (including key and path).
 // The path, code, datasets and target values are not exposed in public output.
 const plan={version:VERSION,engine:'db',projectFingerprint:trusted.projectFingerprint,suiteId:trusted.suiteId,environment:trusted.environment,
  scriptIds:[...trusted.scriptIds],writeScripts:[...trusted.writeScripts],scripts:trusted.scripts,providerMode:provider.mode,
  digest:hash(JSON.stringify([VERSION,'db-reviewed-suite',trusted.digest,providerFingerprint(provider)]))};
 return {project,suite:review.suite,scope,provider,trusted,plan};
}
async function planReviewedSuite(review){return (await compile(review)).plan;}
function loadProvider(identity){
 if(identity.mode==='native')return {};
 const content=regularFile(identity.file,MAX_MODULE_BYTES);check(content.file===identity.file&&hash(content.bytes)===identity.fileHash,'Owner-local provider changed');
 // Explicit code authorization is a local operator act. The module can be
 // ordinary trusted Node code, not a sandbox; dependencies remain owner-owned.
 const resolved=require.resolve(identity.file);delete require.cache[resolved];
 const provider=require(resolved);
 check(hash(regularFile(identity.file,MAX_MODULE_BYTES).bytes)===identity.fileHash,'Owner-local provider changed during registration');
 check(record(provider)&&Object.keys(provider).every(k=>['version','key','connect','onSuiteRaw','onResult'].includes(k))&&
 provider.version===VERSION&&provider.key===identity.key&&typeof provider.connect==='function'&&
 (provider.onSuiteRaw===undefined||typeof provider.onSuiteRaw==='function')&&(provider.onResult===undefined||typeof provider.onResult==='function'),'Invalid owner-local provider registration');
 return {connect:provider.connect,onSuiteRaw:provider.onSuiteRaw,onResult:provider.onResult};
}
const sessions=new WeakSet();
function assertReviewedSession(session,project){
 check(sessions.has(session)&&session.project===fs.realpathSync(project),'Reviewed session required for exact project');
 return session;
}
async function createReviewedSession(review){
 const prepared=await compile(review),approval=review.approval;
 check(record(approval)&&Object.keys(approval).every(k=>['version','digest'].includes(k))&&approval.version===VERSION&&approval.digest===prepared.plan.digest,'Reviewed DB approval mismatch');
 const hooks=loadProvider(prepared.provider);let active=false;
 const session={
  project:prepared.project,suiteId:prepared.suite,environment:prepared.plan.environment,
  scriptIds:Object.freeze([...prepared.plan.scriptIds]),selectedCount:prepared.plan.scriptIds.length,
  providerMode:prepared.provider.mode,
  // No caller can alter project, suite, scope, module or approved selection.
  async run(opts={}){
   check(record(opts)&&Object.keys(opts).every(k=>['signal','before','onResult'].includes(k))&&
    (!opts.before||typeof opts.before==='function')&&(!opts.onResult||typeof opts.onResult==='function'),'Invalid reviewed run hooks');
   check(!active,'Reviewed session already running');active=true;
   const raw=[];let bytes=0;
   try{
    const refreshed=await compile({project:prepared.project,suite:prepared.suite,scope:prepared.scope,
      ...(prepared.provider.mode==='owner-local'?{providerFile:prepared.provider.file,providerKey:prepared.provider.key}:{})});
    check(refreshed.plan.digest===prepared.plan.digest,'Reviewed DB inputs changed');
    const results=await runTrustedSuite(prepared.project,prepared.suite,{...prepared.scope,
     approval:{version:prepared.trusted.version,digest:prepared.trusted.digest},
     connect:hooks.connect,signal:opts.signal,before:opts.before,
     ...(hooks.onSuiteRaw?{onRawResult(capture){const snapshot=v8.serialize(capture);bytes+=snapshot.length;check(bytes<=MAX_CAPTURE_BYTES,'Private capture limit');raw.push(snapshot);}}:{}),
     ...(hooks.onResult||opts.onResult?{async onResult(result){if(hooks.onResult)await hooks.onResult(structuredClone(result));if(opts.onResult&&(!hooks.onSuiteRaw||result.id!==prepared.plan.scriptIds.at(-1)))await opts.onResult(structuredClone(result));}}:{})
    });
    // Capture is owner-local and delivered only after every selected script has
    // committed and closed. A sink failure after commit must not claim rollback.
    if(results.length===prepared.plan.scriptIds.length&&results.every(r=>r.status==='PASS'&&r.transactionStatus==='COMMITTED')&&hooks.onSuiteRaw){
     try{
      check(!opts.signal?.aborted,'Cancelled');await hooks.onSuiteRaw(raw.map(b=>v8.deserialize(b)));check(!opts.signal?.aborted,'Cancelled');
     }catch{
      const last=results.at(-1);last.status='FAIL';last.error='Private result sink failed after commit';last.summary=last.steps.length+' statements; FAIL';
     }
    }
    // Defer the final visible verdict until the aggregate private sink has
    // finished; it can fail after commit, and must not leave a stale PASS.
    if(hooks.onSuiteRaw&&opts.onResult&&results.at(-1)?.id===prepared.plan.scriptIds.at(-1)){
     const last=results.at(-1);
     try{await opts.onResult(structuredClone(last));}
     catch{last.status='FAIL';last.error='Private report sink failed after execution';last.summary=last.steps.length+' statements; FAIL';}
    }
    return results;
   }finally{for(const b of raw)b.fill(0);raw.length=0;active=false;}
  }
 };
 sessions.add(session);return Object.freeze(session);
}
module.exports={readReviewScope,planReviewedSuite,createReviewedSession,assertReviewedSession};
