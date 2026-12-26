import {ChildProcess,spawn} from 'node:child_process';
import net from 'node:net';
import {appiumEndpoint,isDriverPortLeased} from '../session/lease';
import {Profile} from '../schema/model';
import {checkAppiumReady,localAppiumUrl} from '../engine/device-gate';
import {check,delay} from '../engine/errors';
import {appiumLogReader} from './appium-log';

interface ServerOptions {
  spawn?:(args:string[])=>ChildProcess;
  timeoutMs?:number;
  pollMs?:number;
  stopTimeoutMs?:number;
  onEvent?:(message:string)=>void;
  onLog?:(message:string)=>void;
}
type Stop=()=>Promise<void>;
export class AppiumServerError extends Error {}

async function listening(url:URL,signal:AbortSignal){
  check(signal);
  return new Promise<boolean>((resolve,reject)=>{
    const socket=net.connect({host:url.hostname.replace(/^\[|\]$/g,''),port:Number(url.port||(url.protocol==='https:'?443:80))});
    const finish=(value:boolean|Error)=>{
      signal.removeEventListener('abort',abort);socket.destroy();
      if(value instanceof Error)reject(value);else resolve(value);
    };
    const abort=()=>{try{check(signal);}catch(e){finish(e as Error);}};
    const fail=()=>finish(new AppiumServerError('Cannot inspect local Appium port'));
    socket.once('connect',()=>finish(true));
    socket.once('error',(error:NodeJS.ErrnoException)=>error.code==='ECONNREFUSED'?finish(false):fail());
    // A timeout is not evidence of an unused port: fail closed.
    socket.setTimeout(1000,fail);
    signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
  });
}

async function ensureServer(profile:Profile,signal:AbortSignal,options:ServerOptions):Promise<Stop>{
  const url=localAppiumUrl(profile);
  if(isDriverPortLeased(appiumEndpoint(profile).port))throw new AppiumServerError('Appium listener port is already leased to a device driver');
  const timeoutMs=options.timeoutMs??30000;
  const probe=()=>checkAppiumReady(profile,fetch,AbortSignal.any([signal,AbortSignal.timeout(Math.min(1000,timeoutMs))]));
  check(signal);
  try{await probe();check(signal);options.onEvent?.('Appium server ready; using existing server');return async()=>{};}catch{check(signal);}
  if(await listening(url,signal))throw new AppiumServerError('Appium port is occupied but not ready; check the existing server without stopping it');
  // An existing HTTPS server may be reused, but no automatic certificate provisioning.
  if(url.protocol!=='http:'||!url.port||Number(url.port)<1024)throw new AppiumServerError('Automatic Appium startup requires a local HTTP endpoint with an explicit unprivileged port');
  const args=['--address',url.hostname.replace(/^\[|\]$/g,''),'--port',url.port,
    '--base-path',url.pathname,'--log-level',options.onLog?'info':'error'];
  check(signal);
  const child=(options.spawn??(args=>spawn('appium',args,{shell:false,stdio:options.onLog?['ignore','pipe','pipe']:'ignore'})))(args);
  if(options.onLog){child.stdout?.on('data',appiumLogReader(options.onLog));child.stderr?.on('data',appiumLogReader(options.onLog));}
  let done=false;
  const closed=new Promise<void>(resolve=>{child.once('close',()=>{done=true;resolve();});});
  child.on('error',()=>{/* Never print child errors or Appium output. */});
  const waitForExit=async(ms:number)=>{
    let timer:NodeJS.Timeout|undefined;
    try{await Promise.race([closed,new Promise<void>(resolve=>{timer=setTimeout(resolve,ms);})]);}
    finally{if(timer)clearTimeout(timer);}
  };
  const stop:Stop=async()=>{
    if(done)return;
    child.kill('SIGTERM');await waitForExit(options.stopTimeoutMs??2000);
    if(!done){child.kill('SIGKILL');await waitForExit(options.stopTimeoutMs??2000);}
    if(!done)throw new AppiumServerError('Owned Appium server cleanup failed');
    options.onEvent?.('Owned Appium server stopped');
  };
  try{
    options.onEvent?.('Starting local Appium server');
    const deadline=Date.now()+timeoutMs;
    while(Date.now()<deadline){
      check(signal);
      if(done)throw new AppiumServerError('Appium failed to start; check the installed appium executable and endpoint');
      try{
        await probe();check(signal);
        // Give a child that lost a bind race time to report exit.
        await delay(options.pollMs??100,signal);
        if(done)throw new AppiumServerError('Appium exited during startup');
        options.onEvent?.('Owned Appium server ready');return stop;
      }catch{check(signal);if(done)throw new AppiumServerError('Appium failed to start');}
      await delay(Math.min(options.pollMs??100,Math.max(1,deadline-Date.now())),signal);
    }
    throw new AppiumServerError('Appium startup timed out');
  }catch(error){await stop();throw error;}
}

/** CLI-scoped lifecycle: validate first, reuse existing servers, stop only owned children. */
export async function withAppiumServers<T>(profiles:Profile[],action:()=>Promise<T>,signal=new AbortController().signal,options:ServerOptions={}):Promise<T>{
  const listeners=new Map<number,string>();
  for(const profile of profiles){const e=appiumEndpoint(profile),old=listeners.get(e.port);if(old&&old!==e.key)throw new AppiumServerError('Conflicting Appium base paths or listeners on the same port');listeners.set(e.port,e.key);}
  const unique=new Map<string,Profile>();
  for(const profile of profiles){
    const url=localAppiumUrl(profile),key=url.origin;
    const previous=unique.get(key);
    if(previous&&localAppiumUrl(previous).pathname!==url.pathname)throw new AppiumServerError('Conflicting Appium base paths on the same endpoint');
    unique.set(key,profile);
  }
  const stops:Stop[]=[];
  try{
    for(const profile of unique.values())stops.push(await ensureServer(profile,signal,options));
    check(signal);return await action();
  }finally{
    let cleanupFailed=false;
    for(const stop of stops.reverse())try{await stop();}catch{cleanupFailed=true;}
    if(cleanupFailed)throw new AppiumServerError('Owned Appium server cleanup failed');
  }
}

/** One pool per Studio process. Recorders may outlive individual HTTP requests.
 * Share startup, wait for concurrent shutdown, and stop only the last owned use.
 */
export class StudioServerPool {
  private entries=new Map<string,{path:string;port:number;refs:number;ready:Promise<Stop>;closing?:Promise<void>}>();
  private logs=new Map<string,Array<{at:string;message:string}>>();
  private states=new Map<string,'starting'|'owned'|'external'|'stopped'|'error'>();
  private append(key:string,message:string){
    let lines=this.logs.get(key);if(!lines){if(this.logs.size>=32)this.logs.delete(this.logs.keys().next().value!);lines=[];this.logs.set(key,lines);}
    lines.push({at:new Date().toISOString(),message});if(lines.length>500)lines.splice(0,lines.length-500);
  }
  private start:(p:Profile)=>Promise<Stop>;
  constructor(start?:(p:Profile)=>Promise<Stop>){
    this.start=start??(async p=>{
      const key=localAppiumUrl(p).origin;
      this.states.set(key,'starting');
      try{return await ensureServer(p,new AbortController().signal,{
        onEvent:message=>{this.append(key,message);
          if(message.includes('using existing'))this.states.set(key,'external');
          else if(message==='Owned Appium server ready')this.states.set(key,'owned');
          else if(message==='Owned Appium server stopped')this.states.set(key,'stopped');
        },onLog:message=>this.append(key,message)
      });}catch(e){this.states.set(key,'error');this.append(key,'Appium startup failed');throw e;}
    });
  }
  diagnostics(p:Profile){
    const key=localAppiumUrl(p).origin;
    return {state:this.states.get(key)??'stopped',refs:this.entries.get(key)?.refs??0,lines:this.logs.get(key)??[]};
  }
  async acquire(p:Profile):Promise<Stop>{
    const url=localAppiumUrl(p),key=url.origin;
    const {port}=appiumEndpoint(p);
    if([...this.entries.entries()].some(([other,entry])=>other!==key&&entry.port===port))throw new AppiumServerError('Conflicting Appium listeners on the same port');
    let e=this.entries.get(key);
    if(e?.closing){await e.closing;return this.acquire(p);}
    if(e&&e.path!==url.pathname)throw new AppiumServerError('Conflicting Appium base paths on the same endpoint');
    if(!e){e={path:url.pathname,port,refs:0,ready:this.start(p)};this.entries.set(key,e);}
    e.refs++;
    let stop:Stop;
    try{stop=await e.ready;}catch(err){if(this.entries.get(key)===e)this.entries.delete(key);throw err;}
    const entry=e;let released:Promise<void>|undefined;
    return ()=>released??=(async()=>{
      if(--entry.refs!==0)return;
      // Failed teardown is quarantined, not silently forgotten or retried.
      entry.closing=Promise.resolve().then(stop);
      await entry.closing;
      if(this.entries.get(key)===entry)this.entries.delete(key);
    })();
  }
  async use<T>(profiles:Profile[],signal:AbortSignal,run:()=>Promise<T>):Promise<T>{
    const releases:Stop[]=[];
    try{
      for(const p of profiles){check(signal);releases.push(await this.acquire(p));}
      check(signal);return await run();
    }finally{
      const result=await Promise.allSettled(releases.reverse().map(release=>release()));
      if(result.some(s=>s.status==='rejected'))throw new AppiumServerError('Owned Appium server cleanup failed');
    }
  }
}
