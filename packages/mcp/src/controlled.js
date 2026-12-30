import {hasLocalProviderOption} from './local-boundary.js';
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
    !object(d.engines)||Object.keys(d.engines).some(e=>!engines.includes(e)||!object(d.engines[e])||hasLocalProviderOption(d.engines[e])))fail();
  const maxTrials=d.maxTrials??10,ttl=d.proofTtlSeconds??300;
  if(!Number.isInteger(maxTrials)||maxTrials<1||maxTrials>50||!Number.isInteger(ttl)||ttl<30||ttl>600)fail();
  return {...snapshot,maxTrials,ttl};
}
// The wire summary is an explicit compatibility contract, not an arbitrary
// provider result. A raw row, token or customer identifier can be a short
// alphanumeric string or number, so format checks alone are not redaction.
const metricFields={
 api:['requestCount','expectedStatus','observedStatus','durationMs'],
 web:['steps','completed','assertionsPassed','requests','blockedRequests'],
 db:['connected','executed','expectedRows','returnedRows'],
 master:['stepsPlanned','stepsCompleted','setSteps','waitSteps','waitMs','externalStepsExecuted','businessAssertions','count'],
 mobile:['attempted','passed','total','requests','identityObserved','liveConnection','simulated']
};
const reasonCodes={
 api:'UNSUPPORTED_WRITE_TOOL POLICY_DISABLED_OR_INVALID INVALID_DRAFT_OR_DESTINATION METHOD_NOT_READ_ONLY AUTH_BODY_OR_VARIABLES_NOT_ALLOWED PATH_NOT_APPROVED TIMEOUT CONNECTION_FAILED INVALID_RESPONSE REDIRECT_NOT_ALLOWED STATUS_MATCH STATUS_MISMATCH',
 web:'OPERATOR_POLICY_REQUIRED TRIAL_FLOW_ONLY NEW_FLOW_PATH_REQUIRED INVALID_DRAFT TRIAL_BOUNDS_OR_INITIAL_NAVIGATION UNSAFE_INTERACTION PATH_NOT_APPROVED_OR_NAVIGATION_LIMIT WAIT_LIMIT UNSUPPORTED_DYNAMIC_WAIT UNEXPECTED_BROWSER_TRAFFIC_OR_NAVIGATION FIXTURE_RESPONSE_REJECTED FIXTURE_TOO_LARGE FIXTURE_CONNECTION_FAILED FIXTURE_TIMEOUT TRIAL_DEADLINE STATIC_FIXTURE_ASSERTIONS_PASSED STEP_FAILED CHROMIUM_UNAVAILABLE',
 db:'operator-policy-required invalid-target-policy tls-required invalid-timeout invalid-query-policy single-sql-file-required query-outside-readonly-grammar row-limit-exceeded query-not-approved configured-target-mismatch unsupported-draft-kind invalid-draft postgres-driver-unavailable session-not-readonly-restricted relation-not-approved-plain-table relation-changed nonbuiltin-or-missing-column invalid-row-count expected-row-count-met expected-row-count-mismatch connection-or-readonly-query-failed',
 master:'policy_disabled_or_invalid policy_limits_invalid unsupported_write_tool invalid_draft workflow_validation_failed unsupported_workflow_fields step_limit_exceeded unsupported_step_fields external_step_forbidden unsupported_step_input unsupported_set_input unsupported_wait_input wait_budget_exceeded_or_invalid unresolved_input local_execution_passed',
 mobile:'SYNTHETIC_POLICY_REQUIRED FLOW_ONLY INVALID_FLOW STEP_LIMIT UNSUPPORTED_FLOW_CONFIGURATION READ_ONLY_ASSERTIONS_ONLY SELECTOR_NOT_APPROVED SYNTHETIC_TEXT_REQUIRED WAIT_LIMIT AUTHORING_VALIDATION_FAILED SYNTHETIC_ASSERTIONS_PASSED SYNTHETIC_ASSERTION_FAILED TRIAL_ENGINE_REJECTED ANDROID_OBSERVATION_POLICY_REQUIRED VISIBILITY_ASSERTIONS_ONLY ANDROID_VISIBILITY_ASSERTIONS_PASSED OBSERVED_ASSERTION_FAILED OBSERVATION_DEADLINE OBSERVATION_REJECTED'
};
const stringFields={
 db:{mode:'postgres-readonly',assertion:'returned-row-count'},
 master:{scope:'master-local-set-wait-only'}
};
function safeSummary(engine,summary){
  if(!object(summary)||!Object.hasOwn(metricFields,engine))return {};
  const read=key=>{const d=Object.getOwnPropertyDescriptor(summary,key);return d&&Object.hasOwn(d,'value')?d.value:undefined;};
  const out={};
  for(const key of metricFields[engine]){
    const v=read(key);
    if(typeof v==='boolean'||Number.isInteger(v)&&v>=0&&v<=1e9)out[key]=v;
  }
  for(const [key,expected] of Object.entries(stringFields[engine]??{}))if(read(key)===expected)out[key]=expected;
  const reason=read('reason');
  if(reason!==undefined)out.reason=reasonCodes[engine].split(' ').includes(reason)?reason:'UNCLASSIFIED_PROVIDER_RESULT';
  return out;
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
        const summary=safeSummary(engine,result.summary);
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
