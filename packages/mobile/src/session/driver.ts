import { Profile,Platform } from '../schema/model';
export interface ElementHandle {
  click():Promise<void>;
  clearValue():Promise<void>;
  addValue(text:string):Promise<void>;
  getText():Promise<string>;
  getAttribute?(name:string):Promise<string|null>;
  isDisplayed():Promise<boolean>;
  isEnabled():Promise<boolean>;
}
export interface ElementBounds {element:{x:number;y:number;width:number;height:number};viewport:{x:number;y:number;width:number;height:number}}
export interface DriverFacade {
  readonly platform:Platform;
  readonly appId:string;
  readonly sessionTag?:string;
  /** An owned custom driver may rotate its session while the runner keeps the lease.
   * Report only active/inactive state and the sanitized session tag. */
  setSessionObserver?(observer:(active:boolean,tag?:string)=>void):void;
  find(selector:string):Promise<ElementHandle[]>;
  input(text:string):Promise<void>;
  focusElement?(element:ElementHandle):Promise<void>;
  /** Local geometry for tightly scoped, ephemeral username-only readback. */
  elementBounds?(element:ElementHandle):Promise<ElementBounds>;
  alertText?():Promise<string|undefined>;
  acceptAlert?():Promise<void>;
  activate():Promise<void>;
  terminate():Promise<void>;
  back():Promise<void>;
  hideKeyboard():Promise<void>;
  gesture(from:{x:number;y:number},to:{x:number;y:number},durationMs:number):Promise<void>;
  screenshot():Promise<string>;
  /** Local native screen recorder; no upload destination. */
  startCaseRecording?(maxSeconds:number):Promise<void>;
  stopCaseRecording?():Promise<string>;
  source():Promise<string>;
  close():Promise<void>;
}
export type DriverFactory=(profile:Profile)=>Promise<DriverFacade>;
