import {spawn} from 'node:child_process';
import {isIPv4} from 'node:net';
import {networkInterfaces} from 'node:os';

export type AdbCommand=(args:string[],stdin?:string)=>Promise<string>;
/** No shell, arguments are bounded, never log child output or pairing input. */
export const adbCommand:AdbCommand=(args,input)=>new Promise((resolve,reject)=>{
  const child=spawn('adb',args,{stdio:['pipe','pipe','pipe'],env:{...process.env,ADB_TRACE:''}});
  let out='',bytes=0,finished=false;
  const complete=(ok:boolean)=>{if(finished)return;finished=true;clearTimeout(timer);if(ok)resolve(out);else reject(new Error('ADB command unavailable'));};
  const timer=setTimeout(()=>{child.kill();complete(false);},args[0]==='-s'?3000:args[0]==='devices'||args[0]==='mdns'?5000:15000);
  function buffer(chunk:Buffer,keep:boolean){bytes+=chunk.length;if(bytes>256*1024){child.kill();complete(false);return;}if(keep)out+=chunk.toString('utf8');}
  child.stdout.on('data',c=>buffer(c,true));child.stderr.on('data',c=>buffer(c,false));child.stdin.on('error',()=>{});
  child.on('error',()=>complete(false));child.on('close',code=>complete(code===0));
  child.stdin.end(input===undefined?'':input+'\n');
});

const IPv4=(ip:string)=>ip.split('.').reduce((n,x)=>((n<<8)|Number(x))>>>0,0);
function privateIp(ip:string){const [a,b]=ip.split('.').map(Number);return a===10||a===172&&b>=16&&b<=31||a===192&&b===168||a===169&&b===254;}
export type LocalNetwork={address:string;netmask:string};
const localNetworks=()=>Object.values(networkInterfaces()).flat().flatMap(n=>n&&n.family==='IPv4'&&!n.internal?[{address:n.address,netmask:n.netmask}]:[]);
/** An explicit, phone-provided endpoint only, never a hostname, public IP, local host or old tcpip:5555. */
export function wirelessEndpoint(value:unknown,networks:LocalNetwork[]=localNetworks()){
  if(typeof value!=='string')throw new Error('Nhập IP:port hiển thị trên điện thoại.');
  const m=/^([0-9.]{7,15}):([0-9]{4,5})$/.exec(value.trim());
  if(!m||!isIPv4(m[1])||!privateIp(m[1])||Number(m[2])<1024||Number(m[2])>65535||Number(m[2])===5555)throw new Error('Chỉ hỗ trợ IP Wi-Fi nội bộ và cổng Wireless debugging (không dùng 5555).');
  const address=IPv4(m[1]);
  if(!networks.some(n=>isIPv4(n.address)&&isIPv4(n.netmask)&&n.address!==m[1]&&IPv4(n.netmask)!==0&&((IPv4(n.address)&IPv4(n.netmask))===(address&IPv4(n.netmask)))&&(address&~IPv4(n.netmask))!==0&&(address|IPv4(n.netmask))!==-1))throw new Error('Điện thoại phải ở cùng mạng Wi-Fi với Mac (IPv4 nội bộ).');
  return m[1]+':'+Number(m[2]);
}
export function parseMdns(raw:string){
  const pairing=new Set<string>(),connect=new Set<string>();
  for(const line of raw.split(/\r?\n/)){
    const m=/^\s*\S+\s+_adb-tls-(pairing|connect)\._tcp\.?\s+(\S+)\s*$/.exec(line);
    if(m)(m[1]==='pairing'?pairing:connect).add(m[2]);
  }
  return {pairing:pairing.size,connect:connect.size};
}
export function isWirelessAdbSerial(id:string){return id.includes(':')||/\._adb-tls-connect\._tcp\.?$/.test(id);}
const safeId=(s:string)=>/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,199}$/.test(s);
export type AndroidRow={serial:string;state:string;model:string;stable?:string;wireless:boolean};
export function androidRows(raw:string):AndroidRow[]{
  const lines=raw.split(/\r?\n/),header=lines.findIndex(x=>x.trim()==='List of devices attached');if(header<0)return [];
  return lines.slice(header+1).flatMap(line=>{
    const [serial,state,...meta]=line.trim().split(/\s+/);if(!safeId(serial)||!state)return [];
    const wireless=isWirelessAdbSerial(serial);
    return [{serial,state,model:(meta.find(x=>x.startsWith('model:'))??'model:Android').slice(6).replace(/_/g,' ').slice(0,80),stable:wireless?undefined:serial,wireless}];
  });
}
/** Existing authorized ADB transports only; no connect, no port scan. For a Wi-Fi alias,
 * retrieve only the hardware serial so USB and TLS share one stable lease/profile.
 * Never treat an unverified network alias as a runnable/enrollable device. */
export async function androidIdentities(raw:string,command:AdbCommand=adbCommand):Promise<AndroidRow[]>{
  const rows=androidRows(raw);const wireless=rows.filter(r=>r.wireless&&r.state==='device'&&!r.serial.endsWith(':5555')).slice(0,12);
  await Promise.all(wireless.map(async r=>{
    try{const stable=(await command(['-s',r.serial,'shell','getprop','ro.serialno'])).trim();if(safeId(stable)&&!isWirelessAdbSerial(stable)&&!/^unknown$|^0+$/i.test(stable))r.stable=stable;}catch{/* Fail closed for unknown physical identity. */}
  }));return rows;
}
export function selectAndroidTransport(rows:AndroidRow[],stable:string){
  if(isWirelessAdbSerial(stable))throw new Error('Use the physical Android serial in the profile, not a transient Wi-Fi address');
  const matching=rows.filter(r=>r.stable===stable);
  return matching.find(r=>!r.wireless&&r.state==='device')??matching.find(r=>r.wireless&&r.state==='device')??matching.find(r=>!r.wireless);
}
let pending:Promise<AndroidRow[]>|undefined;
export function currentAndroidIdentities(){return pending??(pending=adbCommand(['devices','-l']).then(raw=>androidIdentities(raw)).finally(()=>{pending=undefined;}));}
export async function resolveAndroidSerial(stable:string){
  if(isWirelessAdbSerial(stable))throw new Error('Use the physical Android serial in the profile, not a transient Wi-Fi address');
  const rows=await currentAndroidIdentities().catch(()=>[]);
  return selectAndroidTransport(rows,stable)?.serial??stable;
}
/** Explicit user action only. Pairing secrets go through stdin, never argv/output/report. */
export function wirelessAdb(command:AdbCommand=adbCommand,networks:()=>LocalNetwork[]=localNetworks){
  let busy=false;
  async function exclusive<T>(fn:()=>Promise<T>){if(busy)throw new Error('Đang thực hiện thao tác ADB khác.');busy=true;try{return await fn();}finally{busy=false;}}
  return {
    async discover(){try{return {...parseMdns(await command(['mdns','services'])),available:true};}catch{return {pairing:0,connect:0,available:false};}},
    pair(value:unknown,code:unknown){return exclusive(async()=>{
      const endpoint=wirelessEndpoint(value,networks());if(typeof code!=='string'||!/^\d{6}$/.test(code))throw new Error('Nhập mã ghép đôi sáu chữ số mới đang hiển thị trên điện thoại.');
      let response:string;try{response=await command(['pair',endpoint],code);}catch{throw new Error('Ghép đôi ADB chưa thành công. Kiểm tra IP/cổng, mã còn hạn và cửa sổ Wireless debugging.');}
      if(!/Successfully paired to\s/i.test(response))throw new Error('Ghép đôi ADB chưa thành công. Mở mã mới và thử lại.');
      return {paired:true};
    });},
    connect(value:unknown){return exclusive(async()=>{
      const endpoint=wirelessEndpoint(value,networks());let response:string;
      try{response=await command(['connect',endpoint]);}catch{throw new Error('Kết nối ADB chưa thành công. Kiểm tra cổng kết nối (khác cổng ghép đôi).');}
      if(!/^(?:already connected to|connected to)\s/m.test(response))throw new Error('Chưa kết nối được. Ghép đôi trước, kiểm tra IP/cổng và thử lại.');
      let rows:AndroidRow[]=[];try{rows=await androidIdentities(await command(['devices','-l']),command);}catch{/* No readiness claim without verification. */}
      const transport=rows.find(r=>r.serial===endpoint&&r.state==='device'&&r.stable);
      return {connected:Boolean(transport),checkInventory:true};
    });}
  };
}
