'use strict';
const fs=require('node:fs'),path=require('node:path');
function localOnly(req,res,next){
 const host=req.hostname,origin=req.get('origin'),site=req.get('sec-fetch-site');
 if(!['localhost','127.0.0.1','::1','[::1]'].includes(host)||(origin&&origin!=='http://'+req.get('host'))||(site&&site!=='none'&&site!=='same-origin')){res.status(403).json({error:'Local same-origin access only'});return;}
 res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('X-Frame-Options','DENY');
 if(['POST','PUT','PATCH'].includes(req.method)&&!req.is('application/json')){res.status(415).json({error:'JSON required'});return;}
 next();
}
function confinedFile(root,file){
 try{const b=fs.realpathSync(root),f=path.resolve(file),r=fs.realpathSync(f),rel=path.relative(b,r),st=fs.lstatSync(f);return r===f&&rel!==''&&rel!=='..'&&!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel)&&st.isFile()&&st.nlink===1;}catch{return false;}
}
module.exports={localOnly,confinedFile};
