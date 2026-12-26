'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const suiteRunner=require('../cli/suite');
function invalid(){throw new Error('Full Web policy or suite rejected')}
function exactBaseUrl(input){
  if(typeof input!=='string'||input.length>500||input.trim()!==input)invalid();
  let u;try{u=new URL(input)}catch{invalid()}
  if(u.username||u.password||u.search||u.hash||
      (u.protocol!=='https:' && !(u.protocol==='http:'&&['127.0.0.1','[::1]'].includes(u.hostname))) ||
      (u.href!==input&&u.origin!==input))invalid();
  return input;
}
function inspectSuite({root,item,environment,baseUrl,branding}){
  exactBaseUrl(baseUrl);
  if(!item||item.type!=='suite'||item.active===false||item.envInferred!==false||
      !Array.isArray(item.env)||item.env.length!==1||item.env[0]!==environment||
      typeof environment!=='string'||!/^[a-z0-9][a-z0-9_.-]{0,79}$/.test(environment)||
      branding.insecureTLS===true||process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0')invalid();
  const flows=path.join(root,'flows');
  if(fs.realpathSync(flows)!==flows)invalid();
  const manifest=crypto.createHash('sha256');
  function file(p,ext){
    const rel=path.relative(flows,p),st=fs.lstatSync(p);
    if(!rel||rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel)||
       rel.split(path.sep).some(x=>x.startsWith('.')||x.startsWith('_run_'))||
       fs.realpathSync(p)!==p||!st.isFile()||st.nlink!==1||st.size>1024*1024||!ext.test(p))invalid();
    const bytes=fs.readFileSync(p);if(bytes.length>1024*1024)invalid();
    manifest.update(rel);manifest.update('\0');manifest.update(bytes);manifest.update('\0');return bytes.toString('utf8');
  }
  const text=file(item.path,/\.ya?ml$/i);
  // CLI supports a project executable pre-step and persistent browser profiles.
  // Full AI may interact with the approved target, not execute project startup
  // code or implicitly reuse the owner's persistent browser session.
  if(/^\s*preStep\s*:/m.test(text))invalid();
  const parsed=suiteRunner.parseSuiteText(text),config=parsed.config;
  if(config.insecure!==undefined&&config.insecure!==false||config.userDataDir||config.live===true||
      (config.baseUrl!==undefined&&config.baseUrl!==baseUrl)||
      !Array.isArray(parsed.groups)||parsed.groups.length<1||parsed.groups.length>20)invalid();
  let count=0;
  for(const group of parsed.groups){
    if(!Number.isInteger(group.parallel)||group.parallel<1||group.parallel>4||
        !Array.isArray(group.flows)||!group.flows.length)invalid();
    for(const fp of group.flows){
      if(typeof fp!=='string'||path.isAbsolute(fp)||++count>100)invalid();
      file(path.resolve(path.dirname(item.path),fp),/\.ya?ml$/i);
    }
  }
  const data=parsed.data?(Array.isArray(parsed.data)?parsed.data:[parsed.data]):[];
  if(data.length>100)invalid();
  for(const entry of data){
    const fp=typeof entry==='string'?entry:entry?.file;
    if(typeof fp!=='string'||path.isAbsolute(fp))invalid();
    file(path.resolve(path.dirname(item.path),fp),/\.(json|csv)$/i);
  }
  return manifest.digest('hex');
}
const count=v=>Number.isSafeInteger(v)&&v>=0&&v<=1e9?v:null;
function safeStatus(s){
  const status=['queued','running','done','error'].includes(s.status)?s.status:'error';
  const summary={total:count(s.summary?.total),passed:count(s.summary?.passed),failed:count(s.summary?.failed)};
  const outcome=s.cancelled===true?'CANCELLED':status==='queued'||status==='running'?'PENDING':
    status==='done'&&s.exitCode===0&&summary.total>0&&summary.passed===summary.total&&summary.failed===0?'PASS':'FAIL';
  return {runId:s.id,status,outcome,summary};
}
module.exports={exactBaseUrl,inspectSuite,safeStatus};
