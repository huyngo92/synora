import {Profile} from '../schema/model';
import {effectiveDriverPorts} from '../session/lease';
import {sessionTag} from './appium-log';
import {resolveAndroidSerial} from './wireless-adb';
import {DriverFacade,DriverFactory,ElementHandle} from '../session/driver';
// Native dynamic import preserves compatibility with ESM WebdriverIO from CommonJS.
const importWDIO=new Function('return import("webdriverio")') as ()=>Promise<typeof import('webdriverio')>;
export function capabilities(p:Profile){
  const ports=effectiveDriverPorts(p);
  return {platformName:p.platform==='android'?'Android':'iOS',
    'appium:automationName':p.platform==='android'?'UiAutomator2':'XCUITest',
    'appium:udid':p.udid,'appium:noReset':p.noReset,'appium:newCommandTimeout':120,
    ...(p.app?{'appium:app':p.app}:{}),
    ...(p.deviceName?{'appium:deviceName':p.deviceName}:{}),
    ...(p.platformVersion?{'appium:platformVersion':p.platformVersion}:{}),
    ...(p.platform==='android'?{'appium:appPackage':p.appId,...(p.appActivity?{'appium:appActivity':p.appActivity}:{}),'appium:systemPort':ports.system,...(ports.mjpeg?{'appium:mjpegServerPort':ports.mjpeg}:{})}:
      {'appium:bundleId':p.appId,'appium:wdaLaunchTimeout':180000,
        ...(p.xcodeOrgId?{'appium:xcodeOrgId':p.xcodeOrgId}:{}),
        ...(p.xcodeSigningId?{'appium:xcodeSigningId':p.xcodeSigningId}:{}),
        ...(p.allowProvisioningDeviceRegistration?{'appium:allowProvisioningDeviceRegistration':true}:{}),
        ...(p.updatedWDABundleId?{'appium:updatedWDABundleId':p.updatedWDABundleId}:{}),
        'appium:wdaLocalPort':ports.wda,'appium:mjpegServerPort':ports.mjpeg})};
}
export const appiumFactory:DriverFactory=async(p)=>{
  const url=new URL(p.appiumUrl);const {remote}=await importWDIO();
  const driver=await remote({protocol:url.protocol.slice(0,-1) as 'http'|'https',hostname:url.hostname,port:Number(url.port|| (url.protocol==='https:'?443:80)),path:url.pathname,
    capabilities:capabilities(p.platform==='android'?{...p,udid:await resolveAndroidSerial(p.udid)}:p),logLevel:'silent',connectionRetryCount:0,connectionRetryTimeout:p.platform==='ios'?300000:60000});
  const adapter:DriverFacade={
    platform:p.platform,appId:p.appId,sessionTag:sessionTag(driver.sessionId),
    async find(selector){const els=await driver.$$(selector);return Array.from(els) as unknown as ElementHandle[];},
    async input(text){if(p.platform==='ios')await driver.sendKeys([...text]);else await driver.keys(text);},
    async focusElement(element){
      const id=(element as ElementHandle & {elementId?:string}).elementId;
      if(!id)throw new Error('Element has no Appium identity');
      const r=await driver.getElementRect(id),w=await driver.getWindowRect();
      const x=(r.x+r.width/2-w.x)/Math.max(1,w.width-1)*100,y=(r.y+r.height/2-w.y)/Math.max(1,w.height-1)*100;
      if(!Number.isFinite(x)||!Number.isFinite(y)||x<0||x>100||y<0||y>100||r.width<=0||r.height<=0)throw new Error('Field is outside the screen');
      await adapter.gesture({x,y},{x,y},100);
    },
    async elementBounds(element){
      const id=(element as ElementHandle & {elementId?:string}).elementId;
      if(!id)throw new Error('Element has no Appium identity');
      return {element:await driver.getElementRect(id),viewport:await driver.getWindowRect()};
    },
    async alertText(){try{return await driver.getAlertText();}catch{return undefined;}},
    async acceptAlert(){await driver.acceptAlert();},
    async activate(){await driver.execute('mobile: activateApp',p.platform==='android'?{appId:p.appId}:{bundleId:p.appId});},
    async terminate(){await driver.execute('mobile: terminateApp',p.platform==='android'?{appId:p.appId}:{bundleId:p.appId});},
    async back(){await driver.back();},
    async hideKeyboard(){await driver.hideKeyboard();},
    async gesture(from,to,duration){
      const size=await driver.getWindowRect();
      const pt=(p:{x:number;y:number})=>({x:Math.round((size.width-1)*p.x/100),y:Math.round((size.height-1)*p.y/100)});
      const a=pt(from),b=pt(to);
      const actions=[{type:'pointer' as const,id:'finger',parameters:{pointerType:'touch' as const},actions:[
        {type:'pointerMove' as const,duration:0,origin:'viewport' as const,...a},
        {type:'pointerDown' as const,button:0},
        {type:'pointerMove' as const,duration,origin:'viewport' as const,...b},
        {type:'pointerUp' as const,button:0}]}];
      try{await driver.performActions(actions);}finally{await driver.releaseActions();}
    },
    async screenshot(){return driver.takeScreenshot();},
    async startCaseRecording(maxSeconds){
      // Never supply remotePath (Appium otherwise uploads the recording). No audio.
      const timeLimit=String(maxSeconds);
      await driver.startRecordingScreen(p.platform==='android'?{timeLimit,bitRate:500000,forceRestart:true}:{timeLimit,forceRestart:true,videoQuality:'low',videoType:'libx264',pixelFormat:'yuv420p',videoFps:8,videoScale:'720:-2'});
    },
    async stopCaseRecording(){return driver.stopRecordingScreen();},
    async source(){return driver.getPageSource();},
    async close(){await driver.deleteSession();}
  };
  return adapter;
};
