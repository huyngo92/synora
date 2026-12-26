import {createHmac,randomBytes} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import os from 'node:os';
import path from 'node:path';
import * as fs from 'node:fs/promises';
import {Profile} from '../schema/model';
import {installedDrivers} from './device-doctor';
import {androidRows,currentAndroidIdentities,selectAndroidTransport,resolveAndroidSerial,AndroidRow} from '../platform/wireless-adb';

type Transport='online'|'offline'|'unauthorized'|'not_found'|'paired'|'developer_mode_off'|'unknown'|'unconfigured';
type Driver='installed'|'missing'|'unknown';
export type DeviceDiagnostics={driver:Driver;transport:Transport;sessionVerified:false;guidance:string[]};
const exec=promisify(execFile);
async function command(bin:string,args:string[],timeout=4500){
  const {stdout}=await exec(bin,args,{timeout,maxBuffer:2*1024*1024,encoding:'utf8'});return stdout;
}
// Inventory, readiness and new-device scans share only simultaneous host commands.
// No completed result is retained here: explicit refresh and launch preflight still
// see new USB/pairing state; feature-specific display caches remain bounded.
function coalesced<T>(probe:()=>Promise<T>):()=>Promise<T>{
  let inFlight:Promise<T>|undefined;
  return ()=>inFlight??(inFlight=probe().finally(()=>{inFlight=undefined;}));
}
const simulatorSnapshot=coalesced(async()=>JSON.parse(await command('xcrun',['simctl','list','devices','--json'])));
const coreDeviceSnapshot=coalesced(async()=>{
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'synora-studio-'));
  try{
    const output=path.join(temp,'devices.json');
    await command('xcrun',['devicectl','list','devices','--json-output',output],7000);
    return JSON.parse(await fs.readFile(output,'utf8'));
  }finally{await fs.rm(temp,{recursive:true,force:true});}
});
const driverSnapshot=coalesced(async()=>installedDrivers(JSON.parse(await command('appium',['driver','list','--installed','--json'],7000))));
export function androidTransport(raw:string,id:string):Transport{
  const lines=raw.split(/\r?\n/),header=lines.findIndex(l=>l.trim()==='List of devices attached');
  if(header<0)return 'unknown';
  const row=lines.slice(header+1).map(l=>l.trim().split(/\s+/)).find(([serial])=>serial===id);
  if(!row)return 'not_found';
  return row[1]==='device'?'online':row[1]==='offline'?'offline':row[1]==='unauthorized'?'unauthorized':'unknown';
}
const object=(v:unknown):v is Record<string,unknown>=>typeof v==='object'&&v!==null&&!Array.isArray(v);
export function simulatorTransport(raw:unknown,id:string):Transport{
  if(!object(raw)||!object(raw.devices))return 'unknown';
  for(const list of Object.values(raw.devices)){
    if(!Array.isArray(list))return 'unknown';
    const d=list.find(v=>object(v)&&typeof v.udid==='string'&&v.udid.toLowerCase()===id.toLowerCase());
    if(d)return d.state==='Booted'&&d.isAvailable!==false?'online':'offline';
  }
  return 'not_found';
}
export function physicalTransport(raw:unknown,id:string):Transport{
  if(!object(raw)||!object(raw.result)||!Array.isArray(raw.result.devices))return 'unknown';
  for(const d of raw.result.devices){
    if(!object(d)||!object(d.hardwareProperties)||typeof d.hardwareProperties.udid!=='string'||d.hardwareProperties.udid.toLowerCase()!==id.toLowerCase())continue;
    if(!object(d.connectionProperties)||!object(d.deviceProperties))return 'unknown';
    if(d.connectionProperties.pairingState!=='paired')return 'unauthorized';
    if(d.deviceProperties.developerModeStatus==='disabled')return 'developer_mode_off';
    return d.connectionProperties.tunnelState==='connected'?'online':'paired';
  }
  return 'not_found';
}
async function transport(p:Profile):Promise<Transport>{
  if(p.platform==='android'){const row=selectAndroidTransport(await currentAndroidIdentities(),p.udid);return !row?'not_found':row.state==='device'?'online':row.state==='offline'?'offline':row.state==='unauthorized'?'unauthorized':'unknown';}
  let sim:Transport='unknown';
  try{sim=simulatorTransport(await simulatorSnapshot(),p.udid);}catch{/* physical discovery still works independently */}
  if(sim==='online'||sim==='offline')return sim;
  const physical=physicalTransport(await coreDeviceSnapshot(),p.udid);
  return physical==='not_found'&&sim==='unknown'?'unknown':physical;
}
export const unconfigured:DeviceDiagnostics={driver:'unknown',transport:'unconfigured',sessionVerified:false,guidance:['Điền UDID, app ID và endpoint Appium hợp lệ trong configs/devices.local.yml; sau đó kiểm tra lại.']};
export async function diagnoseProfile(p:Profile):Promise<DeviceDiagnostics>{
  const [driver,link]=await Promise.all([
    driverSnapshot().then(drivers=>drivers[p.platform==='android'?'uiautomator2':'xcuitest']?'installed' as const:'missing' as const).catch(()=>'unknown' as const),
    transport(p).catch(()=>'unknown' as const)
  ]);
  const guidance:string[]=[];
  if(driver==='missing')guidance.push('Cài Appium driver '+(p.platform==='android'?'UiAutomator2':'XCUITest')+' trên máy chạy Studio.');
  else if(driver==='unknown')guidance.push('Kiểm tra Appium trong PATH của tiến trình Studio.');
  if(link==='unauthorized')guidance.push(p.platform==='android'?'Mở khóa Android, chấp nhận USB debugging hoặc ghép đôi Wireless debugging trên điện thoại.':'Mở khóa iPhone và chọn Trust trên thiết bị.');
  if(link==='developer_mode_off')guidance.push('Bật Developer Mode trên iPhone thử nghiệm.');
  if(link==='paired')guidance.push('Đã ghép đôi nhưng chưa xác nhận kết nối hiện tại. Mở khóa iPhone, kiểm tra kết nối trong Xcode.');
  if(link==='offline'||link==='not_found')guidance.push('Chưa thấy thiết bị đã chọn sẵn sàng. Kiểm tra cáp/Wireless debugging/giả lập và UDID vật lý trong profile.');
  if(link==='unknown')guidance.push('Không đọc được trạng thái thiết bị. Kiểm tra '+(p.platform==='android'?'ADB.':'Xcode và CoreDevice.'));
  return {driver,transport:link,sessionVerified:false,guidance};
}
/** Bounded, coalesced, per-profile discovery. Never return raw IDs or command output. */
export function cachedDiagnostics(probe=diagnoseProfile){
  const cache=new Map<string,{until:number;result:Promise<DeviceDiagnostics>}>();
  return (p:Profile,refresh=false)=>{
    const key=p.platform+':'+p.udid,now=Date.now(),hit=cache.get(key);
    if(!refresh&&hit&&hit.until>now)return hit.result;
    for(const [k,v] of cache)if(v.until<=now)cache.delete(k);
    const result=probe(p);cache.set(key,{until:now+10000,result});return result;
  };
}


export async function labDeviceInfo(p:Profile):Promise<{model:string;version:string;connection:string;screen?:'awake'|'sleeping'|'locked'|'unknown'}>{
  let model=p.deviceName??'',version=p.platformVersion??'';let screen:'awake'|'sleeping'|'locked'|'unknown'='unknown';
  let connection=p.platform==='android'?(p.udid.startsWith('emulator-')?'emulator':'USB'):'iOS/WDA';
  // Only public hardware metadata; never serial, raw command output or package name.
  const clean=(x:string)=>x.trim().replace(/[\r\n\x00-\x1f]/g,'').slice(0,80);
  if(p.platform==='android'){
    const serial=await resolveAndroidSerial(p.udid);if(serial!==p.udid)connection='Wi-Fi / ADB';
    const read=(name:string)=>command('adb',['-s',serial,'shell','getprop',name],1800).then(clean,()=> '');
    const [m,v,power,policy]=await Promise.all([read('ro.product.model'),read('ro.build.version.release'),
      command('adb',['-s',serial,'shell','dumpsys','power'],1800).catch(()=>''),command('adb',['-s',serial,'shell','dumpsys','window','policy'],1800).catch(()=>'')]);model=m||model;version=v||version;
    if(/mWakefulness=(?:Asleep|Dozing)/.test(power))screen='sleeping';
    else if(/mWakefulness=Awake/.test(power))screen=/\b(?:mKeyguardShowing|mShowingLockscreen|showing)=true\b/.test(policy)?'locked':'awake';
  }else{
    const [sim,physical]=await Promise.all([simulatorSnapshot().catch(()=>undefined),coreDeviceSnapshot().catch(()=>undefined)]);
    for(const [runtime,list] of Object.entries(sim?.devices??{}))if(Array.isArray(list)){
      const match=list.find(d=>typeof d?.udid==='string'&&d.udid.toLowerCase()===p.udid.toLowerCase());
      if(match){connection='simulator';model=clean(String(match.deviceTypeIdentifier??'iOS Simulator').split('.').pop()!.replace(/-/g,' '));version=runtime.split('.').pop()?.replace(/^iOS-/,'').replace(/-/g,'.')||version;break;}
    }
    if(connection!=='simulator'&&Array.isArray(physical?.result?.devices)){
      const match=physical.result.devices.find((d:any)=>typeof d?.hardwareProperties?.udid==='string'&&d.hardwareProperties.udid.toLowerCase()===p.udid.toLowerCase());
      if(match){connection='physical / WDA';model=clean(String(match.hardwareProperties.marketingName??'iPhone / iPad'));version=clean(String(match.deviceProperties?.osVersionNumber??''))||version;}
    }
  }
  return {model:model||p.platform.toUpperCase(),version:version||'unknown',connection,screen};
}
export function cachedDeviceInfo(probe=labDeviceInfo){
  const cache=new Map<string,{until:number;value:ReturnType<typeof labDeviceInfo>}>();
  return (p:Profile,refresh=false)=>{
    const key=p.platform+':'+p.udid,now=Date.now(),old=cache.get(key);if(!refresh&&old&&old.until>now)return old.value;
    for(const [k,v] of cache)if(v.until<=now)cache.delete(k);
    const value=probe(p);cache.set(key,{until:now+15000,value});return value;
  };
}

// Public discovery is intentionally separate from the private transport ID. A per-process
// opaque token lets a human explicitly enroll a listed test device without exposing serials.
export type UnconfiguredDevice={platform:'android'|'ios';model:string;connection:string;transport:Transport;token?:string;version?:string};
export type DiscoveryCandidate={device:UnconfiguredDevice;udid:string};
const tokenKey=randomBytes(32);
function discovered(udid:string,device:UnconfiguredDevice):DiscoveryCandidate{
  return {udid,device:{...device,token:createHmac('sha256',tokenKey).update(device.platform+':'+udid).digest('hex').slice(0,32)}};
}
/** One card per physical ID; prefer working USB when both transports exist. */
export function androidCandidates(rows:AndroidRow[],configured:Set<string>):DiscoveryCandidate[]{
  const stable=new Set(rows.flatMap(row=>row.stable?[row.stable]:[]));
  return [...stable].flatMap(id=>{
    if(configured.has(id))return [];const row=selectAndroidTransport(rows,id);if(!row||!['device','unauthorized','offline'].includes(row.state))return [];
    const transport:Transport=row.state==='device'?'online':row.state==='unauthorized'?'unauthorized':'offline';
    return [discovered(id,{platform:'android',model:row.model,transport,connection:row.wireless?'Wi-Fi / ADB':id.startsWith('emulator-')?'emulator':'USB'})];
  });
}
export function unconfiguredAndroid(raw:string,configured:Set<string>):UnconfiguredDevice[]{
  return androidCandidates(androidRows(raw),configured).map(c=>c.device);
}
export async function discoverCandidates(profiles:Record<string,Profile>):Promise<DiscoveryCandidate[]>{
  const android=new Set(Object.values(profiles).filter(p=>p.platform==='android').map(p=>p.udid));
  const ios=new Set(Object.values(profiles).filter(p=>p.platform==='ios').map(p=>p.udid.toLowerCase()));
  const [adb,sim,physical]=await Promise.all([
    currentAndroidIdentities().then(x=>androidCandidates(x,android),()=>[]),
    simulatorSnapshot().then(raw=>{
      const data=raw as {devices:Record<string,Array<{udid:string;state:string;isAvailable:boolean;deviceTypeIdentifier?:string}>>};
      return Object.entries(data.devices).flatMap(([runtime,list])=>list.filter(d=>d.state==='Booted'&&d.isAvailable&&!ios.has(d.udid.toLowerCase())).map(d=>discovered(d.udid,{platform:'ios',model:(d.deviceTypeIdentifier??'iOS Simulator').split('.').pop()?.replace(/-/g,' ')||'iOS Simulator',version:runtime.split('.').pop()?.replace(/^iOS-/,'').replace(/-/g,'.'),connection:'simulator',transport:'online'})));
    }).catch(()=>[]),
    coreDeviceSnapshot().then(raw=>{
      if(!Array.isArray(raw?.result?.devices))return [];
      return raw.result.devices.flatMap((d:any)=>{
        const udid=d?.hardwareProperties?.udid;if(typeof udid!=='string'||ios.has(udid.toLowerCase()))return [];
        const transport=physicalTransport(raw,udid);if(!['online','paired','developer_mode_off','unauthorized'].includes(transport))return [];
        return [discovered(udid,{platform:'ios',model:String(d.hardwareProperties.marketingName??'iPhone / iPad').slice(0,80),version:typeof d.deviceProperties.osVersionNumber==='string'?d.deviceProperties.osVersionNumber.slice(0,32):undefined,connection:'physical',transport})];
      });
    }).catch(()=>[])
  ]);
  return [...adb,...sim,...physical].slice(0,30);
}
export async function discoverUnconfigured(profiles:Record<string,Profile>):Promise<UnconfiguredDevice[]>{
  return (await discoverCandidates(profiles)).map(c=>c.device);
}
export function cachedUnconfigured(probe=discoverUnconfigured){
  let cache:{until:number;key:string;value:Promise<UnconfiguredDevice[]>}|undefined;
  return (profiles:Record<string,Profile>,refresh=false)=>{
    const now=Date.now(),key=JSON.stringify(Object.values(profiles).map(p=>[p.platform,p.udid]).sort());
    if(!refresh&&cache&&cache.key===key&&cache.until>now)return cache.value;
    const value=probe(profiles);cache={until:now+15000,key,value};return value;
  };
}
