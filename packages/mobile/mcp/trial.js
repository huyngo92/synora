/**
 * Mobile AI Test & Record: synthetic assertion driver or guarded Android observation.
 * No Appium/ADB/WDA lifecycle or credential/profile calls on this entry.
 * A fixture success is simulation, never evidence that a real device passed.
 */
import {createRequire} from 'node:module';
import {createTools} from './tools.js';
import {trialObserve} from './trial-live.js';
const require=createRequire(import.meta.url);
const {parseFlow}=require('../dist/src/schema/load.js');
const {execute}=require('../dist/src/commands/registry.js');
const {DataContext}=require('../dist/src/data/resolve.js');
const {AssertionFailure,Timeout,Cancelled}=require('../dist/src/engine/errors.js');

const allowedKeys=(obj,keys)=>!!obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).every(k=>keys.includes(k));
const own=(obj,key)=>Object.hasOwn(obj,key);
const protectedWords=/(?:password|passwd|passcode|username|credential|secret|token|totp|otp|mfa|login|sign.?in|authenticat|pin)/i;
const protectedValue=/(?:\\?\$\{|\{\{|otpauth:\/\/|\bBearer\s+\S+|\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b|\b\d{6,}\b|[\x00-\x1f])/i;
const isId=x=>typeof x==='string'&&/^[A-Za-z][A-Za-z0-9_.-]{0,99}$/.test(x)&&!protectedWords.test(x)&&!protectedValue.test(x);
const isLabel=x=>typeof x==='string'&&x.length<=120&&!protectedWords.test(x)&&!protectedValue.test(x);
const result=(status,reason,attempted=0,passed=0,total=0)=>({status,verification:'simulated',summary:{reason,attempted,passed,total,liveConnection:false,simulated:true}});
function loadPolicy(p){
  if(!allowedKeys(p,['enabled','mode','platform','elements','maxSteps','timeoutMs'])||
    p.enabled!==true||p.mode!=='synthetic'||!['android','ios'].includes(p.platform)||
    !Array.isArray(p.elements)||p.elements.length<1||p.elements.length>100)return null;
  const maxSteps=p.maxSteps??20,timeoutMs=p.timeoutMs??500;
  if(!Number.isInteger(maxSteps)||maxSteps<1||maxSteps>20||!Number.isInteger(timeoutMs)||timeoutMs<100||timeoutMs>1000)return null;
  const entries=new Map();
  for(const element of p.elements){
    if(!allowedKeys(element,['accessibilityId','visible','text'])||!isId(element.accessibilityId)||
      typeof element.visible!=='boolean'||(own(element,'text')&&!isLabel(element.text)))return null;
    const selector='~'+element.accessibilityId;
    const current=entries.get(selector)??[];
    if(current.length>=10)return null;
    current.push({visible:element.visible,text:element.text});entries.set(selector,current);
  }
  return {platform:p.platform,entries,maxSteps,timeoutMs};
}
function targetFor(step){
  if('assertVisible'in step)return step.assertVisible;
  if('assertNotVisible'in step)return step.assertNotVisible;
  if('assertText'in step)return step.assertText.target;
  if('waitFor'in step)return step.waitFor.target;
  return null;
}
export async function trial({projectRoot,writeTool,draft,policy}={}){
  if(policy?.mode==='observe-only')return trialObserve({projectRoot,writeTool,draft,policy});
  const p=loadPolicy(policy);
  if(!p)return result('BLOCKED','SYNTHETIC_POLICY_REQUIRED');
  if(writeTool!=='mobile_save_yaml'||!allowedKeys(draft,['file','yaml','overwrite','expectedSha256'])||
    typeof draft.file!=='string'||!draft.file.startsWith('flows/')||typeof draft.yaml!=='string'||
    Buffer.byteLength(draft.yaml)>128000)return result('BLOCKED','FLOW_ONLY');
  let flow;
  try{flow=parseFlow(draft.yaml);}catch{return result('BLOCKED','INVALID_FLOW');}
  if(flow.steps.length>p.maxSteps)return result('BLOCKED','STEP_LIMIT');
  const total=flow.steps.length;
  const config=flow.header.config??{};
  if(flow.header.appId||flow.header.data&&Object.keys(flow.header.data).length||config.masterFixtureInput||
    config.caseEvidenceScreenRefs||config.onFailure==='screenshot'||config.platforms&&!config.platforms.includes(p.platform))return result('BLOCKED','UNSUPPORTED_FLOW_CONFIGURATION',0,0,total);
  // Inspect every step before executing even a simulated assertion. Never resolve
  // a nested flow, local selector catalog or data reference into this trial.
  for(const step of flow.steps){
    const target=targetFor(step);
    if(!allowedKeys(target,['accessibilityId'])||Object.keys(target).length!==1||!isId(target.accessibilityId))return result('BLOCKED','READ_ONLY_ASSERTIONS_ONLY',0,0,total);
    const fixture=p.entries.get('~'+target.accessibilityId);
    if(!fixture)return result('BLOCKED','SELECTOR_NOT_APPROVED',0,0,total);
    if('assertText'in step&&(!isLabel(step.assertText.text)||fixture.some(z=>z.visible&&z.text===undefined)))return result('BLOCKED','SYNTHETIC_TEXT_REQUIRED',0,0,total);
    if('waitFor'in step&&step.waitFor.timeoutMs!==undefined&&step.waitFor.timeoutMs>p.timeoutMs)return result('BLOCKED','WAIT_LIMIT',0,0,total);
  }
  // Reuse normal gateway authoring validation including the path and manual mapping
  // checks. Since only leaf assertions remain, this reads no project artifacts.
  try{
    const validator=createTools({projectRoot}).find(t=>t.name==='mobile_validate_yaml');
    await validator.handler({file:draft.file,yaml:draft.yaml});
  }catch{return result('BLOCKED','AUTHORING_VALIDATION_FAILED',0,0,total);}
  const c=new AbortController();
  const expiry=setTimeout(()=>c.abort(),Math.min(12000,total*(p.timeoutMs+250)+250));
  let attempted=0,passed=0;
  const driver=Object.freeze({
    platform:p.platform,
    async find(query){
      return (p.entries.get(query)??[]).map(z=>Object.freeze({
        isDisplayed:async()=>z.visible,
        getText:async()=>z.text
      }));
    }
  });
  try{
    for(const step of flow.steps){
      attempted++;
      // Execute exactly the ordinary runner assertion implementation against the
      // non-mutable fake driver, with a per-step deadline and no secrets.
      await execute({driver,catalog:Object.create(null),data:new DataContext({}).withoutSecrets(),signal:c.signal,
        deadline:Date.now()+p.timeoutMs,evidence:async()=>{throw Error('Evidence disabled');}},step);
      passed++;
    }
    return result('PASS','SYNTHETIC_ASSERTIONS_PASSED',attempted,passed,total);
  }catch(e){
    if(e instanceof AssertionFailure||e instanceof Timeout||e instanceof Cancelled)return result('FAIL','SYNTHETIC_ASSERTION_FAILED',attempted,passed,total);
    return result('BLOCKED','TRIAL_ENGINE_REJECTED',attempted,passed,total);
  }finally{clearTimeout(expiry);}
}
