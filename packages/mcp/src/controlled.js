import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {performance} from 'node:perf_hooks';

const engines=['api','web','db','master','mobile'];
export const trialWriters=Object.freeze({
  api:'api_write_request',web:'web_write_flow',db:'db_write_script',
  master:'master_save_workflow',mobile:'mobile_save_yaml'
});
const envs=new Set(['synthetic','sandbox','dev','sit','qa','uat']);
const verificationTypes=new Set(['live-readonly','isolated-runtime','simulated','none']);
const eligible=new Set(['live-readonly','isolated-runtime']);
const hash=b=>createHash('sha256').update(b).digest('hex');
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.getPrototypeOf(v)===Object.prototype;
const fail=()=>{throw Error('AI control policy rejected');};
function exact(v,keys,required){
  if(!object(v)||Object.keys(v).some(k=>!keys.includes(k))||required.some(k=>!Object.hasOwn(v,k)))fail();
}
function privateFile(st,maxSize){
  if(typeof process.getuid!=='function'||!st.isFile()||st.nlink!==1||st.uid!==process.getuid()||(st.mode&0o077)!==0||st.size>maxSize)fail();
}
export function readPolicy(file){
  if(typeof file!=='string'||!path.isAbsolute(file)||!file.endsWith('.local.json')||
      fs.realpathSync(file)!==file)fail();
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{
    const before=fs.fstatSync(fd);privateFile(before,128*1024);
    const bytes=fs.readFileSync(fd);if(bytes.length>128*1024)fail();
    const after=fs.lstatSync(file);privateFile(after,128*1024);
    if(before.ino!==after.ino||before.dev!==after.dev||before.size!==bytes.length||before.mtimeMs!==after.mtimeMs)fail();
    return {data:JSON.parse(bytes.toString('utf8')),digest:hash(bytes),dev:before.dev,ino:before.ino};
  }finally{fs.closeSync(fd);}
}
function loadPolicy(file,root){
  const snapshot=readPolicy(file),d=snapshot.data;
  exact(d,['version','projectRoot','environment','approvedTestEnvironment','maxTrials','proofTtlSeconds','engines'],
    ['version','projectRoot','environment','approvedTestEnvironment','engines']);
  if(d.version!==1||d.projectRoot!==root||!envs.has(d.environment)||d.approvedTestEnvironment!==true||
    !object(d.engines)||Object.keys(d.engines).some(e=>!engines.includes(e)||!object(d.engines[e])))fail();
  const maxTrials=d.maxTrials??10,ttl=d.proofTtlSeconds??300;
  if(!Number.isInteger(maxTrials)||maxTrials<1||maxTrials>50||!Number.isInteger(ttl)||ttl<30||ttl>600)fail();
  return {...snapshot,maxTrials,ttl};
}
function safeSummary(summary){
  // Providers return reason codes, booleans and aggregate numbers, not target URLs,
  // identifiers, rows, credentials, payloads or screenshots. Drop unexpected structures.
  if(!object(summary))return {};
  return Object.fromEntries(Object.entries(summary).slice(0,25).filter(([k,v])=>
    /^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(k)&&
    ((typeof v==='number'&&Number.isFinite(v)&&Math.abs(v)<=1e9)||typeof v==='boolean'||
    (typeof v==='string'&&/^[A-Za-z][A-Za-z0-9_-]{0,79}$/.test(v)))));
}
export function auditFile(file,event){
  const dest=file+'.audit.local.jsonl';
  const fd=fs.openSync(dest,fs.constants.O_WRONLY|fs.constants.O_APPEND|fs.constants.O_CREAT|fs.constants.O_NOFOLLOW,0o600);
  try{
    privateFile(fs.fstatSync(fd),8*1024*1024);
    const before=fs.fstatSync(fd),target=fs.lstatSync(dest);
    if(before.ino!==target.ino||before.dev!==target.dev)fail();
    fs.writeSync(fd,JSON.stringify({time:new Date().toISOString(),...event})+'\n');
  }finally{fs.closeSync(fd);}
}
export function createController({root,policyFile,monotonicNow=()=>performance.now()}){
  const policy=loadPolicy(policyFile,root);
  let attempts=0,busy=false;
  const proofs=new Map();
  const sessionId=randomUUID();
  const now=monotonicNow;
  function current(){
    const check=readPolicy(policyFile);
    if(check.digest!==policy.digest||check.dev!==policy.dev||check.ino!==policy.ino||fs.realpathSync(root)!==root){
      proofs.clear();fail();
    }
  }
  function sweep(){for(const [id,p] of proofs)if(p.expires<=now())proofs.delete(id);}
  function audit(event){auditFile(policyFile,{sessionId,...event});}
  // Ensure an operator-readable protected audit trail can be created before any execution.
  audit({event:'SESSION_STARTED',environment:policy.data.environment});
  function blocked(reason){return {status:'BLOCKED',verification:'none',summary:{reason},canCommit:false};}
  return {
    status(){
      current();sweep();
      return {mode:'test-record',environment:policy.data.environment,attempts,remainingTrials:policy.maxTrials-attempts,
        proofTtlSeconds:policy.ttl,busy,pendingProofs:proofs.size,
        enabledEngines:engines.filter(e=>policy.data.engines[e]?.enabled===true),
        overwriteAllowed:false,simulatedCommitAllowed:false};
    },
    async run({engine,projectRoot,writer,provider,draft}){
      current();sweep();
      if(busy)return blocked('TRIAL_BUSY');
      if(attempts>=policy.maxTrials)return blocked('TRIAL_BUDGET_EXHAUSTED');
      if(policy.data.engines[engine]?.enabled!==true)return blocked('ENGINE_DISABLED');
      if(!object(draft)||draft.overwrite===true||Object.hasOwn(draft,'expectedSha256'))return blocked('NEW_ARTIFACT_ONLY');
      const canonical=structuredClone(draft),encoded=JSON.stringify(canonical);
      if(Buffer.byteLength(encoded)>128*1024)return blocked('DRAFT_TOO_LARGE');
      if(!writer.validate(canonical))return blocked('INVALID_DRAFT');
      if(fs.realpathSync(projectRoot)!==projectRoot)return blocked('PROJECT_CHANGED');
      const draftSha256=hash(encoded),trialId=randomUUID();
      busy=true;attempts++;
      try{
        audit({event:'TRIAL_START',engine,trialId,draftSha256});
        const result=await provider({projectRoot,writeTool:writer.name,draft:structuredClone(canonical),
          policy:structuredClone(policy.data.engines[engine])});
        current();
        if(!result||!['PASS','FAIL','BLOCKED'].includes(result.status)||!verificationTypes.has(result.verification))
          return blocked('UNVERIFIED_PROVIDER_RESULT');
        const summary=safeSummary(result.summary);
        const canCommit=result.status==='PASS'&&eligible.has(result.verification);
        audit({event:'TRIAL_RESULT',engine,trialId,draftSha256,status:result.status,verification:result.verification,canCommit});
        if(canCommit){
          proofs.set(trialId,{engine,writer,draft:canonical,draftSha256,verification:result.verification,expires:now()+policy.ttl*1000,projectRoot});
          return {status:'PASS',verification:result.verification,summary,canCommit:true,trialId,draftSha256,expiresInSeconds:policy.ttl};
        }
        // FAIL/BLOCKED/simulated PASS never issues a usable write token.
        return {status:result.status,verification:result.verification,summary,canCommit:false};
      }catch{return blocked('TRIAL_REJECTED_OR_POLICY_CHANGED');}
      finally{busy=false;}
    },
    async commit(engine,trialId){
      current();sweep();
      if(busy)return {saved:false,reason:'TRIAL_BUSY'};
      const proof=proofs.get(trialId);
      if(!proof||proof.engine!==engine)return {saved:false,reason:'PROOF_MISSING_EXPIRED_OR_WRONG_ENGINE'};
      // Consume before invoking writer; stale/colliding targets cannot be retried on the same proof.
      proofs.delete(trialId);busy=true;
      try{
        if(fs.realpathSync(proof.projectRoot)!==proof.projectRoot||hash(JSON.stringify(proof.draft))!==proof.draftSha256||
           !proof.writer.validate(proof.draft))return {saved:false,reason:'DRAFT_OR_PROJECT_CHANGED'};
        audit({event:'COMMIT_START',engine,trialId,draftSha256:proof.draftSha256});
        const result=await proof.writer.handler(structuredClone(proof.draft));
        if(!object(result)||result.saved===false||result.created===false||result.overwritten===true)return {saved:false,reason:'WRITER_REJECTED'};
        let auditRecorded=true;
        try{audit({event:'COMMIT_SAVED',engine,trialId,draftSha256:proof.draftSha256,verification:proof.verification});}
        catch{auditRecorded=false;}
        return {saved:true,verification:proof.verification,draftSha256:proof.draftSha256,auditRecorded};
      }catch{return {saved:false,reason:'DESTINATION_EXISTS_OR_WRITE_REJECTED'};}
      finally{busy=false;}
    }
  };
}
