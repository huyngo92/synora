import fs from 'node:fs';
import {isWirelessAdbSerial} from '../platform/wireless-adb';
import path from 'node:path';
import {ROOT} from '../paths';
import {parseOne} from '../schema/load';
import {profilesSchema,environmentsSchema,Profile,Vars} from '../schema/model';
export class DataContext {
  constructor(readonly values:Vars,private readonly secrets=new Set<string>(),private readonly allowSecrets=true){}
  with(values:Vars={}) {return new DataContext({...this.values,...values},this.secrets,this.allowSecrets);}
  withoutSecrets(){return new DataContext(this.values,this.secrets,false);}
  resolve<T>(value:T,stack:string[]=[]):T {
    if(typeof value==='string')return value.replace(/\$\{(SECRET:)?([A-Za-z_][A-Za-z0-9_]*)\}/g,(_,secret:string,key:string)=>{
      if(stack.includes(key)||stack.length>=10)throw new Error('Variable cycle: '+key);
      if(secret&&!this.allowSecrets)throw new Error('Secret references forbidden by policy');
      const raw=secret?process.env[key]:Object.hasOwn(this.values,key)?this.values[key]:undefined;
      if(raw===undefined)throw new Error('Missing variable: '+key);
      if(secret){this.secrets.add(raw);return raw;}
      return this.resolve(raw,[...stack,key]);
    }) as T;
    if(Array.isArray(value))return value.map(v=>this.resolve(v,stack)) as T;
    if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,this.resolve(v,stack)])) as T;
    return value;
  }
  /** Optional human-run secret: direct environment reference only, never a literal or AI context. */
  optionalSecretReference(key:string):string|undefined{
    if(!this.allowSecrets || !Object.hasOwn(this.values,key))return;
    const configured=this.values[key];
    const match=/^\$\{SECRET:([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(configured);
    if(!match||!process.env[match[1]])return;
    return this.resolve(configured);
  }
  /** Explicit human-run opt-in. The loader is never invoked in an AI/no-secret context. */
  localSecret(flag:string,load:()=>string|undefined):string|undefined{
    if(!this.allowSecrets||this.values[flag]!=='true')return;
    const value=load();if(value)this.secrets.add(value);return value;
  }
  get hasResolvedSecret(){return this.secrets.size>0;}
  redact(text:string) {let result=text;for(const secret of this.secrets)if(secret)result=result.split(secret).join('[REDACTED]');return result;}
}
export function profiles():Record<string,Profile>{
  const file=path.join(ROOT,'configs','devices.local.yml');
  const selected=fs.existsSync(file)?file:path.join(ROOT,'configs','devices.example.yml');return fs.existsSync(selected)?parseOne(selected,profilesSchema).devices:{};
}
export function environments():Record<string,Vars>{
  const file=path.join(ROOT,'configs','environments.local.yml');
  const selected=fs.existsSync(file)?file:path.join(ROOT,'configs','environments.example.yml');return fs.existsSync(selected)?parseOne(selected,environmentsSchema).environments:{};
}
export function environment(name?:string):Vars{
  if(!name)return {};
  const env=environments();
  if(!Object.hasOwn(env,name))throw new Error('Unknown environment');
  return env[name];
}
export function profile(name:string):Profile{
  const all=profiles();if(!Object.hasOwn(all,name))throw new Error('Unknown device profile');
  const p=all[name];if(p.platform==='android'&&isWirelessAdbSerial(p.udid))throw new Error('Android profile must keep the physical device serial, not a transient Wi-Fi transport');const u=new URL(p.appiumUrl);
  if(!['http:','https:'].includes(u.protocol)||!['127.0.0.1','localhost','[::1]'].includes(u.hostname)||u.username||u.password||u.search||u.hash)throw new Error('Appium endpoint must be local and credential-free');
  if(p.udid.startsWith('REPLACE_')||p.appId.startsWith('REPLACE_'))throw new Error('Configure a real device profile in configs/devices.local.yml');
  if(p.app){const candidate=path.resolve(ROOT,p.app);if(!fs.existsSync(candidate))throw new Error('Configured app does not exist');return {...p,app:candidate};}
  return p;
}
