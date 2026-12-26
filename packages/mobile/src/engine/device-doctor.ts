import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';

// Never return raw discovery output (UDIDs, device names, paths or command errors).
type ObjectRecord=Record<string,unknown>;
const record=(v:unknown):v is ObjectRecord=>typeof v==='object'&&v!==null&&!Array.isArray(v);
export function androidCounts(output:string){
  const lines=output.split(/\r?\n/),header=lines.findIndex(line=>line.trim()==='List of devices attached');
  if(header<0)throw new Error('Invalid ADB response');
  const result={ready:0,unauthorized:0,offline:0,other:0};
  for(const line of lines.slice(header+1)){
    if(!line.trim())continue;
    const state=line.trim().split(/\s+/)[1];
    if(state==='device')result.ready++;else if(state==='unauthorized')result.unauthorized++;else if(state==='offline')result.offline++;else result.other++;
  }
  return result;
}
export function simulatorCount(value:unknown){
  if(!record(value)||!record(value.devices))throw new Error('Invalid simulator response');
  let booted=0;
  for(const group of Object.values(value.devices)){
    if(!Array.isArray(group))throw new Error('Invalid simulator group');
    for(const device of group){if(!record(device)||typeof device.state!=='string')throw new Error('Invalid simulator entry');if(device.state==='Booted'&&device.isAvailable!==false)booted++;}
  }
  return booted;
}
export function physicalIosCounts(value:unknown){
  if(!record(value)||!record(value.result)||!Array.isArray(value.result.devices))throw new Error('Invalid device discovery response');
  const result={entries:0,paired:0,developerModeEnabled:0,tunnelConnected:0};
  for(const d of value.result.devices){
    if(!record(d))throw new Error('Invalid physical device entry');
    result.entries++;
    if(record(d.connectionProperties)){
      if(d.connectionProperties.pairingState==='paired')result.paired++;
      if(d.connectionProperties.tunnelState==='connected')result.tunnelConnected++;
    }
    if(record(d.deviceProperties)&&d.deviceProperties.developerModeStatus==='enabled')result.developerModeEnabled++;
  }
  return result;
}
export function installedDrivers(value:unknown){
  if(!record(value))throw new Error('Invalid Appium driver response');
  const installed=(key:string)=>{const driver=value[key];return record(driver)&&driver.installed===true;};
  return {uiautomator2:installed('uiautomator2'),xcuitest:installed('xcuitest')};
}
function command(bin:string,args:string[],timeout=5000){
  const result=spawnSync(bin,args,{encoding:'utf8',timeout,maxBuffer:2*1024*1024,stdio:['ignore','pipe','pipe']});
  if(result.status!==0||result.error)throw new Error('Discovery unavailable');
  return result.stdout;
}
function report(label:string,probe:()=>unknown,write:(line:string)=>void){
  try{write(label+': '+JSON.stringify(probe()));}catch{write(label+': unavailable (command failed, timed out or returned invalid data)');}
}
/** Bounded, read-only discovery. No Appium session, app launch or secret resolution. */
export function deviceDoctor(write:(line:string)=>void=console.log){
  for(const bin of ['appium','adb','xcrun']){
    try{command(bin,['--version']);write(bin+': available');}catch{write(bin+': missing or unavailable');}
  }
  report('Appium installed drivers',()=>installedDrivers(JSON.parse(command('appium',['driver','list','--installed','--json'],10000))),write);
  report('Android ADB devices',()=>androidCounts(command('adb',['devices'])),write);
  report('iOS booted available simulators',()=>simulatorCount(JSON.parse(command('xcrun',['simctl','list','devices','booted','--json'],10000))),write);
  report('iOS physical discovery',()=>{
    // CoreDevice requires a file. Use a private, unique directory; never log its contents.
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mobile-doctor-'));
    try{
      const file=path.join(dir,'devices.json');
      command('xcrun',['devicectl','list','devices','--json-output',file],15000);
      return physicalIosCounts(JSON.parse(fs.readFileSync(file,'utf8')));
    }finally{fs.rmSync(dir,{recursive:true,force:true});}
  },write);
}
