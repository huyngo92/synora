/** Opt-in owner-pinned local execution policy. No code is loaded from YAML or HTTP. */
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {load} from 'js-yaml';
import {MASTER_DIR} from './tools';
import type {Scenario} from './types';
import type {ProviderReview, TrustedProvider} from './providers';
const filePattern=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,110}\.ya?ml$/i;
const shaPattern=/^[a-f0-9]{64}$/;
const plain=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.getPrototypeOf(v)===Object.prototype;
function deny():never{throw Error('Reviewed execution denied');}
interface Entry {sha256:string; selections?:string[][]; providerReview?:ProviderReview}
interface ReviewPolicy {version:1; scenarios:Record<string,Entry>}
function readPolicy():ReviewPolicy|undefined {
  const file=path.join(MASTER_DIR,'synora.master.json');
  let st:fs.Stats;
  try{st=fs.lstatSync(file);}catch(e:any){if(e.code==='ENOENT')return;throw e;}
  if(!st.isFile()||st.nlink!==1||st.size>1024*1024||fs.realpathSync(file)!==file)deny();
  const manifest=JSON.parse(fs.readFileSync(file,'utf8'));
  if(!Object.hasOwn(manifest,'reviewedExecution'))return;
  const p=manifest.reviewedExecution;
  if(!plain(p)||p.version!==1||!plain(p.scenarios)||Object.keys(p).some(k=>!['version','scenarios'].includes(k)))deny();
  for(const [file,v] of Object.entries(p.scenarios as Record<string,unknown>)){
    if(!filePattern.test(file)||!plain(v)||typeof v.sha256!=='string'||!shaPattern.test(v.sha256)||
      Object.keys(v).some(k=>!['sha256','selections','providerReview'].includes(k)))deny();
    if(v.selections!==undefined&&(!Array.isArray(v.selections)||v.selections.some((a:unknown)=>!Array.isArray(a)||!a.length||a.some(x=>typeof x!=='string')||new Set(a).size!==a.length)))deny();
  }
  return p as unknown as ReviewPolicy;
}
export const reviewedExecution=readPolicy();
export function reviewedEntry(file:unknown,scenario?:unknown):{entry:Entry;sha256:string;text:string}|undefined {
  if(!reviewedExecution)return;
  if(typeof file!=='string'||!filePattern.test(file)||!Object.hasOwn(reviewedExecution.scenarios,file))return deny();
  const entry=reviewedExecution.scenarios[file];
  const fp=path.join(MASTER_DIR,'scenarios',file);
  const fd=fs.openSync(fp,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0));
  let bytes:Buffer;
  try {
    const st=fs.fstatSync(fd);
    if(!st.isFile()||st.nlink!==1||st.size>1024*1024||fs.realpathSync(fp)!==fp)deny();
    bytes=fs.readFileSync(fd);const after=fs.fstatSync(fd);
    if(bytes.length!==st.size||after.mtimeMs!==st.mtimeMs||after.ino!==st.ino)deny();
  }finally{fs.closeSync(fd);}
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  const sha256=createHash('sha256').update(bytes).digest('hex');
  if(sha256!==entry.sha256||scenario!==undefined&&JSON.stringify(load(text))!==JSON.stringify(scenario))deny();
  return {entry,sha256,text};
}
export function validateReviewedOverrides(only:unknown,tools:unknown,vars:unknown,entry:Entry,enabled:string[]){
  if((tools!==undefined&&(!plain(tools)||Object.keys(tools).length))||(vars!==undefined&&(!plain(vars)||Object.keys(vars).length)))deny();
  if(!enabled.length)deny();
  if(only===undefined)return;
  if(!Array.isArray(only)||!only.length||only.some(id=>typeof id!=='string'||!enabled.includes(id))||new Set(only).size!==only.length)deny();
  if(!entry.selections?.some(s=>s.length===only.length&&s.every(id=>only.includes(id))))deny();
}
export function checkReviewedNative(file:unknown,scenario:Scenario,only?:unknown,tools?:unknown,vars?:unknown):string|undefined{
  const r=reviewedEntry(file,scenario);
  if(!r)return;
  if(r.entry.providerReview||scenario.active===false||scenario.webhook!==undefined||
    !Array.isArray(scenario.steps)||scenario.steps.some(s=>!['set','wait'].includes(s.tool)||s.provider!==undefined))deny();
  // Native reviewed execution is intentionally a bounded local fixture. Private
  // external operations and runtime values belong in trusted provider callbacks.
  const literal=(v:unknown,depth=0):boolean=>depth<15&&(v===null||typeof v==='boolean'||typeof v==='number'&&Number.isFinite(v)||typeof v==='string'&&!v.includes('${')||Array.isArray(v)&&v.every(x=>literal(x,depth+1))||plain(v)&&Object.entries(v).every(([k,x])=>!['__proto__','constructor','prototype'].includes(k.toLowerCase())&&literal(x,depth+1)));
  if(!literal(scenario.vars??{})||scenario.steps.some(s=>s.when!==undefined||s.retry!==undefined||s.outputs!==undefined||!literal(s.with??{})||
    s.tool==='wait'&&(!Number.isFinite(s.with?.seconds??s.with?.sec??1)||Number(s.with?.seconds??s.with?.sec??1)<0||Number(s.with?.seconds??s.with?.sec??1)>60)))deny();
  validateReviewedOverrides(only,tools,vars,r.entry,scenario.steps.filter(s=>s.enabled!==false&&scenario.tools?.[s.tool]!==false).map(s=>s.id));
  return r.sha256;
}
// Registration is called by trusted owner code, not by a scenario filename or a request.
let registry:Readonly<Record<string,TrustedProvider>>=Object.freeze({});
let registered=false;
export function registerProviderCallbacks(providers:Readonly<Record<string,TrustedProvider>>){
  if(!reviewedExecution||!plain(providers))deny();
  const copy:Record<string,TrustedProvider>=Object.create(null);
  for(const [name,p] of Object.entries(providers)){
    if(!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(name)||!p||p.version!==1||typeof p.execute!=='function')deny();
    copy[name]=Object.freeze({version:1,tool:p.tool,execute:p.execute});
  }
  if(registered){
    if(Object.keys(copy).length!==Object.keys(registry).length||Object.entries(copy).some(([name,p])=>!Object.hasOwn(registry,name)||registry[name].tool!==p.tool||registry[name].execute!==p.execute))deny();
    return;
  }
  registry=Object.freeze(copy);registered=true;
}
export const registeredProviders=()=>registry;
