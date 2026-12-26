import type {PreparedRun,PreparedStep} from '../engine/prepare';
import type {RunOptions} from '../engine/run';
import type {Report} from './report';
import type {DriverFacade} from '../session/driver';
import {concreteStrategies} from '../selectors/resolve';

export const MAX_VIDEO_SECONDS=180;
export const MAX_SCREEN_BYTES=8_000_000;
export const MAX_VIDEO_BYTES=24_000_000;
export const MAX_REPORT_BYTES=120_000_000;
export type CaseEvidenceState='captured'|'partial'|'disabled'|'policy'|'unavailable'|'not-started';
export type CaseEvidenceMeta={screenshot:CaseEvidenceState;video:CaseEvidenceState;durationMs?:number;limitSeconds:number};
export type CaseMediaKind='screenshot'|'video';
export function mediaBytes(base64:string,kind:CaseMediaKind){
  const max=kind==='screenshot'?MAX_SCREEN_BYTES:MAX_VIDEO_BYTES;
  if(typeof base64!=='string'||base64.length>Math.ceil(max/3)*4||!base64.length||!/^[A-Za-z0-9+/=]+$/.test(base64))throw new Error('Invalid evidence payload');
  const bytes=Buffer.from(base64,'base64');
  if(!validMedia(bytes,kind))throw new Error('Invalid evidence format');
  return bytes;
}
export function validMedia(bytes:Buffer,kind:CaseMediaKind){
  if(kind==='screenshot')return bytes.length>=24&&bytes.length<=MAX_SCREEN_BYTES&&bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))&&bytes.subarray(12,16).toString()==='IHDR';
  return bytes.length>=16&&bytes.length<=MAX_VIDEO_BYTES&&bytes.subarray(4,8).toString()==='ftyp'&&bytes.readUInt32BE(0)>=8&&bytes.readUInt32BE(0)<=bytes.length;
}
// Only audited feature actions, never auth helpers (open performs conditional reauthentication).
const credentialPattern=/(?:password|passwd|passcode|username|login|logout|sign.?in|sign.?out|microsoft|sso|totp|otp|pin(?:key|screen)?|credential|secret|token|mfa|đăng nhập|đăng xuất|mật khẩu|mã xác thực|auth\.)/i;
export function caseMediaPolicy(o:RunOptions,p:PreparedRun):'disabled'|'policy'|'synthetic'|'reviewed'{
  if(!o.caseEvidence)return 'disabled';
  if(!o.profile.allowEvidence)return 'policy';
  // Separate explicit human-run policy; existing recorder, AI, MCP, step screenshots remain unchanged.
  if(o.beforeStep||p.data.hasResolvedSecret)return 'policy';
  // Explicit YAML classification requires static approved screen refs. Refuse
  // auth/secret steps, unknown helpers, raw selectors, coordinates and default-sensitive text.
  const refs=p.caseEvidenceScreenRefs;
  if(o.environment&&refs?.length&&refs.every(r=>Object.hasOwn(o.catalog,r)&&!credentialPattern.test(r))&&!credentialPattern.test(p.id+' '+p.name)&&p.steps.every(s=>{
    if(s.caseMediaUnsafe||s.data.hasResolvedSecret||s.helperName||credentialPattern.test(JSON.stringify(s.step))||credentialPattern.test(s.flowScope??''))return false;
    if('inputText'in s.step&&(typeof s.step.inputText==='string'||s.step.inputText.sensitive!==false))return false;
    if('launchApp'in s.step||'stopApp'in s.step)return false;
    if('tapOn'in s.step||'inputText'in s.step||'clearText'in s.step||'assertVisible'in s.step||'assertNotVisible'in s.step||'assertText'in s.step||'waitFor'in s.step||'scrollUntilVisible'in s.step)return !!s.selectorRef&&!credentialPattern.test(s.selectorRef);
    return true;
  }))return 'reviewed';
  // Generic reviewed non-sensitive synthetic flows; never authorize unknown helper or raw coordinates.
  if(o.environment==='synthetic'&&o.profile.allowEvidence&&!p.sensitive&&!credentialPattern.test(p.id+' '+p.name)&&p.steps.every(s=>!s.data.hasResolvedSecret&&!credentialPattern.test(JSON.stringify(s.step))&&!s.helperName&&!('tapOn'in s.step&&'point'in s.step.tapOn)&&!('launchApp'in s.step)&&!('stopApp'in s.step)))return 'synthetic';
  return 'policy';
}
export class CaseEvidence {
  readonly meta:CaseEvidenceMeta;
  private recording=false;private recordingAttempted=false;private startedAt=0;private unsafe=false;private eligible=false;
  constructor(private readonly mode:ReturnType<typeof caseMediaPolicy>,private readonly report:Report,private readonly options:RunOptions,private readonly driver:DriverFacade,private readonly prepared:PreparedRun){
    const state=mode==='disabled'?'disabled':mode==='policy'?'policy':'not-started';
    this.meta={screenshot:state,video:state,limitSeconds:MAX_VIDEO_SECONDS};report.summary.caseEvidence=this.meta;
  }
  private async onKnownFeature(){
    if(this.mode==='synthetic')return true;
    if(this.mode!=='reviewed')return false;
    // Verify only known business controls. Reject familiar login/PIN/SSO explicitly; never dump hierarchy or text.
    const shown=async(ref:string)=>{
      if(!this.options.catalog[ref])return false;
      for(const locator of concreteStrategies({ref},this.driver.platform,this.options.catalog,this.prepared.data)){
        for(const el of await this.driver.find(locator))if(await el.isDisplayed())return true;
      }return false;
    };
    try{
      let known=false;
      for(const ref of this.prepared.caseEvidenceScreenRefs??[])if(await shown(ref)){known=true;break;}
      if(!known)return false;
      for(const ref of ['auth.username','auth.password','auth.pinScreen','auth.ssoHeader','auth.ssoUsername','auth.ssoPassword','auth.ssoOtp'])if(await shown(ref))return false;
      return true;
    }catch{/* Unknown state: no evidence. */}
    return false;
  }
  async begin(){
    if(!['synthetic','reviewed'].includes(this.mode)||this.eligible||this.unsafe)return;
    if(this.prepared.data.hasResolvedSecret||!await this.onKnownFeature()){this.meta.screenshot='policy';this.meta.video='policy';return;}
    this.eligible=true;
    if(!this.driver.startCaseRecording||!this.driver.stopCaseRecording){this.meta.video='unavailable';return;}
    this.recordingAttempted=true;
    try{await this.driver.startCaseRecording(MAX_VIDEO_SECONDS);this.recording=true;this.startedAt=Date.now();}
    catch{this.meta.video='unavailable';}
  }
  async after(item:PreparedStep){
    if(this.mode==='reviewed'&&this.eligible&&!await this.onKnownFeature())this.unsafe=true;
  }
  async before(_item:PreparedStep){}
  async finish(status:string){
    // Before closing the session. Cancellation/unknown screen means recording is stopped and discarded.
    const allowed=this.eligible&&!this.unsafe&&status!=='cancelled'&&!this.options.signal?.aborted&&await this.onKnownFeature();
    if(this.eligible&&!allowed){this.meta.screenshot='policy';this.meta.video='policy';}
    if(allowed){
      try{this.report.caseMedia('screenshot',await this.driver.screenshot());this.meta.screenshot='captured';}
      catch{this.meta.screenshot='unavailable';}
    }
    if(this.recordingAttempted&&this.driver.stopCaseRecording){
      try{
        const elapsed=Math.max(0,Date.now()-this.startedAt);const value=await this.driver.stopCaseRecording();
        if(allowed&&this.recording){this.report.caseMedia('video',value);this.meta.durationMs=Math.min(MAX_VIDEO_SECONDS*1000,elapsed);this.meta.video=elapsed>=MAX_VIDEO_SECONDS*1000?'partial':'captured';}
      }catch{if(allowed)this.meta.video='unavailable';}
    }

  }
}
