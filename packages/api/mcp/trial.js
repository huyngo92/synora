import http from 'node:http';
import https from 'node:https';
import {performance} from 'node:perf_hooks';
import {inspectTrialDraft} from './tools.js';

const methods=new Set(['GET','HEAD']);
const policyKeys=new Set(['enabled','origin','paths','timeoutMs']);
const boundedStaticPath=/^\/(?:[A-Za-z0-9_.~-]+(?:\/[A-Za-z0-9_.~-]+)*\/?)?$/;
const blocked=(reason)=>({status:'BLOCKED',verification:'none',summary:{reason,requestCount:0}});
const validStaticPath=(p)=>typeof p==='string'&&p.length<=500&&boundedStaticPath.test(p)&&!p.split('/').some(part=>part==='.'||part==='..');

function checkedPolicy(policy){
  if(!policy||typeof policy!=='object'||Array.isArray(policy)||Object.keys(policy).some(k=>!policyKeys.has(k))||policy.enabled!==true)return null;
  if(typeof policy.origin!=='string'||policy.origin.length>300)return null;
  let u;
  try{u=new URL(policy.origin)}catch{return null}
  // Require the exact canonical origin, not an entire URL or a host alias.
  if(u.origin!==policy.origin||u.username||u.password||!['https:','http:'].includes(u.protocol))return null;
  if(u.protocol==='http:'&&!['127.0.0.1','[::1]'].includes(u.hostname))return null;
  if(!Array.isArray(policy.paths)||policy.paths.length<1||policy.paths.length>100||!policy.paths.every(validStaticPath))return null;
  const timeoutMs=policy.timeoutMs===undefined?5000:policy.timeoutMs;
  if(!Number.isInteger(timeoutMs)||timeoutMs<1000||timeoutMs>10000)return null;
  return {origin:u.origin,paths:new Set(policy.paths),timeoutMs};
}

// Direct, one-shot status-only request. No cookies, auth, proxy, redirect, body capture or retry.
// A dedicated socket agent prevents reuse of a client or its mutable session state.
function checkStatus(url,method,timeoutMs){
  return new Promise(resolve=>{
    const client=url.protocol==='https:'?https:http,started=performance.now();
    const agent=new client.Agent({keepAlive:false,maxSockets:1,...(url.protocol==='https:'?{rejectUnauthorized:true}:{})});
    let request,done=false,timer;
    function finish(result){
      if(done)return;
      done=true;
      clearTimeout(timer);
      if(request&&!request.destroyed)request.destroy();
      agent.destroy();
      resolve({...result,durationMs:Math.min(60000,Math.round(performance.now()-started))});
    }
    timer=setTimeout(()=>finish({reason:'TIMEOUT'}),timeoutMs);
    try{
      request=client.request(url,{method,agent,headers:{Accept:'*/*'},...(url.protocol==='https:'?{rejectUnauthorized:true}:{})},res=>{
        // Never buffer or expose response data. A redirect is returned to the caller as failure.
        const observedStatus=res.statusCode;res.on('error',()=>{});res.destroy();
        finish({observedStatus});
      });
      request.on('error',()=>finish({reason:'CONNECTION_FAILED'}));
      request.end();
    }catch{finish({reason:'CONNECTION_FAILED'})}
  });
}

/**
 * Run exactly one operator-approved, unauthenticated static GET/HEAD.
 * The gateway owns session budgets, exact draft proof and commit gating.
 * Policy is trusted local operator input, never MCP tool arguments.
 */
export async function trial({projectRoot,writeTool,draft,policy}={}){
  if(writeTool!=='api_write_request')return blocked('UNSUPPORTED_WRITE_TOOL');
  const allowed=checkedPolicy(policy);
  if(!allowed)return blocked('POLICY_DISABLED_OR_INVALID');
  let validated;
  try{validated=inspectTrialDraft({projectRoot,draft})}catch{return blocked('INVALID_DRAFT_OR_DESTINATION')}
  if(!methods.has(validated.method))return blocked('METHOD_NOT_READ_ONLY');
  const args=draft.request;
  if((args.baseUrlVariable??'baseUrl')!=='baseUrl'||args.bearerVariable!==undefined||args.jsonBody!==undefined||validated.variables.some(v=>v!=='baseUrl'))return blocked('AUTH_BODY_OR_VARIABLES_NOT_ALLOWED');
  if(!validStaticPath(args.urlPath)||!allowed.paths.has(args.urlPath))return blocked('PATH_NOT_APPROVED');
  const url=new URL(allowed.origin+args.urlPath);
  if(url.origin!==allowed.origin||url.pathname!==args.urlPath||url.search||url.hash)return blocked('PATH_NOT_APPROVED');
  const result=await checkStatus(url,validated.method,allowed.timeoutMs);
  const summary={requestCount:1,expectedStatus:validated.expectedStatus,durationMs:result.durationMs};
  if(result.reason)return {status:'FAIL',verification:'live-readonly',summary:{...summary,reason:result.reason}};
  const observedStatus=result.observedStatus;
  if(!Number.isInteger(observedStatus))return {status:'FAIL',verification:'live-readonly',summary:{...summary,reason:'INVALID_RESPONSE'}};
  if(observedStatus>=300&&observedStatus<400)return {status:'FAIL',verification:'live-readonly',summary:{...summary,observedStatus,reason:'REDIRECT_NOT_ALLOWED'}};
  const ok=observedStatus===validated.expectedStatus;
  return {status:ok?'PASS':'FAIL',verification:'live-readonly',summary:{...summary,observedStatus,reason:ok?'STATUS_MATCH':'STATUS_MISMATCH'}};
}
