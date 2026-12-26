/**
 * Android observe-only trial. Only a human-approved, already established,
 * dedicated synthetic Appium session on direct loopback HTTP is eligible.
 * Never create/close sessions, change app state, read text, capture evidence,
 * access project profiles or disclose WebDriver response content.
 */
import http from 'node:http';
import {createRequire} from 'node:module';
import {createTools} from './tools.js';
const require=createRequire(import.meta.url);
const {parseFlow}=require('../dist/src/schema/load.js');
const {execute}=require('../dist/src/commands/registry.js');
const {DataContext}=require('../dist/src/data/resolve.js');
const {AssertionFailure,Timeout,Cancelled}=require('../dist/src/engine/errors.js');

const allowedKeys=(obj,keys)=>!!obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).every(k=>keys.includes(k));
const protectedWords=/(?:password|passwd|passcode|username|credential|secret|token|totp|otp|mfa|login|sign.?in|authenticat|pin)/i;
const id=x=>typeof x==='string'&&/^[A-Za-z][A-Za-z0-9_.-]{0,99}$/.test(x)&&!protectedWords.test(x)&&!/\d{6,}/.test(x);
const pathToken=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x);
const allowedPolicy=['enabled','mode','platform','operatorApprovedSyntheticSession','origin','sessionId','packageId','activity','accessibilityIds','maxSteps','timeoutMs'];
function policyConfig(p){
  if(!allowedKeys(p,allowedPolicy)||p.enabled!==true||p.mode!=='observe-only'||p.platform!=='android'||p.operatorApprovedSyntheticSession!==true||
    typeof p.origin!=='string'||!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{3,4}$/.test(p.origin)||!pathToken(p.sessionId)||
    typeof p.packageId!=='string'||p.packageId.length>160||!/^([A-Za-z][A-Za-z0-9_]*\.)+[A-Za-z][A-Za-z0-9_]*$/.test(p.packageId)||
    typeof p.activity!=='string'||p.activity.length>160||!/^\.?[A-Za-z][A-Za-z0-9_.$]*$/.test(p.activity)||protectedWords.test(p.activity)||
    !Array.isArray(p.accessibilityIds)||p.accessibilityIds.length<1||p.accessibilityIds.length>50||
    !p.accessibilityIds.every(id)||new Set(p.accessibilityIds).size!==p.accessibilityIds.length)return null;
  const port=Number(p.origin.split(':').at(-1)),maxSteps=p.maxSteps??5,timeoutMs=p.timeoutMs??500;
  if(!Number.isInteger(port)||port<1024||port>65535||
    !Number.isInteger(maxSteps)||maxSteps<1||maxSteps>5||!Number.isInteger(timeoutMs)||timeoutMs<100||timeoutMs>1000)return null;
  return {port,sessionId:p.sessionId,packageId:p.packageId,activity:p.activity,ids:new Set(p.accessibilityIds),maxSteps,timeoutMs};
}
const response=(status,reason,attempted=0,passed=0,total=0,requests=0,identityObserved=false)=>({
  status,verification:status==='PASS'?'live-readonly':'none',
  summary:{reason,attempted,passed,total,requests,identityObserved,liveConnection:identityObserved,simulated:false}
});
class TrialBlocked extends Error {}
function readOnlyClient(p,signal){
  const prefix='/session/'+p.sessionId;
  let count=0,identityObserved=false;
  // All request paths and methods are generated below, never from the draft.
  async function json(method,route,body){
    if(signal.aborted||++count>80)throw new TrialBlocked('Budget exhausted');
    return new Promise((resolve,reject)=>{
      const payload=body===undefined?undefined:Buffer.from(JSON.stringify(body));
      let done=false;
      const local=new AbortController();
      const abort=()=>local.abort();signal.addEventListener('abort',abort,{once:true});
      if(signal.aborted)local.abort();
      const timer=setTimeout(abort,p.timeoutMs);
      const finish=(error,value)=>{
        if(done)return;
        done=true;clearTimeout(timer);signal.removeEventListener('abort',abort);
        if(error)reject(new TrialBlocked('Appium observation rejected'));else resolve(value);
      };
      const req=http.request({hostname:'127.0.0.1',port:p.port,path:prefix+route,method,agent:false,signal:local.signal,
        maxHeaderSize:8192,headers:payload?{'Content-Type':'application/json','Content-Length':payload.length,Accept:'application/json'}:{Accept:'application/json'}},res=>{
        // Never follow redirects or expose arbitrary response text.
        if(res.statusCode!==200){res.destroy();finish(true);return;}
        const chunks=[];let size=0;
        res.on('data',chunk=>{size+=chunk.length;if(size>32768){res.destroy();finish(true);}else chunks.push(chunk);});
        res.on('aborted',()=>finish(true));
        res.on('error',()=>finish(true));
        res.on('end',()=>{
          try{
            const msg=JSON.parse(Buffer.concat(chunks).toString('utf8'));
            if(!msg||typeof msg!=='object'||!Object.hasOwn(msg,'value'))throw Error();
            finish(false,msg.value);
          }catch{finish(true);}
        });
      });
      req.on('error',()=>finish(true));
      req.end(payload);
    });
  }
  async function identity(){
    if(await json('GET','/appium/device/current_package')!==p.packageId||
       await json('GET','/appium/device/current_activity')!==p.activity)throw new TrialBlocked('The current app is not the authorized synthetic screen');
    identityObserved=true;
  }
  async function observe(method,route,body){
    await identity();
    const result=await json(method,route,body);
    await identity();
    return result;
  }
  const driver=Object.freeze({
    platform:'android',
    async find(query){
      if(typeof query!=='string'||!query.startsWith('~')||!p.ids.has(query.slice(1)))throw new TrialBlocked('Selector outside allowlist');
      // W3C find elements uses POST; it queries elements, not device interaction.
      const found=await observe('POST','/elements',{using:'accessibility id',value:query.slice(1)});
      if(!Array.isArray(found)||found.length>5)throw new TrialBlocked('Element result limit');
      const handleKey='element-6066-11e4-a52e-4f735466cecf';
      const ids=found.map(x=>x&&x[handleKey]);
      if(!ids.every(pathToken)||new Set(ids).size!==ids.length)throw new TrialBlocked('Invalid element reference');
      return ids.map(elementId=>Object.freeze({
        isDisplayed:async()=>{
          const displayed=await observe('GET','/element/'+elementId+'/displayed');
          if(typeof displayed!=='boolean')throw new TrialBlocked('Invalid visibility result');
          return displayed;
        }
      }));
    }
  });
  return {driver,identity,metrics:()=>({requests:count,identityObserved})};
}
export async function trialObserve({projectRoot,writeTool,draft,policy}={}){
  const p=policyConfig(policy);
  if(!p)return response('BLOCKED','ANDROID_OBSERVATION_POLICY_REQUIRED');
  if(writeTool!=='mobile_save_yaml'||!allowedKeys(draft,['file','yaml','overwrite','expectedSha256'])||
    typeof draft.file!=='string'||!draft.file.startsWith('flows/')||typeof draft.yaml!=='string'||
    Buffer.byteLength(draft.yaml)>128000)return response('BLOCKED','FLOW_ONLY');
  let flow;
  try{flow=parseFlow(draft.yaml);}catch{return response('BLOCKED','INVALID_FLOW');}
  const total=flow.steps.length,config=flow.header.config??{};
  if(total>p.maxSteps)return response('BLOCKED','STEP_LIMIT',0,0,total);
  if(flow.header.appId||flow.header.data&&Object.keys(flow.header.data).length||config.masterFixtureInput||
    config.caseEvidenceScreenRefs||config.onFailure==='screenshot'||config.platforms&&!config.platforms.includes('android'))return response('BLOCKED','UNSUPPORTED_FLOW_CONFIGURATION',0,0,total);
  for(const step of flow.steps){
    const target='assertVisible'in step?step.assertVisible:'assertNotVisible'in step?step.assertNotVisible:null;
    if(!allowedKeys(target,['accessibilityId'])||Object.keys(target).length!==1||!id(target.accessibilityId))return response('BLOCKED','VISIBILITY_ASSERTIONS_ONLY',0,0,total);
    if(!p.ids.has(target.accessibilityId))return response('BLOCKED','SELECTOR_NOT_APPROVED',0,0,total);
  }
  try{
    const validator=createTools({projectRoot}).find(t=>t.name==='mobile_validate_yaml');
    await validator.handler({file:draft.file,yaml:draft.yaml});
  }catch{return response('BLOCKED','AUTHORING_VALIDATION_FAILED',0,0,total);}
  const c=new AbortController(),expiry=setTimeout(()=>c.abort(),12000);
  const client=readOnlyClient(p,c.signal);
  let attempted=0,passed=0;
  function done(status,reason){const m=client.metrics();return response(status,reason,attempted,passed,total,m.requests,m.identityObserved);}
  try{
    await client.identity();
    for(const step of flow.steps){
      attempted++;
      // Bound each ordinary runner assertion while also bounding every HTTP
      // request and the complete trial. No action-capable driver methods exist.
      await execute({driver:client.driver,catalog:Object.create(null),data:new DataContext({}).withoutSecrets(),signal:c.signal,
        deadline:Date.now()+Math.min(3000,p.timeoutMs*10),evidence:async()=>{throw Error('Evidence disabled');}},step);
      await client.identity();
      passed++;
    }
    if(c.signal.aborted)throw new TrialBlocked('Observation stopped');
    return done('PASS','ANDROID_VISIBILITY_ASSERTIONS_PASSED');
  }catch(e){
    if(e instanceof AssertionFailure)return done('FAIL','OBSERVED_ASSERTION_FAILED');
    if(e instanceof Timeout||e instanceof Cancelled)return done('BLOCKED','OBSERVATION_DEADLINE');
    return done('BLOCKED','OBSERVATION_REJECTED');
  }finally{clearTimeout(expiry);}
}
