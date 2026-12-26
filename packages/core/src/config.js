'use strict';
const fs=require('node:fs'),path=require('node:path');
const defaults=Object.freeze({productName:'Synora',organizationName:'',footer:'Synora Studio',accent:'#0066B3',logo:null,insecureTLS:false,customAccent:false});
function text(v,fallback,max=100){return typeof v==='string'&&v.trim().length>0&&v.length<=max&&!/[\u0000-\u001f\u007f]/.test(v)?v.trim():fallback;}
function logoPath(root,file){
 if(typeof file!=='string'||path.isAbsolute(file)||! /\.(?:png|jpe?g|webp)$/i.test(file))throw new Error('Branding logo must be a local PNG, JPEG or WebP');
 const target=path.resolve(root,file),real=fs.realpathSync(target),rel=path.relative(root,real),st=fs.lstatSync(target);
 if(real!==target||!rel||rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel)||!st.isFile()||st.nlink!==1||st.size>2*1024*1024)throw new Error('Invalid branding logo');
 return real;
}
function readBranding(project=process.env.SYNORA_PROJECT_ROOT||process.cwd()){
 const root=fs.realpathSync(project),file=path.join(root,'synora.config.json');let cfg={};
 if(fs.existsSync(file)){
   const st=fs.lstatSync(file);
   if(!st.isFile()||st.nlink!==1||fs.realpathSync(file)!==file||st.size>64*1024)throw new Error('Invalid project config');
   cfg=JSON.parse(fs.readFileSync(file,'utf8'));
 }
 if(!cfg||typeof cfg!=='object'||Array.isArray(cfg))throw new Error('Invalid project config');
 const b=cfg.branding??{};
 if(!b||typeof b!=='object'||Array.isArray(b))throw new Error('Invalid branding');
 const accent=typeof b.accent==='string'&&/^#[0-9a-f]{6}$/i.test(b.accent)?b.accent:defaults.accent;
 return {...defaults,productName:text(b.productName,defaults.productName),organizationName:text(b.organizationName,''),footer:text(b.footer,defaults.footer,140),customFooter:typeof b.footer==='string'&&b.footer.trim().length>0&&b.footer.length<=140,accent,customAccent:typeof b.accent==='string'&&/^#[0-9a-f]{6}$/i.test(b.accent),logo:b.logo?logoPath(root,b.logo):null,insecureTLS:cfg.insecureTLS===true,allowPreStep:cfg.allowPreStep===true,root};
}
function brandingLogo(b){
 if(!b.logo)return null;
 const file=logoPath(b.root,path.relative(b.root,b.logo)),bytes=fs.readFileSync(file);
 const ext=path.extname(file).toLowerCase(),type=ext==='.png'?'image/png':ext==='.webp'?'image/webp':'image/jpeg';
 const valid=type==='image/png'?bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):type==='image/jpeg'?bytes.subarray(0,3).equals(Buffer.from([255,216,255])):bytes.subarray(0,4).toString()==='RIFF'&&bytes.subarray(8,12).toString()==='WEBP';
 if(!valid)throw new Error('Invalid branding image');
 return {bytes,type};
}
function brandingScript(b,{toolLabel='Web Studio',engineLabel='Playwright'}={}){
 const label=text(toolLabel,'Studio',60),engine=text(engineLabel,'Synora',60);
 const d={name:b.productName,organization:b.organizationName,footer:b.customFooter?b.footer:b.productName+' '+label,toolLabel:label,engineLabel:engine,accent:b.accent,customAccent:b.customAccent,logo:Boolean(b.logo),insecureTLS:b.insecureTLS};
 return `(()=>{const b=${JSON.stringify(d)};const root=document.documentElement;if(b.customAccent)root.style.setProperty('--brand',b.accent);function apply(){document.title=b.name+' '+b.toolLabel;const title=document.querySelector('.syn-title');if(title){title.replaceChildren(document.createTextNode(b.name+' '));const em=document.createElement('em');em.textContent=b.toolLabel;title.append(em)}const sub=document.querySelector('.syn-sub');if(sub)sub.textContent=b.engineLabel+' · '+(b.organization||b.toolLabel)+(b.insecureTLS?' · TLS verification disabled (project opt-in)':'');if(b.logo){const img=document.querySelector('.syn-logo');if(img){img.src='/assets/project-logo';img.alt=b.name}}root.dataset.synoraBrand=b.name; const foot=document.getElementById('synora-brand-footer');if(foot)foot.textContent=b.footer}if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',apply);else apply()})();`;
}
module.exports={readBranding,brandingLogo,brandingScript};
