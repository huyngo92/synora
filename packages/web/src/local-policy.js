'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {readBranding}=require('@synora-test/core/config');
const denied=/^--(?:insecure|ignore[-_]?https[-_]?errors|insecure[-_]?tls|no[-_]?verify)(?:=|$)/i;
function assertTls(root,argv=[],config={}){
  if(process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0'||argv.some(a=>denied.test(a))||readBranding(root).insecureTLS||Object.entries(config).some(([k,v])=>/^(insecure|insecureTLS|ignoreHTTPSErrors|ignore-https-errors)$/i.test(k)&&v!==false&&v!==undefined))throw Error('TLS verification must remain enabled; configure the trusted CA instead');
}
function loadExtension(file){
  if(file===undefined)return undefined;
  if(typeof file!=='string'||!path.isAbsolute(file)||path.extname(file)!=='.cjs'||fs.realpathSync(file)!==file||!fs.lstatSync(file).isFile()||fs.lstatSync(file).nlink!==1)throw Error('Local extension requires a canonical absolute regular .cjs file');
  const e=require(file);
  if(!e||e.version!==1||e.excel!==undefined&&typeof e.excel!=='function'||e.preSteps!==undefined&&(!e.preSteps||typeof e.preSteps!=='object'||Object.entries(e.preSteps).some(([k,v])=>!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(k)||typeof v!=='function'))||Object.keys(e).some(k=>!['version','excel','preSteps'].includes(k)))throw Error('Invalid local extension contract');
  return e;
}
function assertSuite(root,suite,ext){
  assertTls(root,[],suite.config);
  if(suite.preStep!==undefined&&(!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(suite.preStep)||!ext?.preSteps||!Object.hasOwn(ext.preSteps,suite.preStep)))throw Error('Suite preStep requires an explicitly approved named local extension');
}
async function runPreStep(root,file,suite,ext){
  assertSuite(root,suite,ext);
  if(suite.preStep===undefined)return;
  const hash=()=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'),before=hash();
  try{await ext.preSteps[suite.preStep]({project:root,suiteFile:file});}catch{throw Error('Approved local preStep failed');}
  if(hash()!==before)throw Error('Suite changed during local preStep');
  assertSuite(root,suite,ext);
}
// Hook receives only execution verdicts and ordinal labels, not report messages,
// URLs, variables, request/response data, media paths, or diagnostics.
function reportView(report){
  const groups=Array.isArray(report.groups)?report.groups:[{results:report.results}];
  const n=v=>Number.isFinite(v)&&v>=0?v:0;
  return {version:1,engine:'web',groups:groups.map((g,i)=>({index:i+1,cases:(Array.isArray(g.results)?g.results:[]).map((r,j)=>({index:j+1,passed:r.passed===true,durationMs:n(r.duration),steps:(Array.isArray(r.steps)?r.steps:[]).map((s,k)=>({index:k+1,status:({pass:'passed',fail:'failed',skip:'skipped',passed:'passed',failed:'failed',skipped:'skipped',broken:'broken'})[s.status]||'unknown',durationMs:n(s.durationMs)}))}))}))};
}
async function customExcel(ext,report){
  if(!ext?.excel)return null;
  const temp=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'synora-web-excel-'));fs.chmodSync(temp,0o700);
  const file=path.join(temp,'report.xlsx');
  try{
    await ext.excel(file,reportView(report),{engine:'web',version:1});
    const st=fs.lstatSync(file);if(!st.isFile()||st.nlink!==1||st.size<4||st.size>64*1024*1024)throw Error();
    const b=fs.readFileSync(file);if(b.subarray(0,4).toString('hex')!=='504b0304')throw Error();
    return b;
  }catch{return null;}finally{fs.rmSync(temp,{recursive:true,force:true});}
}
module.exports={assertTls,assertSuite,loadExtension,runPreStep,reportView,customExcel};
