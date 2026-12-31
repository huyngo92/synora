import { Catalog, Selector, Step, Vars } from '../schema/model';
import { DataContext } from '../data/resolve';
import { DriverFacade, ElementHandle } from '../session/driver';
import { concreteStrategies } from '../selectors/resolve';
import { AssertionFailure,check,delay } from '../engine/errors';
import {safeStepNotice} from '../engine/step-diagnostics';
import {MobileProvider,providerHelper} from '../provider';
export interface SuiteSessionContext {authProfile:string;credentialSubmitted:boolean;usernameSubmitted?:boolean;established:boolean;}
export interface CommandContext {
  suiteSession?:SuiteSessionContext;
  provider?:MobileProvider;
  /** Limited to an explicitly reviewed authentication setup; retains the same owned lease. */
  replaceSession?():Promise<DriverFacade>;
  driver:DriverFacade;catalog:Catalog;data:DataContext;signal:AbortSignal;deadline:number;
  evidence(name:string):Promise<void>;
  notice?(message:string):void;
}
type Helper=(context:CommandContext,params:Vars)=>Promise<void>;
const helpers:Record<string,Helper>=Object.create(null);
type HelperSelectorCheck=(selector:Selector,values?:Vars)=>void;
const validators:Record<string,(params:Vars,checkSelector?:HelperSelectorCheck)=>void>=Object.create(null);
export function registerHelper(name:string,helper:Helper,validate?:(params:Vars,checkSelector?:HelperSelectorCheck)=>void){
  if(!/^[A-Za-z][A-Za-z0-9_.-]{0,159}$/.test(name)||typeof helper!=='function')throw new Error('Invalid helper registration');
  if(Object.hasOwn(helpers,name))throw new Error('Duplicate helper');
  helpers[name]=helper;
  if(validate)validators[name]=validate;
}
export function hasHelper(name:string,provider?:MobileProvider){return provider?Boolean(providerHelper(provider,name)):Object.hasOwn(helpers,name);}
export function hasRegisteredHelpers(){return Object.keys(helpers).length>0;}
export function validateHelper(name:string,params:Vars,checkSelector?:HelperSelectorCheck,provider?:MobileProvider){
  if(!hasHelper(name,provider))throw new Error('Unknown registered helper');
  if(provider){try{providerHelper(provider,name)?.validate?.(params,checkSelector);}catch{throw new Error('Project helper validation failed');}return;}
  validators[name]?.(params,checkSelector);
}
export async function visible(c:CommandContext,s:Selector):Promise<ElementHandle[]>{
  check(c.signal,c.deadline);
  const queries=concreteStrategies(s,c.driver.platform,c.catalog,c.data);
  for(const query of queries){
    check(c.signal,c.deadline);
    const found=await c.driver.find(query);check(c.signal,c.deadline);const shown:ElementHandle[]=[];
    for(const el of found){check(c.signal,c.deadline);if(await el.isDisplayed())shown.push(el);check(c.signal,c.deadline);}
    // An ambiguous or disabled primary is not a reason to choose a different element.
    // The caller checks uniqueness and enablement before every action.
    if(shown.length)return shown;
  }
  return [];
}
async function wait(c:CommandContext,s:Selector,state:'visible'|'hidden',enabled=false):Promise<ElementHandle|undefined>{
  let count=0;const kind=Object.keys(s)[0];
  while(Date.now()<=c.deadline){
    check(c.signal,c.deadline);
    const found=await visible(c,s);count=found.length;
    if(count>1&&state==='visible')throw new AssertionFailure('Ambiguous selector: '+count+' visible elements ('+kind+')');
    if(state==='hidden'&&!count)return;
    if(state==='visible'&&count===1){
      const ready=!enabled||await found[0].isEnabled();check(c.signal,c.deadline);
      if(ready)return found[0];
    }
    await delay(Math.min(200,Math.max(1,c.deadline-Date.now())),c.signal);
  }
  throw new AssertionFailure('Expected element condition was not met ('+kind+', expected '+state+', last visible count '+count+')');
}
export async function tap(c:CommandContext,s:Selector){
  if('point' in s){await c.driver.gesture(s.point,s.point,100);return;}
  const el=await wait(c,s,'visible',true);check(c.signal,c.deadline);await el!.click();
}
async function swipe(c:CommandContext,direction:'up'|'down'|'left'|'right',duration=350){
  const from=direction==='up'?{x:50,y:80}:direction==='down'?{x:50,y:20}:direction==='left'?{x:80,y:50}:{x:20,y:50};
  await c.driver.gesture(from,{x:100-from.x,y:100-from.y},duration);
}
export async function execute(c:CommandContext,s:Step){
  check(c.signal,c.deadline);
  if('launchApp' in s)await c.driver.activate();
  else if('stopApp' in s)await c.driver.terminate();
  else if('back' in s)await c.driver.back();
  else if('hideKeyboard' in s)await c.driver.hideKeyboard();
  else if('tapOn' in s)await tap(c,s.tapOn);
  else if('inputText' in s){
    const input=s.inputText;
    if(typeof input!=='string'&&input.target){
      const element=await wait(c,input.target,'visible',true);check(c.signal,c.deadline);await element!.addValue(input.text);
    }else await c.driver.input(typeof input==='string'?input:input.text);
  }
  else if('clearText' in s){const el=await wait(c,s.clearText,'visible',true);check(c.signal,c.deadline);await el!.clearValue();}
  else if('swipe' in s)await swipe(c,s.swipe.direction,s.swipe.durationMs);
  else if('scrollUntilVisible' in s){
    const {target,direction,maxSwipes}=s.scrollUntilVisible;
    for(let i=0;i<=maxSwipes;i++){
      const found=await visible(c,target);
      if(found.length===1)return;
      if(found.length>1)throw new AssertionFailure('Ambiguous scroll target');
      if(i===maxSwipes)break;
      await swipe(c,direction);await delay(200,c.signal);
    }throw new AssertionFailure('Scroll target not found');
  }
  else if('assertVisible' in s)await wait(c,s.assertVisible,'visible');
  else if('assertNotVisible' in s)await wait(c,s.assertNotVisible,'hidden');
  else if('assertText' in s){
    const el=await wait(c,s.assertText.target,'visible');
    if(await el!.getText()!==s.assertText.text)throw new AssertionFailure('Text assertion failed');
  }
  else if('waitFor' in s)await wait({...c,deadline:Math.min(c.deadline,Date.now()+(s.waitFor.timeoutMs??Infinity))},s.waitFor.target,s.waitFor.state);
  else if('takeScreenshot' in s)await c.evidence(s.takeScreenshot);
  else if('runScript' in s){
    validateHelper(s.runScript.name,s.runScript.params,undefined,c.provider);
    const helper=c.provider?providerHelper(c.provider,s.runScript.name)!.execute:helpers[s.runScript.name];
    const scoped={...c,notice:(message:string)=>{const safe=safeStepNotice(message);if(safe)c.notice?.(safe);},evidence:async()=>{}};
    if(c.replaceSession)scoped.replaceSession=async()=>{const next=await c.replaceSession!();scoped.driver=next;return next;};
    await helper(scoped,s.runScript.params);
  }
  else throw new Error('Nested flow must be handled by engine');
  check(c.signal,c.deadline);
}
