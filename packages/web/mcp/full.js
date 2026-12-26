import fs from 'node:fs';
import full from '../src/studio/ai-full.js';

const suiteId={type:'string',pattern:'^[a-zA-Z0-9_.-]{1,220}$'};
const runId={type:'string',pattern:'^[a-z0-9]{1,64}$'};
const browser={enum:['chromium','firefox','webkit']};
const timeout={type:'integer',minimum:1000,maximum:60000};
const schema=(properties,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false});
const invalid=()=>{throw new Error('Full Web operation rejected')};
function exact(a,keys,req=[]){
  if(!a||typeof a!=='object'||Array.isArray(a)||Object.keys(a).some(k=>!keys.includes(k))||req.some(k=>!Object.hasOwn(a,k)))invalid();}
function validId(v,re){return typeof v==='string'&&re.test(v);}
const count=v=>Number.isSafeInteger(v)&&v>=0&&v<=1e9?v:null;
function safeStatus(s){
  if(!s||!validId(s.runId,/^[a-z0-9]{1,64}$/)||
     !['queued','running','done','error'].includes(s.status)||
     !['PENDING','PASS','FAIL','CANCELLED'].includes(s.outcome))invalid();
  return {runId:s.runId,status:s.status,outcome:s.outcome,summary:{
    total:count(s.summary?.total),passed:count(s.summary?.passed),failed:count(s.summary?.failed)
  }};
}
export function createFullTools({projectRoot,policy,request}={}){
  if(typeof projectRoot!=='string'||fs.realpathSync(projectRoot)!==projectRoot||!fs.statSync(projectRoot).isDirectory()||
      !policy||policy.enabled!==true||typeof request!=='function'||typeof policy.environment!=='string'||
      !/^[a-z0-9][a-z0-9_.-]{0,79}$/.test(policy.environment))invalid();
  const baseUrl=full.exactBaseUrl(policy.baseUrl);
  const fixed={environment:policy.environment,baseUrl};
  // The root gateway provides request() bound to the one operator-approved
  // localhost Studio and verifies its engine/project fingerprint before calls.
  const own=new Set();
  const ownId=a=>{exact(a,['runId'],['runId']);if(!validId(a.runId,/^[a-z0-9]{1,64}$/)||!own.has(a.runId))invalid();return a.runId;};
  return [
    {name:'web_full_list',readOnly:true,description:'List eligible local Web suite IDs for the operator-approved Full environment and base URL. No suite source or project data.',inputSchema:schema({},[]),handler:async a=>{
      exact(a,[]);
      const r=await request('POST','/api/ai/full/list',fixed);
      if(!r||!Array.isArray(r.suites))invalid();
      return {suites:r.suites.slice(0,100).filter(s=>validId(s?.suiteId,/^[a-zA-Z0-9_.-]{1,220}$/)).map(s=>({suiteId:s.suiteId}))};
    }},
    {name:'web_full_run',readOnly:false,description:'Run an existing reviewed native Playwright suite in the explicitly approved test environment. May interact with the test application and create data; no AI target, data, TLS, persistent profile or shell preStep override.',inputSchema:schema({suiteId,browser,timeout},['suiteId']),handler:async a=>{
      exact(a,['suiteId','browser','timeout'],['suiteId']);
      if(!validId(a.suiteId,/^[a-zA-Z0-9_.-]{1,220}$/)||own.size>=100||
        (a.browser!==undefined&&!browser.enum.includes(a.browser))||
        (a.timeout!==undefined&&(!Number.isInteger(a.timeout)||a.timeout<1000||a.timeout>60000)))invalid();
      const r=safeStatus(await request('POST','/api/ai/full/run',{...fixed,suiteId:a.suiteId,
        ...(a.browser!==undefined?{browser:a.browser}:{}),...(a.timeout!==undefined?{timeout:a.timeout}:{})}));
      own.add(r.runId);return r;
    }},
    {name:'web_full_status',readOnly:true,description:'Get bounded status and test counts for a Web Full run started by this MCP session.',inputSchema:schema({runId}),handler:async a=>{
      const id=ownId(a);const r=safeStatus(await request('GET','/api/ai/full/run/'+id+'/status'));if(r.runId!==id)invalid();return r;
    }},
    {name:'web_full_cancel',readOnly:false,description:'Request cancellation of an active Web Full run started by this MCP session. Does not roll back test data.',inputSchema:schema({runId}),handler:async a=>{
      const id=ownId(a);const r=await request('DELETE','/api/ai/full/run/'+id);if(r?.ok!==true)invalid();return {requested:true};
    }}
  ];
}
