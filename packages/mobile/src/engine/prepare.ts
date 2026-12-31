import {FLOWS,yamlPath} from '../paths';
import {validateGraph,resolveChild,loadFlow} from '../schema/load';
import {Catalog,Profile,Step,Vars} from '../schema/model';
import {DataContext} from '../data/resolve';
import {ManualTrace,validateManualMappings} from '../schema/manual';
import {concrete,concreteStrategies} from '../selectors/resolve';
import {validateHelper} from '../commands/registry';
import {MobileProvider,providerState,profileBinding} from '../provider';
export interface PreparedStep {step:Step;data:DataContext;id:string;selectorRef?:string;helperName?:string;flowScope?:string;caseMediaUnsafe?:boolean;timeoutMs:number;onFailure:'none'|'screenshot'}
export interface PreparedRun {name:string;id:string;steps:PreparedStep[];data:DataContext;sensitive:boolean;allowEvidence:boolean;caseEvidenceScreenRefs?:string[];manual?:ManualTrace;sourceHash:string}
import {createHash} from 'node:crypto';
import fs from 'node:fs';
// Prepared objects retain resolved values; tag them in memory so an explicit
// provider plan cannot be replayed with no provider or a different provider.
const preparedOwners=new WeakMap<PreparedRun,{provider:MobileProvider;profile:string}>();
export function assertPreparedProvider(plan:PreparedRun,provider?:MobileProvider,profile?:Profile){
  providerState(provider);
  const owner=preparedOwners.get(plan);if(owner?.provider!==provider||owner&&(!profile||owner.profile!==profileBinding(profile)))throw new Error('Prepared provider or target mismatch');
}
export function prepare(file:string,p:Profile,values:Vars,catalog:Catalog,allowSecrets=true,provider?:MobileProvider):PreparedRun{
  providerState(provider);
  if(provider&&!allowSecrets)throw new Error('Project providers are unavailable in AI/MCP replay');
  const root=yamlPath(FLOWS,file);
  const first=validateGraph(root,[],{steps:0},provider);
  const rootData=new DataContext({...first.header.data,...values,APP_ID:p.appId},new Set<string>(),allowSecrets);
  const steps:PreparedStep[]=[];const hash=createHash('sha256');let sensitive=false;
  const credentialSyntax=/(?:\$\{SECRET:|(?:[A-Za-z0-9]+_)*(?:USERNAME|PASSWORD|PIN|TOTP|SSO)|\$\{[^}]*(?:password|passwd|credential|secret|totp|otp|pin|token|sso|username)[^}]*\}|auth\.)/i;
  function visit(target:string,incoming:DataContext,prefix:string,depth:number,inheritedFailure:'none'|'screenshot'='none',unsafeAncestor=false){
    if(depth>=12||steps.length>=5000)throw new Error('Expanded flow limit exceeded');
    const flow=loadFlow(target);
    const onFailure=flow.header.config?.onFailure??inheritedFailure;
    hash.update(fs.readFileSync(target));
    const data=new DataContext({...flow.header.data}).with(incoming.values);
    // Preserve secret redaction at the shared root; child values are scoped.
    const scope=incoming.with(data.values);
    if(flow.header.config?.platforms&&!flow.header.config.platforms.includes(p.platform))throw new Error('Flow does not support platform');
    if(flow.header.appId&&scope.resolve(flow.header.appId)!==p.appId)throw new Error('Flow appId does not match selected profile');
    flow.steps.forEach((raw,i)=>{
      const id=prefix+(i+1);
      if('runFlow' in raw){if(provider&&Object.keys(raw.runFlow.data??{}).some(key=>Object.hasOwn(values,key)))throw new Error('Nested flow cannot replace provider-bound data');visit(resolveChild(target,raw.runFlow.file),scope.with(scope.resolve(raw.runFlow.data??{})),id+'.',depth+1,onFailure,unsafeAncestor||credentialSyntax.test(JSON.stringify(raw)));return;}
      if('runScript' in raw&&!allowSecrets)throw new Error('Project helpers are unavailable in AI/MCP replay');
      if('inputText' in raw||'runScript' in raw)sensitive=true;
      const step=scope.resolve(raw);
      if(JSON.stringify(raw).includes('\${SECRET:')||credentialSyntax.test(JSON.stringify(raw)))sensitive=true;
      const sel=(s:import('../schema/model').Selector,point=false,selectorData=scope)=>{
        const actual=concrete(s,p.platform,catalog,selectorData);
        if('point' in actual){if(!point)throw new Error('Point only supported for tapOn');}
        else concreteStrategies(s,p.platform,catalog,selectorData);
      };
      if('tapOn' in step)sel(step.tapOn,true);
      if('inputText' in step&&typeof step.inputText!=='string'&&step.inputText.target)sel(step.inputText.target);
      if('clearText' in step)sel(step.clearText);
      if('assertVisible' in step)sel(step.assertVisible);
      if('assertNotVisible' in step)sel(step.assertNotVisible);
      if('assertText' in step)sel(step.assertText.target);
      if('waitFor' in step)sel(step.waitFor.target);
      if('scrollUntilVisible' in step)sel(step.scrollUntilVisible.target);
      if('runScript' in step)validateHelper(step.runScript.name,step.runScript.params,(selector,values)=>sel(selector,false,scope.with(values)),provider);
      // Extract only static catalog references from the UNRESOLVED source, never selector values.
      const rawTarget='tapOn'in raw?raw.tapOn:'clearText'in raw?raw.clearText:'assertVisible'in raw?raw.assertVisible:'assertNotVisible'in raw?raw.assertNotVisible:'assertText'in raw?raw.assertText.target:'waitFor'in raw?raw.waitFor.target:'scrollUntilVisible'in raw?raw.scrollUntilVisible.target:'inputText'in raw&&typeof raw.inputText==='object'?raw.inputText.target:undefined;
      const selectorRef=rawTarget&&'ref'in rawTarget&&/^[A-Za-z][A-Za-z0-9_.-]{0,159}$/.test(rawTarget.ref)&&Object.hasOwn(catalog,rawTarget.ref)?rawTarget.ref:undefined;
      const helperName='runScript' in raw&&/^[A-Za-z][A-Za-z0-9_.-]{0,159}$/.test(raw.runScript.name)?raw.runScript.name:undefined;
      const flowScope=/^[A-Za-z][A-Za-z0-9_.-]{0,159}$/.test(flow.header.id)?flow.header.id:undefined;
      steps.push({step,data:scope,id,selectorRef,helperName,flowScope,caseMediaUnsafe:unsafeAncestor||credentialSyntax.test(JSON.stringify(raw))||/(?:auth|login|logout|sign.?in|sign.?out|password|passcode|pin(?:key|screen)?|totp|mfa|otp|sso|credential)/i.test(flow.header.id+' '+flow.header.name+' '+target),timeoutMs:flow.header.config?.timeoutMs??20000,onFailure});
    });
  }
  visit(root,rootData,'',0);
  sensitive=sensitive||rootData.hasResolvedSecret||Boolean(provider);
  const caseEvidenceScreenRefs=first.header.config?.caseEvidenceScreenRefs;
  for(const ref of caseEvidenceScreenRefs??[]){if(!Object.hasOwn(catalog,ref))throw new Error('Unknown case evidence screen reference');concreteStrategies({ref},p.platform,catalog,rootData);}
  validateManualMappings(first.header.manual,steps.map(s=>s.id));
  const prepared={manual:first.header.manual,name:first.header.name,id:first.header.id,steps,data:rootData,sensitive,caseEvidenceScreenRefs,allowEvidence:p.allowEvidence&&!sensitive,sourceHash:hash.digest('hex')};
  if(provider)preparedOwners.set(prepared,{provider,profile:profileBinding(p)});
  return prepared;
}
