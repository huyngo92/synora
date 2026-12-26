import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import {createHash,randomUUID} from 'node:crypto';
import {Profile} from '../schema/model';
import {localAppiumUrl} from '../engine/device-gate';
import {isWirelessAdbSerial} from '../platform/wireless-adb';
export interface Lease {release():void}
export class DeviceBusy extends Error {}
// All local entry points share the same lock directory, including CLI, Studio and MCP.
/** Driver and lease must use the same deterministic host-side defaults. */
export function effectiveDriverPorts(p:Profile){
  return p.platform==='android'
    ? {system:p.systemPort??8200,mjpeg:p.mjpegServerPort,wda:p.wdaLocalPort}
    : {system:p.systemPort,wda:p.wdaLocalPort??8100,mjpeg:p.mjpegServerPort??9100};
}
export function physicalDeviceKey(p:Profile):string{
  if(p.platform==='android'&&isWirelessAdbSerial(p.udid))throw new Error('Android profile must keep the physical device serial, not a transient Wi-Fi transport');
  return 'device:'+p.platform+':'+(p.platform==='ios'?p.udid.toLowerCase():p.udid);
}
export function appiumEndpoint(p:Profile){
  const url=localAppiumUrl(p);
  return {port:Number(url.port||(url.protocol==='https:'?443:80)),key:url.origin+url.pathname};
}
export function leaseKeys(profile:Profile):string[]{
  const ports=Object.values(effectiveDriverPorts(profile)).filter((p):p is number=>p!==undefined);
  if(new Set(ports).size!==ports.length)throw new Error('Duplicate driver port in profile');
  if(ports.includes(appiumEndpoint(profile).port))throw new Error('Appium endpoint conflicts with a driver port');
  return [physicalDeviceKey(profile),...ports.map(p=>'port:'+p)];
}
/** Shared Appium endpoint is allowed only when the full local origin/base path
 * agrees. A host port cannot simultaneously be an Appium listener and a
 * driver-forwarding port (even on two different profiles). */
export function matrixResources(profiles:Profile[]){
  const keys=profiles.flatMap(leaseKeys),servers=new Map<number,string>();
  if(new Set(keys).size!==keys.length)throw new Error('Conflicting device or driver ports in requested matrix');
  for(const p of profiles){
    const endpoint=appiumEndpoint(p),previous=servers.get(endpoint.port);
    if(keys.includes('port:'+endpoint.port)||previous&&previous!==endpoint.key)throw new Error('Conflicting Appium listener or base path in requested matrix');
    servers.set(endpoint.port,endpoint.key);
  }
  return {keys,servers};
}
const defaultDir=()=>path.join(os.homedir(),'.synora-mobile','leases');
const lockFor=(dir:string,key:string)=>path.join(dir,createHash('sha256').update(key).digest('hex')+'.lock');
const guardFor=(file:string)=>file+'.recover';
function present(file:string){
  try{fs.lstatSync(file);return true;}catch(e){return (e as NodeJS.ErrnoException).code!=='ENOENT';}
}
function lockPaths(profile:Profile,dir:string,legacy=true){
  const keys=leaseKeys(profile);
  if(legacy&&profile.platform==='ios')keys.push('device:ios:'+profile.udid.toUpperCase(),'device:ios:'+profile.udid);
  return [...new Set(keys)].sort().map(key=>lockFor(dir,key));
}
export function isDriverPortLeased(port:number,dir=defaultDir()){
  const file=lockFor(dir,'port:'+port);return present(file)||present(guardFor(file));
}
export function isDeviceLeased(profile:Profile,dir=defaultDir()):boolean{
  return lockPaths(profile,dir).some(file=>present(file)||present(guardFor(file)));
}
type LockDisposition='missing'|'dead'|'live'|'unknown';
type LockRecord={file:string;state:LockDisposition;identity?:string};
export type DeviceLeaseState='idle'|'active'|'stale'|'unknown'|'recovering';
function privateDirectory(dir:string){
  try{const stat=fs.lstatSync(dir);return stat.isDirectory()&&(stat.mode&0o077)===0&&(!process.getuid||stat.uid===process.getuid());}catch{return false;}
}
function ownerAlive(pid:number):LockDisposition{
  // A live PID may be recycled: never claim its old-looking token is stale.
  // EPERM or any uncertainty means we must leave the lock untouched.
  try{process.kill(pid,0);return 'live';}catch(e){return (e as NodeJS.ErrnoException).code==='ESRCH'?'dead':'unknown';}
}
const statIdentity=(s:fs.Stats)=>[s.dev,s.ino,s.size,s.ctimeMs,s.mtimeMs].join(':');
function readLock(file:string):LockRecord{
  let fd:number|undefined;
  try{
    const lst=fs.lstatSync(file);
    if(!lst.isFile()||lst.nlink!==1||lst.size>1024||lst.size<1||(lst.mode&0o077)!==0||process.getuid&&lst.uid!==process.getuid())return {file,state:'unknown'};
    fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
    const stat=fs.fstatSync(fd);
    if(statIdentity(stat)!==statIdentity(lst))return {file,state:'unknown'};
    const v=JSON.parse(fs.readFileSync(fd,'utf8'));
    if(statIdentity(stat)!==statIdentity(fs.fstatSync(fd))||!present(file)||statIdentity(stat)!==statIdentity(fs.lstatSync(file)))return {file,state:'unknown'};
    if(typeof v?.token!=='string'||!/^[a-f0-9-]{36}$/i.test(v.token)||!Number.isSafeInteger(v.pid)||v.pid<2||v.pid>2147483647||typeof v.createdAt!=='string'||!Number.isFinite(Date.parse(v.createdAt))||Date.parse(v.createdAt)>Date.now()+1000)return {file,state:'unknown'};
    return {file,state:ownerAlive(v.pid),identity:statIdentity(stat)+':'+v.token+':'+v.pid+':'+v.createdAt};
  }catch(e){return {file,state:(e as NodeJS.ErrnoException).code==='ENOENT'&&fd===undefined?'missing':'unknown'};}
  finally{if(fd!==undefined)fs.closeSync(fd);}
}
function summarize(records:LockRecord[]):DeviceLeaseState{
  if(records.some(r=>r.state==='unknown'))return 'unknown';
  if(records.some(r=>r.state==='live'))return 'active';
  return records.some(r=>r.state==='dead')?'stale':'idle';
}
export function inspectDeviceLease(profile:Profile,dir=defaultDir()):DeviceLeaseState{
  if(!present(dir))return 'idle';if(!privateDirectory(dir))return 'unknown';
  const files=lockPaths(profile,dir);
  if(files.some(f=>present(guardFor(f))))return 'recovering';
  return summarize(files.map(readLock));
}
async function closedPort(host:string,port:number):Promise<boolean>{
  return new Promise(resolve=>{
    const socket=net.connect({host,port});let done=false;
    const finish=(free:boolean)=>{if(done)return;done=true;socket.destroy();resolve(free);};
    socket.once('connect',()=>finish(false));
    socket.once('error',(e:NodeJS.ErrnoException)=>finish(e.code==='ECONNREFUSED'));
    socket.setTimeout(750,()=>finish(false));
  });
}
export async function checkLeasePortsFree(p:Profile){
  const ports=[appiumEndpoint(p).port,...Object.values(effectiveDriverPorts(p)).filter((v):v is number=>v!==undefined)];
  // Check both loopback address families; timeout or indeterminate address is not proof.
  return (await Promise.all([...new Set(ports)].flatMap(port=>['127.0.0.1','::1'].map(host=>closedPort(host,port))))).every(Boolean);
}
export class LeaseRecoveryError extends Error{}
/** Explicit operator-only recovery. All target resources must be provably idle;
 * archive exact stale locks, protect every resource with an atomic guard and
 * revalidate both owner state and file identity immediately before each move.
 * Never automatically recover a live/reused PID, corrupt/foreign lock, or guard.
 */
export async function reclaimStaleLease(profile:Profile,opts:{dir?:string;canRecover:()=>boolean|Promise<boolean>;portsFree?:(p:Profile)=>Promise<boolean>}){
  const dir=opts.dir??defaultDir(),files=lockPaths(profile,dir),guards:string[]=[],moved:{file:string;backup:string}[]=[];
  if(!privateDirectory(dir))throw new LeaseRecoveryError('Không xác nhận được thư mục lease local riêng tư.');
  if(inspectDeviceLease(profile,dir)!=='stale')throw new LeaseRecoveryError('Không có lease cũ đủ điều kiện phục hồi; lock live hoặc không xác định sẽ được giữ nguyên.');
  const initial=files.map(readLock);
  const unchanged=()=>files.map(readLock).every((v,i)=>v.state===initial[i].state&&v.identity===initial[i].identity);
  try{
    for(const file of files){
      const guard=guardFor(file);
      try{fs.mkdirSync(guard,{mode:0o700});guards.push(guard);}catch{throw new LeaseRecoveryError('Lease đang được kiểm tra hoặc phục hồi ở tiến trình khác.');}
    }
    if(!unchanged()||summarize(initial)!=='stale'||!(await opts.canRecover()))throw new LeaseRecoveryError('Thiết bị đang có run/session hoặc trạng thái lock vừa thay đổi; giữ nguyên lease.');
    const free=opts.portsFree??checkLeasePortsFree;
    if(!(await free(profile))||!(await opts.canRecover())||!(await free(profile))||!unchanged())throw new LeaseRecoveryError('Appium/driver port hoặc phiên chạy chưa xác nhận idle; giữ nguyên lease.');
    const archive=fs.mkdtempSync(path.join(dir,'recovered-'));fs.chmodSync(archive,0o700);
    for(const record of initial.filter(r=>r.state==='dead')){
      const now=readLock(record.file);
      if(now.state!=='dead'||now.identity!==record.identity)throw new LeaseRecoveryError('Lock đã đổi trong lúc kiểm tra, không ghi đè.');
      const backup=path.join(archive,path.basename(record.file));fs.renameSync(record.file,backup);moved.push({file:record.file,backup});
    }
    return {reclaimed:moved.length};
  }catch(error){
    // Restore prior moves on failure while all acquired resource guards remain held.
    for(const item of moved.reverse())try{if(!present(item.file))fs.renameSync(item.backup,item.file);}catch{/* Keep private backup, never overwrite a new lock. */}
    throw error;
  }finally{for(const guard of guards.reverse())try{fs.rmdirSync(guard);}catch{/* Unknown lock recovery guard must remain blocked. */}}
}
export function acquire(profile:Profile,dir=defaultDir()):Lease{
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const keys=leaseKeys(profile);if(profile.platform==='ios'&&isDeviceLeased(profile,dir))throw new DeviceBusy('Device or driver port already leased');
  const paths=keys.sort().map(k=>lockFor(dir,k));
  if(paths.some(file=>present(guardFor(file))))throw new DeviceBusy('Device or driver recovery in progress');
  const token=randomUUID();const held:string[]=[];
  const release=()=>{for(const file of held.splice(0))try{
    const owner=JSON.parse(fs.readFileSync(file,'utf8'));
    if(owner.token===token)fs.unlinkSync(file);
  }catch{/* leave unknown lock intact */}};
  try{
    for(const file of paths){
      let fd:number;
      try{fd=fs.openSync(file,'wx',0o600);}catch(e){if((e as NodeJS.ErrnoException).code==='EEXIST')throw new DeviceBusy('Device or driver port already leased');throw e;}
      held.push(file);
      try{fs.writeFileSync(fd,JSON.stringify({token,pid:process.pid,createdAt:new Date().toISOString()}));}finally{fs.closeSync(fd);}
      if(present(guardFor(file)))throw new DeviceBusy('Device or driver recovery in progress');
    }
    if(paths.some(file=>present(guardFor(file))))throw new DeviceBusy('Device or driver recovery in progress');
    return {release};
  }catch(e){release();throw e;}
}
