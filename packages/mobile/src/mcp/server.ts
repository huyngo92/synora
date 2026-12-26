import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {reviewDigest,stageAiDraft} from './review';
export {reviewDigest} from './review';
import {z} from 'zod/v3';
import {profiles,profile,environment} from '../data/resolve';
import {loadCatalog,validateGraph} from '../schema/load';
import {RecorderSession} from '../recorder/session';
import {runFlow} from '../engine/run';
import {prepare} from '../engine/prepare';
import {FLOWS,yamlPath} from '../paths';
import {step,header,Profile} from '../schema/model';
export function allowsAiEvidence(p:Pick<Profile,'allowEvidence'|'allowAiEvidence'>,env?:string){
  return p.allowEvidence&&p.allowAiEvidence&&env==='synthetic';
}
function aiProfile(p:Profile,env?:string){if(!p.allowAiAutomation||env!=='synthetic')throw new Error('AI requires approved synthetic device profile');return p;}
const text=(value:unknown)=>({content:[{type:'text' as const,text:JSON.stringify(value)}]});
export function createMcp(deps:{open?:typeof RecorderSession.open;run?:typeof runFlow;profile?:typeof profile;profiles?:typeof profiles;environment?:typeof environment;catalog?:typeof loadCatalog}={}){
  const server=new McpServer({name:'synora-mobile',version:'0.1.0'});
  let session:RecorderSession|undefined;
  let operation=false;
  let shutdown=false;
  let replayAbort:AbortController|undefined;
  let pending:Promise<unknown>|undefined;
  const exclusive=<T>(fn:()=>Promise<T>|T):Promise<T>=>{
    if(operation||shutdown)return Promise.reject(new Error('Mobile tool busy or shutting down'));
    operation=true;
    const work=Promise.resolve().then(fn);
    pending=work;
    return work.finally(()=>{operation=false;pending=undefined;});
  };
  let aiEvidence=false;
  const guard=<T>(fn:()=>Promise<T>|T)=>Promise.resolve().then(fn).catch(()=>{throw new Error('Mobile tool unavailable, invalid input, or evidence policy denied');});
  server.tool('list_devices','List configured test-device profile names and platform, without identifiers',{},async()=>guard(()=>text(Object.entries((deps.profiles??profiles)()).map(([id,p])=>({id,platform:p.platform,aiAllowed:p.allowAiAutomation,configured:!p.udid.startsWith('REPLACE_')})))));
  server.tool('start_session','Acquire an exclusive test session', {device:z.string(),env:z.string().optional()},async({device,env})=>guard(async()=>{
    if(session)throw new Error('Session exists');
    return exclusive(async()=>{const selected=aiProfile((deps.profile??profile)(device),env);session=await (deps.open??RecorderSession.open)(selected,(deps.catalog??loadCatalog)(),(deps.environment??environment)(env));aiEvidence=allowsAiEvidence(selected,env);return text({id:session.id,aiEvidence});});
  }));
  server.tool('inspect_screen','List visible, static catalog references on an approved synthetic session; no images or XML',{},async()=>guard(async()=>{
    if(!session||!aiEvidence)throw new Error('AI evidence requires explicit synthetic profile and environment consent');
    return text(await exclusive(()=>session!.inspectForAi()));
  }));
  server.tool('perform_step','Execute one typed mobile action; input must use a variable reference',{action:z.unknown()},async({action})=>guard(async()=>{
    if(!session)throw new Error('No session');return text(await exclusive(()=>session!.action(step.parse(action),true)));
  }));
  server.tool('draft_flow','Return YAML for successfully executed steps',{metadata:z.unknown()},async({metadata})=>guard(()=>{
    if(!session)throw new Error('No session');return exclusive(()=>{const yaml=session!.draft(header.parse(metadata));return text({yaml,reviewDigest:reviewDigest(yaml)});});
  }));
  server.tool('save_flow','Stage YAML for independent local review; cannot publish or execute the staged draft',{file:z.string(),metadata:z.unknown(),reviewDigest:z.string().regex(/^[a-f0-9]{64}$/)},async({file,metadata,reviewDigest:approved})=>guard(()=>{
    if(!session)throw new Error('No session');return exclusive(()=>{if(reviewDigest(session!.draft(metadata))!==approved)throw new Error('Review digest does not match current draft');return text(stageAiDraft(file,session!.draft(metadata)));});
  }));
  server.tool('end_session','Release owned Appium session and device lease',{},async()=>guard(async()=>{return exclusive(async()=>{if(session){await session.close();session=undefined;aiEvidence=false;}return text({ok:true});});}));
  server.tool('validate_flow','Validate YAML syntax, schema and nested flow references',{file:z.string()},async({file})=>guard(()=>{const f=validateGraph(yamlPath(FLOWS,file));return text({valid:true,id:f.header.id,steps:f.steps.length});}));
  server.tool('run_flow','Replay validated YAML on a configured test profile',{file:z.string(),device:z.string(),env:z.string().optional()},async({file,device,env})=>guard(async()=>{
    if(session)throw new Error('End interactive session before replay');
    return exclusive(async()=>{replayAbort=new AbortController();try{const target=yamlPath(FLOWS,file);const selected={...aiProfile((deps.profile??profile)(device),env),allowEvidence:false,allowAiEvidence:false};const values=(deps.environment??environment)(env),catalog=(deps.catalog??loadCatalog)();const prepared=prepare(target,selected,values,catalog,false);const result=await (deps.run??runFlow)({file:target,device,profile:selected,values,catalog,prepared,signal:replayAbort.signal});return text({status:result.status,stepCount:result.steps.length});}finally{replayAbort=undefined;}});
  }));
  server.server.onclose=()=>{
    shutdown=true;replayAbort?.abort();session?.cancelPending();
    // Wait for in-flight device action before closing. A failed cleanup retains its lease.
    void (async()=>{await pending?.catch(()=>{});if(session)await session.close();})().catch(()=>{process.stderr.write('Mobile session cleanup failed; inspect device lease before recovery\n');});
  };
  return server;
}
export async function startMcp(){await createMcp().connect(new StdioServerTransport());}
if(require.main===module)startMcp().catch(()=>{process.exitCode=2;});
