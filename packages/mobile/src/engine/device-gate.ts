import {Profile} from '../schema/model';

export function localAppiumUrl(profile:Profile){
  const url=new URL(profile.appiumUrl);
  if(!['http:','https:'].includes(url.protocol)||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||url.username||url.password||url.search||url.hash)throw new Error('Appium readiness requires a local credential-free endpoint');
  url.pathname=url.pathname.replace(/\/+$/,'')||'/';
  return url;
}

/** Read-only, bounded server readiness check. It never creates a session. */
export async function checkAppiumReady(profile:Profile,fetcher:typeof fetch=fetch,signal=AbortSignal.timeout(5000)){
  const url=localAppiumUrl(profile);
  url.pathname=url.pathname.replace(/\/$/,'')+'/status';
  try{
    const response=await fetcher(url,{signal,redirect:'error'});
    if(!response.ok)throw new Error('Appium not ready');
    const data=await response.json() as {value?:{ready?:boolean}};
    if(data.value?.ready!==true)throw new Error('Appium not ready');
  }catch{throw new Error('Appium readiness check failed');}
}
