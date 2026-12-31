'use strict';
// This validates a host's explicitly passed callback object. It does not load
// modules and cannot authenticate hostile code already running in this process.
const own=(o,k)=>Object.hasOwn(o,k);
const plain=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.getPrototypeOf(v)===Object.prototype;
const reject=()=>{throw Error('Invalid local provider contract');};
function callbackNames(xs){
 if(!Array.isArray(xs)||xs.length>32||xs.some(k=>typeof k!=='string'||!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(k)||['version','constructor','prototype'].includes(k))||new Set(xs).size!==xs.length)reject();
 return xs;
}
function validateLocalProvider(provider,{required=[],optional=[]}={}){
 required=callbackNames(required);optional=callbackNames(optional);
 if(!required.length||optional.some(k=>required.includes(k))||!plain(provider))reject();
 const keys=Reflect.ownKeys(provider),allowed=new Set(['version',...required,...optional]);
 if(keys.some(k=>!allowed.has(k))||!own(provider,'version')||required.some(k=>!own(provider,k)))reject();
 const contract=Object.create(null);
 for(const key of keys){
  const d=Object.getOwnPropertyDescriptor(provider,key);
  if(!d||!own(d,'value')||(key==='version'?d.value!==1:typeof d.value!=='function'))reject();
  contract[key]=d.value;
 }
 return Object.freeze(contract);
}
// These names are control-envelope fields, not arbitrary payload/fixture keys.
const providerKeys=new Set(['provider','providers','providerModule','providerPath','responseProvider','reportAdapter','rawContext','rawOutput','rawResult','rawRows','transactionProvider','transactionAdapter','accountProvider','authProvider','lifecycleProvider','evidenceProvider','privateAdapter','privateAdapters','privateProvider','privateProviders','adapterModule','adapterPath','onRawResult','onResult','resolveAccount','resolveDataset','resolveAuthProfile','beforeFlow','onCapture','includeHeaders','initialVars','localExtension','local-extension','extensionFile','providerFile','providerKey','provider-key','reviewTarget','listAccounts','verifyBusinessScreen','verifyAuthenticated','verifyLoggedOut','onOutcome','preSteps']);
function hasLocalProviderOption(object){
 return object!==null&&typeof object==='object'&&Object.keys(object).some(k=>providerKeys.has(k));
}
module.exports={validateLocalProvider,hasLocalProviderOption};
