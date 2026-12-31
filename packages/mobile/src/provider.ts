// Trusted in-process, project-owner opt-in. No configuration file, HTTP body or
// MCP/AI request can manufacture a provider handle or resolve a module path.
import type {CommandContext} from './commands/registry';
import type {Selector,Suite,Vars,Profile} from './schema/model';
import {selectionId,selectedUserId,vars} from './schema/model';
import {createHash} from 'node:crypto';
import {profileSchema} from './schema/model';
import type {FailureCategory,Status} from './reports/report';

export type ProviderHelper = {
  execute(context:CommandContext,params:Vars):Promise<void>;
  validate?(params:Vars,checkSelector?:(selector:Selector,values?:Vars)=>void):void;
};
export type AccountRequest = Readonly<{
  environment:string; account:Readonly<NonNullable<Suite['config']['account']>>;
  requestedUser?:string; authProfile?:string;
  datasets:readonly Readonly<{id:string;values:Readonly<Vars>}>[];
}>;
export type AccountResolution = {id:string;values:Vars;bindingFingerprint:string};
export type AuthRequest = Readonly<{environment:string;authProfile:string;accountId?:string}>;
export type TargetReview = Readonly<{device:string;environment?:string;profile:Readonly<Profile>}>;
export type ProviderScreenContext = Readonly<{driver:CommandContext['driver'];catalog:CommandContext['catalog'];signal:AbortSignal;deadline:number}>;
export type ProviderOutcome = Readonly<{runId:string;status:Status;failureCategory?:FailureCategory;steps:number;media:'suppressed'|'reviewed-screenshot'}>;
export interface MobileProviderOptions {
  helpers?:Record<string,ProviderHelper>;
  resolveDataset?(request:Readonly<{environment:string;id:string}>):Vars;
  resolveAccount?(request:AccountRequest):AccountResolution;
  resolveAuthProfile?(request:AuthRequest):Vars;
  /** Local owner approval, invoked before every provider session and preflight. */
  reviewTarget?(request:TargetReview):boolean;
  listAccounts?(request:Readonly<{environment:string;role:string;core:string}>):ReadonlyArray<{id:string;ready:boolean;datasetIds?:string[]}>;
  lifecycle?:{restartBefore?:boolean;stopAfter?:boolean;timeoutMs?:number;allowSessionReplacement?:boolean;
    verifyAuthenticated?(context:ProviderScreenContext):Promise<boolean>;
    verifyLoggedOut?(context:ProviderScreenContext):Promise<boolean>};
  evidence?:{verifyBusinessScreen(context:ProviderScreenContext):Promise<boolean>};
  // A private reporter/observer receives only the generic run verdict, never
  // a driver, screenshot, credentials, arbitrary attachment or raw summary.
  onOutcome?(outcome:ProviderOutcome):void|Promise<void>;
}
declare const providerBrand:unique symbol;
export type MobileProvider={readonly [providerBrand]:true};
type ProviderState = Readonly<{
  helpers:ReadonlyMap<string,Readonly<ProviderHelper>>;
  resolveDataset?:MobileProviderOptions['resolveDataset'];
  resolveAccount?:MobileProviderOptions['resolveAccount'];
  resolveAuthProfile?:MobileProviderOptions['resolveAuthProfile'];
  reviewTarget?:MobileProviderOptions['reviewTarget'];
  listAccounts?:MobileProviderOptions['listAccounts'];
  lifecycle:Readonly<{restartBefore:boolean;stopAfter:boolean;timeoutMs:number;allowSessionReplacement:boolean;
    verifyAuthenticated?:NonNullable<MobileProviderOptions['lifecycle']>['verifyAuthenticated'];
    verifyLoggedOut?:NonNullable<MobileProviderOptions['lifecycle']>['verifyLoggedOut']}>;
  evidence?:Readonly<NonNullable<MobileProviderOptions['evidence']>>;
  onOutcome?:MobileProviderOptions['onOutcome'];
}>;
const handles=new WeakMap<object,ProviderState>();
const dangerous=new Set(['constructor','prototype','__proto__']);
const helperName=/^[A-Za-z][A-Za-z0-9_.-]{0,159}$/;
function plain(v:unknown):boolean{
  return !!v&&typeof v==='object'&&!Array.isArray(v)&&(Object.getPrototypeOf(v)===Object.prototype||Object.getPrototypeOf(v)===null);
}
function onlyKeys(v:object,allowed:string[]){
  if(Object.keys(v).some(key=>!allowed.includes(key)))throw new Error('Invalid mobile provider options');
}
export function createMobileProvider(options:MobileProviderOptions):MobileProvider{
  if(!plain(options))throw new Error('Invalid mobile provider options');
  onlyKeys(options,['helpers','resolveDataset','resolveAccount','resolveAuthProfile','lifecycle','onOutcome','reviewTarget','evidence','listAccounts']);
  for(const k of ['resolveDataset','resolveAccount','resolveAuthProfile','onOutcome','reviewTarget','listAccounts'] as const)if(options[k]!==undefined&&typeof options[k]!=='function')throw new Error('Invalid mobile provider callback');
  const helpers=new Map<string,Readonly<ProviderHelper>>();
  if(options.helpers!==undefined){
    if(!plain(options.helpers)||Object.keys(options.helpers).length>200)throw new Error('Invalid mobile provider helpers');
    for(const [name,helper] of Object.entries(options.helpers)){
      if(!helperName.test(name)||dangerous.has(name)||!plain(helper))throw new Error('Invalid mobile provider helper');
      onlyKeys(helper,['execute','validate']);
      if(typeof helper.execute!=='function'||helper.validate!==undefined&&typeof helper.validate!=='function')throw new Error('Invalid mobile provider helper');
      helpers.set(name,Object.freeze({execute:helper.execute,validate:helper.validate}));
    }
  }
  const lifecycle=options.lifecycle??{};
  if(!plain(lifecycle))throw new Error('Invalid provider lifecycle');
  onlyKeys(lifecycle,['restartBefore','stopAfter','timeoutMs','allowSessionReplacement','verifyAuthenticated','verifyLoggedOut']);
  for(const k of ['restartBefore','stopAfter','allowSessionReplacement'] as const)if(lifecycle[k]!==undefined&&typeof lifecycle[k]!=='boolean')throw new Error('Invalid provider lifecycle');
  for(const k of ['verifyAuthenticated','verifyLoggedOut'] as const)if(lifecycle[k]!==undefined&&typeof lifecycle[k]!=='function')throw new Error('Invalid provider verification');
  const evidence=options.evidence;
  if(evidence!==undefined){if(!plain(evidence))throw new Error('Invalid provider evidence policy');onlyKeys(evidence,['verifyBusinessScreen']);if(typeof evidence.verifyBusinessScreen!=='function')throw new Error('Invalid provider evidence policy');}
  if((evidence||lifecycle.allowSessionReplacement||lifecycle.verifyAuthenticated||lifecycle.verifyLoggedOut)&&!options.reviewTarget)throw new Error('Reviewed target required for extended provider capabilities');
  const timeoutMs=lifecycle.timeoutMs??30_000;
  if(!Number.isInteger(timeoutMs)||timeoutMs<100||timeoutMs>120_000)throw new Error('Invalid provider lifecycle timeout');
  const handle=Object.freeze(Object.create(null)) as MobileProvider;
  handles.set(handle,Object.freeze({helpers,resolveDataset:options.resolveDataset,resolveAccount:options.resolveAccount,resolveAuthProfile:options.resolveAuthProfile,onOutcome:options.onOutcome,reviewTarget:options.reviewTarget,listAccounts:options.listAccounts,evidence:evidence?Object.freeze({verifyBusinessScreen:evidence.verifyBusinessScreen}):undefined,
    lifecycle:Object.freeze({restartBefore:lifecycle.restartBefore===true,stopAfter:lifecycle.stopAfter===true,timeoutMs,allowSessionReplacement:lifecycle.allowSessionReplacement===true,verifyAuthenticated:lifecycle.verifyAuthenticated,verifyLoggedOut:lifecycle.verifyLoggedOut})}));
  return handle;
}
export function providerState(provider?:MobileProvider):ProviderState|undefined{
  if(provider===undefined)return;
  const state=handles.get(provider);
  if(!state)throw new Error('Invalid mobile provider handle');
  return state;
}
export function providerHelper(provider:MobileProvider|undefined,name:string){return providerState(provider)?.helpers.get(name);}
// Check shape without passing validation errors (which may contain secret values) to logs.
function checkedVars(value:unknown):Vars{
  if(!plain(value)||Object.keys(value as object).length>2000||Object.keys(value as object).some(k=>dangerous.has(k)))throw new Error('Invalid provider values');
  const v=vars.safeParse(value);
  if(!v.success)throw new Error('Invalid provider values');
  return {...v.data};
}
const deviceOverride=/^(?:APP(?:_|$)|APPIUM(?:_|$)|DEVICE(?:_|$)|ENV(?:IRONMENT)?(?:_|$)|SYNTHETIC_FIXTURE_ID$)/i;
export function privateProviderValues(value:unknown):Vars{
  const v=checkedVars(value);
  if(Object.keys(v).some(key=>deviceOverride.test(key)))throw new Error('Provider values cannot modify device or environment identity');
  return v;
}
export function resolveProviderDataset(provider:MobileProvider,environment:string|undefined,id:string):Vars{
  const state=providerState(provider)!;
  if(!environment||!state.resolveDataset)throw new Error('Project dataset provider unavailable');
  selectionId.parse(environment);selectionId.parse(id);
  let value:unknown;try{value=state.resolveDataset(Object.freeze({environment,id}));}catch{throw new Error('Project dataset provider failed');}
  return checkedVars(value);
}
export function resolveProviderAccount(provider:MobileProvider,request:AccountRequest):AccountResolution{
  const state=providerState(provider)!;
  if(!request.environment||!state.resolveAccount)throw new Error('Project account provider unavailable');
  selectionId.parse(request.environment);
  if(request.requestedUser)selectedUserId.parse(request.requestedUser);
  const datasets=Object.freeze(request.datasets.map(x=>Object.freeze({id:x.id,values:Object.freeze({...x.values})})));
  const requestCopy=Object.freeze({...request,account:Object.freeze({...request.account}),datasets});
  let result:AccountResolution;try{result=state.resolveAccount(requestCopy);}catch{throw new Error('Project account provider failed');}
  if(!plain(result)||!selectedUserId.safeParse(result.id).success||request.requestedUser&&result.id!==request.requestedUser
    ||typeof result.bindingFingerprint!=='string'||!/^[a-f0-9]{64}$/.test(result.bindingFingerprint))throw new Error('Invalid provider account binding');
  return {id:result.id,values:privateProviderValues(result.values),bindingFingerprint:result.bindingFingerprint};
}
export function resolveProviderAuth(provider:MobileProvider,request:AuthRequest):Vars{
  const state=providerState(provider)!;
  if(!request.environment||!state.resolveAuthProfile)throw new Error('Project authentication provider unavailable');
  selectionId.parse(request.environment);selectionId.parse(request.authProfile);
  let value:unknown;try{value=state.resolveAuthProfile(Object.freeze({...request}));}catch{throw new Error('Project authentication provider failed');}
  return privateProviderValues(value);
}

/** Stable canonical identity of every parsed profile property; never persisted or returned in reports. */
export function profileBinding(profile:Profile):string{
  const checked=profileSchema.parse(profile);
  return createHash('sha256').update(JSON.stringify(Object.entries(checked).sort(([a],[b])=>a.localeCompare(b)))).digest('hex');
}
export function assertProviderTarget(provider:MobileProvider|undefined,device:string,profile:Profile,environment?:string){
  const state=providerState(provider);if(!state)return;
  const before=profileBinding(profile);
  if(state.reviewTarget){let ok=false;try{ok=state.reviewTarget(Object.freeze({device,environment,profile:Object.freeze(profileSchema.parse(profile))}))===true;}catch{/* normalized */}
    if(!ok||profileBinding(profile)!==before)throw new Error('Project target not reviewed');
  }
}

export function discoverProviderAccounts(provider:MobileProvider|undefined,suite:Suite){
  const account=suite.config.account;
  if(!account)return {};
  const state=providerState(provider);
  let users:Array<{id:string;role:string;ready:boolean;label:string;datasetIds?:string[]}>=[];
  try{
    if(!suite.config.environment||!state?.listAccounts)throw new Error('No metadata');
    const list=state.listAccounts(Object.freeze({environment:suite.config.environment,role:account.role,core:account.core}));
    if(!Array.isArray(list)||list.length>1000)throw new Error('Invalid metadata');
    const ids=new Set<string>();
    users=list.map((u,i)=>{
      if(!plain(u)||!selectedUserId.safeParse(u.id).success||ids.has(u.id)||typeof u.ready!=='boolean'||u.datasetIds!==undefined&&(!Array.isArray(u.datasetIds)||u.datasetIds.length>1000||!u.datasetIds.every((d:unknown)=>selectionId.safeParse(d).success)))throw new Error('Invalid metadata');
      ids.add(u.id);return {id:u.id,role:account.role,ready:u.ready,label:'Test account '+(i+1),datasetIds:u.datasetIds?.slice()};
    });
  }catch{/* no raw provider errors or labels */}
  return {account:{role:account.role,core:account.core,defaultUser:selectedUserId.safeParse(account.defaultUser).success?account.defaultUser:undefined},users};
}
export function assertReviewedProvider(provider?:MobileProvider){
  if(provider&&!providerState(provider)?.reviewTarget)throw new Error('Local CLI/Studio provider requires explicit target review');
}
