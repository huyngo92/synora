'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {hasLocalProviderOption}=require('./local-provider');
const engines=new Set(['api','web','db','mobile','master']);
const testEnvs=new Set(['synthetic','sandbox','dev','sit','qa','uat']);
const tokenPattern=/^[a-f0-9]{64}$/;
const loopback=new Set(['127.0.0.1','::ffff:127.0.0.1']);
const denyLiveName=/(?:^|[-_.])(?:prod(?:uction)?|live)(?:$|[-_.]|\d)/i;
const object=x=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.getPrototypeOf(x)===Object.prototype;
function deny(){throw Error('Full Access not authorized');}
function readPrivate(file){
 if(typeof process.getuid!=='function'||typeof file!=='string'||!path.isAbsolute(file)||!file.endsWith('.local.json')||fs.realpathSync(file)!==file)deny();
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{
  const st=fs.fstatSync(fd);
  if(!st.isFile()||st.uid!==process.getuid()||st.nlink!==1||(st.mode&0o077)!==0||st.size>128*1024)deny();
  const raw=fs.readFileSync(fd),after=fs.lstatSync(file);
  if(raw.length!==st.size||after.dev!==st.dev||after.ino!==st.ino||after.mtimeMs!==st.mtimeMs||after.uid!==st.uid||after.nlink!==1||(after.mode&0o077)!==0)deny();
  return JSON.parse(raw.toString('utf8'));
 }finally{fs.closeSync(fd);}
}
function verifyAiFullPermission({engine,projectRoot,port,token}){
 if(!engines.has(engine)||!Number.isInteger(port)||port<1024||port>65535)deny();
 const root=fs.realpathSync(projectRoot);
 if(!fs.statSync(root).isDirectory()||root!==projectRoot)deny();
 const policy=readPrivate(process.env.SYNORA_AI_FULL_POLICY);
 const keys=['version','projectRoot','environment','approvedTestEnvironment','fullAccessApproved','allConfiguredTargetsAreTest','maxRuns','engines'];
 if(!object(policy)||Object.keys(policy).some(k=>!keys.includes(k))||policy.version!==1||typeof policy.projectRoot!=='string'||
    !path.isAbsolute(policy.projectRoot)||fs.realpathSync(policy.projectRoot)!==policy.projectRoot||
    (policy.projectRoot!==root&&path.join(policy.projectRoot,engine)!==root)||
    !testEnvs.has(policy.environment)||policy.approvedTestEnvironment!==true||policy.fullAccessApproved!==true||policy.allConfiguredTargetsAreTest!==true||
    (policy.maxRuns!==undefined&&(!Number.isInteger(policy.maxRuns)||policy.maxRuns<1||policy.maxRuns>100))||
    !object(policy.engines)||Object.keys(policy.engines).some(k=>!engines.has(k)||!object(policy.engines[k])||hasLocalProviderOption(policy.engines[k])))deny();
 const p=policy.engines[engine];
 if(!object(p)||p.enabled!==true||p.studioOrigin!=='http://127.0.0.1:'+port||
    typeof p.environment!=='string'||p.environment.length>80||
    (!p.environment.trim()&&p.allowNoEnvironment!==true)||
    (p.environment&&(!/^[A-Za-z0-9][A-Za-z0-9_. -]{0,79}$/.test(p.environment)||denyLiveName.test(p.environment)))||
    typeof p.aiToken!=='string'||!tokenPattern.test(p.aiToken))deny();
 if(typeof token!=='string'||!tokenPattern.test(token)||!crypto.timingSafeEqual(Buffer.from(p.aiToken,'hex'),Buffer.from(token,'hex')))deny();
 return {policy,enginePolicy:p};
}
/** Dedicated local AI routes only. No policy/token => denied, independently of MCP. */
function createAiFullGuard({engine,projectRoot}){
 if(!engines.has(engine))deny();
 const root=fs.realpathSync(projectRoot);
 if(!fs.statSync(root).isDirectory())deny();
 return (req,res,next)=>{
  try{
   if(!loopback.has(req.socket.remoteAddress)||req.get('host')!=='127.0.0.1:'+req.socket.localPort)deny();
   const {policy,enginePolicy}=verifyAiFullPermission({engine,projectRoot:root,port:req.socket.localPort,token:req.get('x-synora-ai-token')});
   req.aiFullPolicy=enginePolicy;
   req.aiFullEnvelope=policy;
   next();
  }catch{res.status(403).json({error:'Full Access not authorized by local operator policy'});}
 };
}
module.exports={createAiFullGuard,verifyAiFullPermission};
