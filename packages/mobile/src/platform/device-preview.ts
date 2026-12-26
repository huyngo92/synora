import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {Profile} from '../schema/model';
import {effectiveDriverPorts,physicalDeviceKey} from '../session/lease';
import {resolveAndroidSerial} from './wireless-adb';
const exec=promisify(execFile);
const maxFrame=8*1024*1024;
export type DeviceFrame={bytes:Buffer;contentType:'image/png'|'image/jpeg'};
export type PreviewCapture=(profile:Profile,active:boolean)=>Promise<DeviceFrame>;
function png(bytes:Buffer):DeviceFrame{
  if(bytes.length>maxFrame||!bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))throw new Error('Preview frame unavailable');
  return {bytes,contentType:'image/png'};
}
async function command(bin:string,args:string[]){
  const result=await exec(bin,args,{encoding:'buffer',maxBuffer:maxFrame,timeout:5000});return result.stdout;
}
/** Fetch one frame from the known, locally forwarded WDA port. Never proxy arbitrary URLs or raw responses. */
export async function mjpegFrame(port:number):Promise<DeviceFrame>{
  if(!Number.isInteger(port)||port<1024||port>65535)throw new Error('Invalid preview port');
  const signal=AbortSignal.timeout(5000);
  const response=await fetch('http://127.0.0.1:'+port+'/',{signal,redirect:'error'});
  if(!response.ok||!response.headers.get('content-type')?.toLowerCase().includes('multipart/x-mixed-replace')||!response.body)throw new Error('MJPEG unavailable');
  const reader=response.body.getReader();let data=Buffer.alloc(0);
  try{
    while(data.length<maxFrame){
      const part=await reader.read();if(part.done)break;
      data=Buffer.concat([data,Buffer.from(part.value)]);
      if(data.length>maxFrame)break;
      const start=data.indexOf(Buffer.from([0xff,0xd8]));
      if(start>=0){const end=data.indexOf(Buffer.from([0xff,0xd9]),start+2);if(end>=0)return {bytes:data.subarray(start,end+2),contentType:'image/jpeg'};}
    }
    throw new Error('MJPEG frame unavailable');
  }finally{await reader.cancel().catch(()=>{});}
}
export const captureDeviceFrame:PreviewCapture=async(p,active)=>{
  if(p.platform==='android')return png(await command('adb',['-s',await resolveAndroidSerial(p.udid),'exec-out','screencap','-p']));
  // Simulator capture does not touch WebDriverAgent; for a physical device use only the configured session's forwarded port.
  if(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(p.udid))return png(await command('xcrun',['simctl','io',p.udid,'screenshot','--type=png','-']));
  if(active)return mjpegFrame(effectiveDriverPorts(p).mjpeg!);
  throw new Error('iOS physical preview requires a running session and mjpegServerPort');
};
export class PreviewPool{
  private pending=new Map<string,Promise<DeviceFrame>>();
  private latest=new Map<string,number>();
  constructor(private capture:PreviewCapture=captureDeviceFrame){}
  async get(p:Profile,active:boolean,scope='idle'){
    if(!p.allowLiveView)throw new Error('Local live view not enabled for this profile');
    const key=physicalDeviceKey(p)+':'+(effectiveDriverPorts(p).mjpeg??'')+':'+scope,existing=this.pending.get(key);if(existing)return existing;
    const now=Date.now();for(const [k,v] of this.latest)if(now-v>10000)this.latest.delete(k);
    if(now-(this.latest.get(key)??0)<400)throw new Error('Preview refresh too fast');
    this.latest.set(key,now);
    const next=this.capture(p,active);this.pending.set(key,next);
    try{return await next;}finally{this.pending.delete(key);}
  }
}
