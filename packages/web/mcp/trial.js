import http from 'node:http';
import {createTools} from './tools.js';
import browserRuntime from '../src/playwright.js';
import commands from '../src/runner/commands.js';

const MAX_BYTES = 256 * 1024;
const MAX_STEPS = 30;
const MAX_NAVIGATIONS = 8;
const MAX_TOTAL_MS = 30_000;
const SAFE_STEPS = new Set([
  'openLink', 'assertVisible', 'assertNotVisible', 'assertText', 'assertTitle', 'assertUrl',
  'waitForVisible', 'waitForHidden', 'wait', 'waitForLoadState'
]);

function result(status, reason, metrics = {}) {
  return {status, verification: status === 'BLOCKED' ? 'none' : 'isolated-runtime',
    summary:{reason, ...metrics}};
}

function validPath(p) {
  return typeof p === 'string' && p.length <= 160 && /^\/(?:[A-Za-z0-9_.~-]+\/)*[A-Za-z0-9_.~-]*$/.test(p)
    && !p.split('/').some(seg => seg === '.' || seg === '..');
}

function resolvePolicy(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p) || p.enabled !== true
    || Object.keys(p).some(k=>!['enabled','origin','paths','timeoutMs'].includes(k))) return null;
  let origin;
  try {
    const u = new URL(p.origin);
    if (u.origin !== p.origin || u.protocol !== 'http:' || !u.port
      || !['127.0.0.1','[::1]'].includes(u.hostname)) return null;
    origin = u.origin;
  } catch { return null; }
  if (!Array.isArray(p.paths) || !p.paths.length || p.paths.length > 30
    || new Set(p.paths).size !== p.paths.length || !p.paths.every(validPath)) return null;
  const timeoutMs = p.timeoutMs ?? 5000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 10000) return null;
  return {origin, paths:new Set(p.paths), timeoutMs};
}

// Direct HTTP to an explicitly approved literal loopback target, with a single
// bounded GET, no credentials, cookies, proxies or redirect following.
// Do NOT issue live network requests from the browser.
function getFixture(url, timeout) {
  return new Promise((resolve, reject)=>{
    let settled=false, req, timer;
    const finish=(err,value)=>{
      if (settled) return;
      settled=true;
      clearTimeout(timer);
      if (err) {
        req?.destroy();
        reject(new Error(err));
      } else resolve(value);
    };
    try {
      req=http.request(url,{
        method:'GET',agent:false,headers:{Accept:'text/html','Accept-Encoding':'identity'}
      },res=>{
        const contentType=String(res.headers['content-type']||'').split(';')[0].trim().toLowerCase();
        const encoding=String(res.headers['content-encoding']||'identity').toLowerCase();
        if (res.statusCode!==200 || contentType!=='text/html' || encoding!=='identity') {
          return finish('FIXTURE_RESPONSE_REJECTED');
        }
        let total=0;
        const parts=[];
        res.on('data',part=>{
          total+=part.length;
          if(total>MAX_BYTES) finish('FIXTURE_TOO_LARGE');
          else if(!settled)parts.push(part);
        });
        res.on('error',()=>finish('FIXTURE_CONNECTION_FAILED'));
        res.on('aborted',()=>finish('FIXTURE_CONNECTION_FAILED'));
        res.on('end',()=>finish(null,Buffer.concat(parts)));
      });
      req.on('error',()=>finish('FIXTURE_CONNECTION_FAILED'));
      timer=setTimeout(()=>finish('FIXTURE_TIMEOUT'),timeout);
      req.end();
    } catch { finish('FIXTURE_CONNECTION_FAILED'); }
  });
}

const htmlHeaders = {
  'content-type':'text/html; charset=utf-8',
  'content-security-policy':"sandbox; default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; object-src 'none'; frame-src 'none'; child-src 'none'; connect-src 'none'; form-action 'none'; base-uri 'none'",
  'x-content-type-options':'nosniff',
  'cache-control':'no-store'
};

export async function trial({projectRoot,writeTool,draft,policy}={}) {
  const allowed=resolvePolicy(policy);
  if(!allowed)return result('BLOCKED','OPERATOR_POLICY_REQUIRED');
  if(writeTool!=='web_write_flow')return result('BLOCKED','TRIAL_FLOW_ONLY');
  if (typeof draft?.path!=='string' || draft.path.length>180 ||
      /^suites\//i.test(draft.path) || !/\.(yml|yaml)$/i.test(draft.path) ||
      !draft.path.split('/').every(s=>/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,79}$/.test(s) &&
        !s.startsWith('_run_') && !/\.local(?:\.|$)/i.test(s)) ||
      draft.overwrite===true || Object.hasOwn(draft,'expectedSha256'))
    return result('BLOCKED','NEW_FLOW_PATH_REQUIRED');
  // Reuse the real authoring adapter's strict flow validation. Never call a
  // writer, and never create a project directory, YAML or report for a trial.
  try {
    const validate=createTools({projectRoot}).find(t=>t.name==='web_validate_flow');
    validate.handler({name:draft?.name,steps:draft?.steps});
  } catch { return result('BLOCKED','INVALID_DRAFT'); }
  const steps=draft.steps;
  if(steps.length>MAX_STEPS || !steps[0]?.openLink)
    return result('BLOCKED','TRIAL_BOUNDS_OR_INITIAL_NAVIGATION');
  let navCount=0;
  for(const step of steps) {
    const [cmd,val]=Object.entries(step)[0];
    if(!SAFE_STEPS.has(cmd))return result('BLOCKED','UNSAFE_INTERACTION');
    if(cmd==='openLink' && (!validPath(val) || !allowed.paths.has(val) || ++navCount>MAX_NAVIGATIONS))
      return result('BLOCKED','PATH_NOT_APPROVED_OR_NAVIGATION_LIMIT');
    if(cmd==='wait' && val>1000)return result('BLOCKED','WAIT_LIMIT');
    if(cmd==='waitForLoadState' && val==='networkidle')return result('BLOCKED','UNSUPPORTED_DYNAMIC_WAIT');
  }

  let browser,context,page,denyProxy,pending=null, unexpected=0, completed=0, assertionsPassed=0, requests=0;
  const deadline=Date.now()+MAX_TOTAL_MS;
  const timeLeft=()=>{
    const ms=Math.min(allowed.timeoutMs,deadline-Date.now());
    if(ms<1)throw new Error('TRIAL_DEADLINE');
    return ms;
  };
  const stats=()=>({steps:steps.length,completed,assertionsPassed,requests,blockedRequests:unexpected});
  const blocked=()=>result('BLOCKED','UNEXPECTED_BROWSER_TRAFFIC_OR_NAVIGATION',stats());
  try {
    // A local deny-all proxy is a second barrier for browser-initiated
    // traffic that might not surface through Playwright routing (e.g. preconnect).
    // The proxy never forwards requests; only the separately scoped Node HTTP
    // client above makes a fixture request.
    denyProxy=http.createServer((_req,res)=>{unexpected++;res.writeHead(403);res.end();});
    denyProxy.on('connect',(_req,socket)=>{unexpected++;socket.destroy();});
    denyProxy.on('upgrade',(_req,socket)=>{unexpected++;socket.destroy();});
    await new Promise((resolve,reject)=>{
      denyProxy.once('error',reject);
      denyProxy.listen(0,'127.0.0.1',resolve);
    });
    browser=await browserRuntime.playwright().chromium.launch({
      headless:true,timeout:timeLeft(),proxy:{
        server:'http://127.0.0.1:'+denyProxy.address().port,bypass:'<-loopback>'
      },
      args:['--disable-background-networking','--disable-sync','--no-first-run','--disable-quic',
        '--dns-prefetch-disable','--host-resolver-rules=MAP * ~NOTFOUND']
    });
    context=await browser.newContext({javaScriptEnabled:false,serviceWorkers:'block',acceptDownloads:false,
      ignoreHTTPSErrors:false,bypassCSP:false,permissions:[]});
    // Register both interceptors before creating any page. Only the current
    // explicit main-frame GET is fulfilled using Node-fetched bytes, and never
    // forwarded to the network; every other request is aborted.
    await context.route('**/*',async route=>{
      try {
        const req=route.request();
        if(pending && !pending.used && req.method()==='GET' && req.isNavigationRequest()
          && req.url()===pending.url && req.frame()===page.mainFrame() && !req.redirectedFrom()) {
          pending.used=true;
          await route.fulfill({status:200,headers:htmlHeaders,body:pending.body});
        } else {
          unexpected++;
          await route.abort('blockedbyclient');
        }
      } catch {
        unexpected++;
        try { await route.abort('blockedbyclient'); } catch {}
      }
    });
    await context.routeWebSocket('**/*', async ws=>{
      unexpected++;
      try{await ws.close();}catch{}
    });
    page=await context.newPage();
    context.on('page',other=>{if(other!==page){unexpected++;void other.close().catch(()=>{});}});
    page.on('download',d=>{unexpected++;void d.cancel().catch(()=>{});});
    let expectedUrl=null;
    for(const step of steps) {
      const [cmd,val]=Object.entries(step)[0];
      if(unexpected)return blocked();
      if(cmd==='openLink') {
        const url=allowed.origin+val;
        requests++;
        let body;
        try {body=await getFixture(url,timeLeft());}
        catch(e){return result('FAIL',[
          'FIXTURE_RESPONSE_REJECTED','FIXTURE_TOO_LARGE','FIXTURE_CONNECTION_FAILED','FIXTURE_TIMEOUT','TRIAL_DEADLINE'
        ].includes(e.message)?e.message:'FIXTURE_CONNECTION_FAILED',stats());}
        pending={url,body,used:false};
        try {
          await commands.openLink(page,context,{value:url,props:{}},null,{timeout:timeLeft()});
          if(!pending.used || page.url()!==url || unexpected)return blocked();
          expectedUrl=url;
        } finally { pending=null; }
      } else {
        const args=typeof val==='object'?{value:undefined,props:val}:{value:val,props:{}};
        await commands[cmd](page,context,args,null,{timeout:timeLeft()});
        if(cmd.startsWith('assert'))assertionsPassed++;
      }
      if(unexpected || page.url()!==expectedUrl)return blocked();
      completed++;
    }
    if(unexpected || assertionsPassed===0 || Date.now()>deadline)return blocked();
    return result('PASS','STATIC_FIXTURE_ASSERTIONS_PASSED',stats());
  } catch {
    if(unexpected)return blocked();
    return result('FAIL',browser?'STEP_FAILED':'CHROMIUM_UNAVAILABLE',stats());
  } finally {
    if(context)try{await context.close();}catch{}
    if(browser)try{await browser.close();}catch{}
    if(denyProxy){denyProxy.closeAllConnections();await new Promise(resolve=>denyProxy.close(resolve));}
  }
}
