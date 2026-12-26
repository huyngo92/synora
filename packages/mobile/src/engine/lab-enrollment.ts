import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {parseDocument} from 'yaml';
import {Profile,profileSchema,profilesSchema} from '../schema/model';
import {DiscoveryCandidate} from './studio-device';
import {appiumEndpoint,effectiveDriverPorts,physicalDeviceKey} from '../session/lease';
import {ROOT} from '../paths';

export class EnrollmentError extends Error {}

export function buildEnrolledProfile(template:Profile,existing:Record<string,Profile>,candidate:DiscoveryCandidate):Profile{
  if(template.platform!==candidate.device.platform)throw new EnrollmentError('Choose a template for the same platform');
  if(template.udid.startsWith('REPLACE_')||template.appId.startsWith('REPLACE_'))throw new EnrollmentError('Choose a configured test-app profile');
  if(!['online','paired'].includes(candidate.device.transport))throw new EnrollmentError('Device is not ready for enrollment');
  if(Object.values(existing).some(p=>physicalDeviceKey(p)===physicalDeviceKey({...template,udid:candidate.udid})))throw new EnrollmentError('Device already configured');
  const used=new Set<number>();
  for(const p of Object.values(existing))for(const n of [...Object.values(effectiveDriverPorts(p)),appiumEndpoint(p).port])if(n)used.add(n);
  function allocate(start:number){for(let n=start;n<start+100;n++)if(!used.has(n)){used.add(n);return n;}throw new EnrollmentError('No free driver port in configuration');}
  return profileSchema.parse({...template,udid:candidate.udid,deviceName:candidate.device.model,platformVersion:candidate.device.version,
    systemPort:template.platform==='android'?allocate(8201):undefined,
    wdaLocalPort:template.platform==='ios'?allocate(8101):undefined,
    mjpegServerPort:template.platform==='ios'?allocate(9101):undefined,
    // New devices are not trusted until their operator explicitly enables viewing/evidence.
    allowLiveView:false,allowVysor:false,allowVysorSyntheticIframe:false,allowEvidence:false,allowAiEvidence:false,allowAiAutomation:false,allowProvisioningDeviceRegistration:false,noReset:true});
}

/** Adds an explicitly approved device to ignored local YAML, preserving comments/other profiles.
 * No device commands, app installation, permissions or Appium modifications here.
 */
export function enrollDevice(id:string,templateId:string,candidate:DiscoveryCandidate,file=path.join(ROOT,'configs','devices.local.yml')):void{
  if(!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/.test(id)||['constructor','prototype','__proto__'].includes(id))throw new EnrollmentError('Invalid profile name');
  const before=fs.lstatSync(file);
  if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1)throw new EnrollmentError('Local config must be a regular private file');
  const original=fs.readFileSync(file,'utf8'),doc=parseDocument(original);
  if(doc.errors.length)throw new EnrollmentError('Invalid local device configuration');
  const existing=profilesSchema.parse(doc.toJS()).devices;
  if(Object.hasOwn(existing,id))throw new EnrollmentError('Profile name already exists');
  if(!Object.hasOwn(existing,templateId))throw new EnrollmentError('Unknown template profile');
  const next=buildEnrolledProfile(existing[templateId],existing,candidate);
  doc.setIn(['devices',id],Object.fromEntries(Object.entries(next).filter(([,v])=>v!==undefined)));
  profilesSchema.parse(doc.toJS());
  const temp=path.join(path.dirname(file),'devices-enrollment-'+randomUUID()+'.local.yml');
  try{
    fs.writeFileSync(temp,doc.toString(),{flag:'wx',mode:0o600});
    const current=fs.lstatSync(file);
    if(!current.isFile()||current.isSymbolicLink()||current.ino!==before.ino||current.dev!==before.dev||fs.readFileSync(file,'utf8')!==original)throw new EnrollmentError('Local configuration changed; refresh and retry');
    fs.renameSync(temp,file);
  }finally{try{fs.unlinkSync(temp);}catch{/* moved or not written */}}
}
