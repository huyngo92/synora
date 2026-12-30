'use strict';
const path=require('node:path'),fs=require('node:fs');
const {readBranding,brandingLogo,brandingScript}=require('@synora-test/core/config');
const assetDir=path.resolve(__dirname,'../public');
function mountStudio(app,{project=process.cwd(),branding=readBranding(project),runnerHtml,toolLabel='Studio',engineLabel='Synora'}={}){
 // Mount only known package assets; caller installs its loopback guard first.
 app.get('/assets/branding.js',(_req,res)=>res.type('js').send(brandingScript(branding,{toolLabel,engineLabel})));
 app.get('/assets/project-logo',(_req,res)=>{const l=brandingLogo(branding);if(!l){res.status(404).end();return;}res.type(l.type).send(l.bytes);});
 const serve=(req,res)=>{let p;try{p=decodeURIComponent(req.params[0]||'');}catch{res.status(400).end();return;}const f=path.resolve(assetDir,p),r=path.relative(assetDir,f);
  // Invalid paths, file races and encoded traversal cannot crash the Studio mount.
  try{if(!r||r.startsWith('..'+path.sep)||r==='..'||path.isAbsolute(r)||p.includes('\0')||!fs.lstatSync(f).isFile()||fs.realpathSync(f)!==f){res.status(404).end();return;}}
  catch{res.status(404).end();return;}res.sendFile(f);};
 app.get('/assets/*',serve);app.get('/synora-ui/*',serve);
 if(runnerHtml)app.get('/',(_req,res)=>res.sendFile(path.resolve(runnerHtml)));
 return branding;
}
module.exports={assetDir,mountStudio,...require('./pdf')};
