'use strict';
// Retained media is owner-local and opt-in. Never use flow-provided paths.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const MAX={screenshot:8_000_000,video:32_000_000,trace:32_000_000};
const EXT={screenshot:'png',video:'webm',trace:'zip'};
const MATCH=/^case-[a-f0-9]{32}\.(png|webm|zip)$/;
function configureMedia(config,authorized,persistent=false){
  const allowed=authorized===true&&!persistent;
  return {...config,mediaEvidence:allowed,screenshot:allowed?(config.screenshot??'on'):'off',
    trace:allowed?(config.trace??'off'):'off',video:allowed?(config.video??'off'):'off',
    live:allowed&&config.live===true};
}
function createMediaStore(outputDir,enabled){
  if(!enabled)return null;
  const base=fs.realpathSync(outputDir),root=path.join(base,'evidence');
  fs.mkdirSync(root,{recursive:true,mode:0o700});
  if(!fs.lstatSync(root).isDirectory()||fs.realpathSync(root)!==root)throw Error('Unsafe Web evidence directory');
  let bytes=0,count=0;
  return {
    root,
    case(video=false){
      const token='case-'+crypto.randomBytes(16).toString('hex');
      const tmp=fs.mkdtempSync(path.join(root,'_capture-'));
      const records=[];
      function retain(kind,source){
        try{
          const stat=fs.lstatSync(source);
          if(!stat.isFile()||stat.nlink!==1||fs.realpathSync(source)!==source||stat.size<=0||stat.size>MAX[kind]||count>=32||bytes+stat.size>64_000_000)return;
          const dest=path.join(root,token+'.'+EXT[kind]);
          fs.copyFileSync(source,dest,fs.constants.COPYFILE_EXCL);fs.chmodSync(dest,0o600);
          bytes+=stat.size;count++;records.push({kind,path:path.basename(dest)});
          return dest;
        }catch{return undefined}
      }
      return {
        records,videoOptions:video?{recordVideo:{dir:tmp,size:{width:960,height:540}}}:{},
        async screenshot(page){
          const f=path.join(tmp,'screen.png');
          try{await page.screenshot({path:f,fullPage:false,timeout:5000});return retain('screenshot',f)}catch{return undefined}
        },
        async trace(context,save){
          const f=path.join(tmp,'trace.zip');
          try{await context.tracing.stop(save?{path:f}:undefined);return save?retain('trace',f):undefined}catch{return undefined}
        },
        async video(page,save){
          if(!save)return;
          try{const v=page.video();if(!v)return;const f=await v.path();if(path.dirname(f)!==tmp)return;return retain('video',f)}catch{return undefined}
        },
        cleanup(){fs.rmSync(tmp,{recursive:true,force:true})},
      };
    },
  };
}
async function openCaptureContext(browser,options,media){
  let context;
  try{context=await browser.newContext({...options,...media?.videoOptions});return {context,page:await context.newPage()}}
  catch(error){
    await context?.close().catch(()=>{});
    if(!media?.videoOptions?.recordVideo){media?.cleanup();throw error}
    console.warn('Web video recorder unavailable; continuing without video.');
    context=await browser.newContext(options);
    try{return {context,page:await context.newPage()}}catch(failure){await context.close().catch(()=>{});media.cleanup();throw failure}
  }
}
async function startTrace(context,enabled){
  if(!enabled)return false;
  try{await context.tracing.start({screenshots:true,snapshots:true,sources:false});return true}
  catch{console.warn('Web trace recorder unavailable; continuing without trace.');return false}
}
function mediaRecords(value){
  return Array.isArray(value)?value.slice(0,3).filter(m=>m&&typeof m==='object'&&MAX[m.kind]&&typeof m.path==='string'&&MATCH.test(m.path)&&m.path.endsWith('.'+EXT[m.kind])).map(m=>({kind:m.kind,path:m.path})):[];
}
module.exports={configureMedia,createMediaStore,mediaRecords,openCaptureContext,startTrace};
