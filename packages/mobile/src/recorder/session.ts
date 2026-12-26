import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {Header,Step,Vars,step,header,Catalog,Profile} from '../schema/model';
import {DriverFacade,DriverFactory} from '../session/driver';
import {acquire,Lease} from '../session/lease';
import {DataContext} from '../data/resolve';
import {appiumFactory} from '../platform/appium';
import {execute} from '../commands/registry';
import {serializeFlow,validateDraft} from '../schema/load';
import {FLOWS,yamlPath} from '../paths';
import {strategy,isStaticAiSelector} from '../selectors/resolve';
export class RecorderSession {
  readonly id=randomUUID();
  get sessionTag(){return this.driver.sessionTag;}
  private steps:Step[]=[];
  private sensitive=false;
  private busy=false;
  private closed=false;
  private closing?:Promise<void>;
  private controller=new AbortController();
  private constructor(private driver:DriverFacade,private lease:Lease,private profile:Profile,private catalog:Catalog,private data:DataContext){}
  static async open(p:Profile,catalog:Catalog,values:Vars={},factory:DriverFactory=appiumFactory,leaseFactory=()=>acquire(p)){
    const lease=leaseFactory();try{return new RecorderSession(await factory(p),lease,p,catalog,new DataContext({...values,APP_ID:p.appId}));}catch(e){lease.release();throw e;}
  }
  private async exclusive<T>(fn:()=>Promise<T>){
    if(this.closed||this.busy)throw new Error('Session unavailable or busy');
    this.busy=true;try{return await fn();}finally{this.busy=false;}
  }
  async inspect(){
    return this.exclusive(async()=>{
      // Raw XML/image are only available from an explicitly approved synthetic profile.
      if(!this.profile.allowEvidence||this.sensitive||this.data.hasResolvedSecret)throw new Error('Inspection disabled by evidence policy');
      return {screenshot:await this.driver.screenshot(),source:await this.driver.source()};
    });
  }
  async inspectForAi(){
    return this.exclusive(async()=>{
      if(!this.profile.allowEvidence||!this.profile.allowAiEvidence||this.sensitive||this.data.hasResolvedSecret)throw new Error('Inspection disabled by evidence policy');
      // Only static, locally authored catalog keys. Never request source, screenshot or text.
      const refs:string[]=[];
      this.controller.signal.throwIfAborted();
      const allowed=Object.keys(this.catalog).filter(ref=>{
        const record=this.catalog[ref],selector=record[this.profile.platform]??record.common;
        return !/^legacy[._]/i.test(ref)&&isStaticAiSelector(selector);
      }).sort().slice(0,64);
      for(const ref of allowed){
        if(!/^[A-Za-z0-9_.-]{1,120}$/.test(ref))continue;
        const record=this.catalog[ref],selector=record[this.profile.platform]??record.common;
        if(!selector||/\$\{|\{\{/.test(JSON.stringify(selector))||'ref' in selector||'point' in selector)continue;
        this.controller.signal.throwIfAborted();
        const matches=await this.driver.find(strategy(selector,this.profile.platform));
        this.controller.signal.throwIfAborted();
        if(matches.length>1)throw new Error('Ambiguous AI catalog reference');
        if(matches.length===1&&await matches[0].isDisplayed())refs.push(ref);
        this.controller.signal.throwIfAborted();
      }
      return {visibleRefs:refs};
    });
  }
  async action(input:unknown,ai=false){
    return this.exclusive(async()=>{
      const parsed=step.parse(input);
      if('runFlow' in parsed||'takeScreenshot' in parsed||'runScript' in parsed)throw new Error('Action unavailable in interactive authoring');
      if('inputText' in parsed){
        this.sensitive=true;
        const value=typeof parsed.inputText==='string'?parsed.inputText:parsed.inputText.text;
        if(!/^\$\{(?:SECRET:)?[A-Za-z_][A-Za-z0-9_]*\}$/.test(value))throw new Error('Interactive input requires a variable reference');
      }
      if(ai){
        const denyNewSelector=(s:import('../schema/model').Selector|undefined)=>{
          if(!s)return;
          if('legacy' in s||'reactNative' in s)throw new Error('Legacy and React Native fallback selectors require human authoring');
          if('ref' in s){
            const record=Object.hasOwn(this.catalog,s.ref)?this.catalog[s.ref]:undefined;
            const target=record?.[this.profile.platform]??record?.common;
            if(/^legacy[._]/i.test(s.ref)||target&&('legacy' in target||'reactNative' in target))throw new Error('Legacy and React Native fallback selectors require human authoring');
          }
        };
        if('tapOn' in parsed)denyNewSelector(parsed.tapOn);
        if('inputText' in parsed&&typeof parsed.inputText!=='string')denyNewSelector(parsed.inputText.target);
        if('clearText' in parsed)denyNewSelector(parsed.clearText);
        if('assertVisible' in parsed)denyNewSelector(parsed.assertVisible);
        if('assertNotVisible' in parsed)denyNewSelector(parsed.assertNotVisible);
        if('assertText' in parsed)denyNewSelector(parsed.assertText.target);
        if('waitFor' in parsed)denyNewSelector(parsed.waitFor.target);
        if('scrollUntilVisible' in parsed)denyNewSelector(parsed.scrollUntilVisible.target);
      }
      const data=ai?this.data.withoutSecrets():this.data;
      await execute({driver:this.driver,catalog:this.catalog,data,signal:this.controller.signal,deadline:Date.now()+20000,evidence:async()=>{}},data.resolve(parsed));
      this.steps.push(parsed);
      return {steps:this.steps.length};
    });
  }
  draft(meta:unknown){
    if(this.busy||this.closed)throw new Error('Session unavailable');
    const h:Header=header.parse(meta);
    return serializeFlow({header:h,steps:this.steps});
  }
  save(file:string,meta:unknown){
    if(this.busy||this.closed)throw new Error('Session unavailable');
    const target=yamlPath(path.join(FLOWS,'record'),file,false);
    const content=this.draft(meta);validateDraft(content,target);
    fs.writeFileSync(target,content,{flag:'wx',mode:0o600});
    return path.relative(FLOWS,target);
  }
  cancelPending(){this.controller.abort();}
  async close(){
    if(this.busy)throw new Error('Session busy; retry close after command returns');
    if(this.closing)return this.closing;
    this.closed=true;this.controller.abort();
    // Retain rejected teardown promise and lease. Never report a failed close as successful.
    this.closing=(async()=>{await this.driver.close();this.lease.release();})();
    return this.closing;
  }
}
