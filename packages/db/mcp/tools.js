import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const YAML=require('yaml');
const {splitSQL,canRead,timeout}=require('../src/engine.js');
const {binding}=require('../src/project.js');
const MAX_BYTES=1024*1024;
const schema=(properties,required)=>({type:'object',properties,required,additionalProperties:false});
const string={type:'string',minLength:1,maxLength:200};
const text={type:'string',minLength:1,maxLength:MAX_BYTES};
const scriptPath={...string,description:'Path under scripts/, .sql or comparison .json'};
const suitePath={...string,description:'Path under suites/, .yml or .yaml'};
const overwrite={type:'boolean',default:false,description:'Must explicitly be true to replace an existing authoring file'};
const sensitivePath=rel=>/(?:^|[\/_.-])(?:secret|secrets|private|local|password|passwords|credential|credentials|token|tokens|auth)(?:[\/_.-]|$)/i.test(rel);
const checkText=s=>{if(typeof s!=='string'||!s.trim()||Buffer.byteLength(s)>MAX_BYTES)throw Error('Authoring content is empty or exceeds the size limit');return s;};
function relative(rel,folder,ext){
 if(typeof rel!=='string'||rel.length>200||sensitivePath(rel)||!rel.startsWith(folder+'/')||!ext.test(rel)||rel.split('/').some(p=>!/^[-A-Za-z0-9_][-.A-Za-z0-9_]*$/.test(p)||p==='.'||p==='..')||/\.data\.json$/i.test(rel))throw Error('Invalid authoring path');
 return rel;
}
const scriptRel=rel=>relative(rel,'scripts',/\.(sql|json)$/i);
const suiteRel=rel=>relative(rel,'suites',/\.ya?ml$/i);
function safeFile(root,rel,create=false){
 let parent=root; const parts=rel.split('/');
 for(const seg of parts.slice(0,-1)){
   parent=path.join(parent,seg);
   if(!fs.existsSync(parent)){if(!create)throw Error('Missing authoring directory');fs.mkdirSync(parent,{mode:0o700});}
   if(!fs.lstatSync(parent).isDirectory()||fs.realpathSync(parent)!==parent)throw Error('Unsafe authoring directory');
 }
 const target=path.join(parent,parts.at(-1));
 try{
  const st=fs.lstatSync(target);if(!st.isFile()||st.nlink!==1||fs.realpathSync(target)!==target||st.size>MAX_BYTES)throw Error('Unsafe authoring file');
 }catch(e){if(e.code!=='ENOENT')throw e;}
 return target;
}
function validateScript(rel,content){
 scriptRel(rel);checkText(content);
 if(rel.endsWith('.sql')){
  const statements=splitSQL(content);
  if(!statements.length||statements.length>1000)throw Error('Invalid statement count');
  timeout(content);
  return {valid:true,kind:'sql',statementCount:statements.length,requiresWritePermission:statements.some(sql=>!canRead(sql)),note:'Static validation only. No database connection or execution.'};
 }
 let doc;try{doc=JSON.parse(content);}catch{throw Error('Invalid comparison JSON');}
 if(!doc||!Array.isArray(doc.test_cases)||!doc.test_cases.length||doc.test_cases.length>500)throw Error('test_cases array required');
 let count=0,requiresWritePermission=false;
 for(const item of doc.test_cases){
  const q=item?.validation_query;
  if(!q||typeof q!=='object'||Array.isArray(q)||Object.keys(q).length<2||Object.keys(q).length>20)throw Error('At least two comparison queries required');
  for(const [alias,sql] of Object.entries(q)){
   if(!/^[\w.-]+$/.test(alias)||typeof sql!=='string'||splitSQL(sql).length!==1)throw Error('Single SQL statement required per comparison alias');
   requiresWritePermission ||= !canRead(sql);count++;
  }
 }
 return {valid:true,kind:'comparison',caseCount:doc.test_cases.length,statementCount:count,requiresWritePermission,note:'Static validation only. No database connection or execution.'};
}
function validateSuite(root,rel,content){
 suiteRel(rel);checkText(content);
 let doc;try{doc=YAML.parse(content,{maxAliasCount:0});}catch{throw Error('Invalid suite YAML');}
 if(!doc||typeof doc.name!=='string'||!doc.name.trim()||!Array.isArray(doc.scripts)||!doc.scripts.length||doc.scripts.length>1000)throw Error('name and scripts array required');
 let enabled=0;const seen=new Set();
 for(const raw of doc.scripts){
  const s=typeof raw==='string'?{path:raw}:raw;if(!s||typeof s.path!=='string')throw Error('Invalid suite script');
  const rel=scriptRel(s.path.startsWith('scripts/')?s.path:'scripts/'+s.path);
  if(seen.has(rel))throw Error('Duplicate suite script');seen.add(rel);
  const f=safeFile(root,rel);if(!fs.existsSync(f))throw Error('Referenced script is missing');
  if(s.db!==undefined&&(typeof s.db!=='string'||!/^[-\w.]+$/.test(s.db)))throw Error('Invalid connection alias');
  if(s.expectedRows!==undefined&&(!Number.isInteger(s.expectedRows)||s.expectedRows<0))throw Error('Invalid expectedRows');
  if(s.timeoutMs!==undefined)timeout('',s.timeoutMs);
  if(s.data!==undefined){
   if(typeof s.data!=='string'||!s.data.startsWith('scripts/')||!s.data.split('/').every(p=>/^[-A-Za-z0-9_][-.A-Za-z0-9_]*$/.test(p))||!/\.(json|csv)$/i.test(s.data))throw Error('Invalid dataset path');
   if(!fs.existsSync(safeFile(root,s.data)))throw Error('Referenced dataset is missing');
  }
  if(s.binding!==undefined){
   binding(s.binding);
   if(!/\.sql$/i.test(rel))throw Error('Binding requires an SQL script');
   const paired=['json','csv'].some(ext=>fs.existsSync(safeFile(root,rel.replace(/\.sql$/i,'.data.'+ext))));
   if(!s.data&&!paired)throw Error('Binding requires a declared or paired dataset');
  }
  if(!s.disabled)enabled++;
 }
 return {valid:true,scriptCount:seen.size,enabledCount:enabled,note:'Static validation only. No connection configuration or dataset contents read.'};
}
function write(root,rel,content,replace){
 const target=safeFile(root,rel,true);
 const exists=fs.existsSync(target);
 if(exists&&replace!==true)throw Error('Target exists; explicitly set overwrite=true to replace it');
 if(!exists){fs.writeFileSync(target,content,{flag:'wx',mode:0o600});}
 else{
  const temp=path.join(path.dirname(target),'.synora-write-'+crypto.randomUUID());
  try{fs.writeFileSync(temp,content,{flag:'wx',mode:0o600});safeFile(root,rel);fs.renameSync(temp,target);}finally{fs.rmSync(temp,{force:true});}
 }
 return {path:rel,created:!exists,overwritten:exists};
}
function listAssets(root){
 const out=[];
 function walk(folder,kind,ext,depth=0){
  if(out.length>=1000||depth>10)return;
  const base=path.join(root,folder);if(!fs.existsSync(base))return;
  if(!fs.lstatSync(base).isDirectory()||fs.realpathSync(base)!==base)throw Error('Unsafe authoring directory');
  for(const d of fs.readdirSync(base,{withFileTypes:true})){
   if(out.length>=1000)break;
   if(!/^[-A-Za-z0-9_][-.A-Za-z0-9_]*$/.test(d.name))continue;
   const rel=folder+'/'+d.name;
   if(sensitivePath(rel))continue;
   if(d.isDirectory())walk(rel,kind,ext,depth+1);
   else if(d.isFile()&&ext.test(d.name)&&!/(?:\.data|\.local|\.private|\.secret|\.credentials)\.(?:json|ya?ml|sql)$/i.test(d.name)){
    try{safeFile(root,rel);out.push({path:rel,kind:kind==='suite'?kind:rel.endsWith('.sql')?'sql':'comparison'});}catch{}
   }
  }
 }
 walk('scripts','script',/\.(sql|json)$/i);walk('suites','suite',/\.ya?ml$/i);
 return {assets:out,truncated:out.length>=1000,scope:'Filenames only; SQL, data, connection configuration and run history never read.'};
}
export function createTools({projectRoot}){
 const root=fs.realpathSync(projectRoot);
 if(!fs.statSync(root).isDirectory())throw Error('Project must be a directory');
 return [
  {name:'db_list_assets',description:'List scoped script and suite filenames. No database or credential access.',inputSchema:schema({},[]),handler:()=>listAssets(root)},
  {name:'db_validate_script',description:'Statically validate supplied SQL or comparison JSON. Never connects to database.',inputSchema:schema({path:scriptPath,content:text},['path','content']),handler:a=>validateScript(a.path,a.content)},
  {name:'db_write_script',description:'Write statically validated SQL or comparison JSON under scripts/. Explicit overwrite is required. Does not execute SQL.',inputSchema:schema({path:scriptPath,content:text,overwrite},['path','content']),handler:a=>{const result=validateScript(a.path,a.content);return {...write(root,a.path,a.content,a.overwrite),...result};}},
  {name:'db_validate_suite',description:'Validate supplied suite YAML and scoped script/dataset references, without reading datasets or executing.',inputSchema:schema({path:suitePath,content:text},['path','content']),handler:a=>validateSuite(root,a.path,a.content)},
  {name:'db_write_suite',description:'Write a statically validated suite YAML under suites/. Explicit overwrite required. Does not execute.',inputSchema:schema({path:suitePath,content:text,overwrite},['path','content']),handler:a=>{const result=validateSuite(root,a.path,a.content);return {...write(root,a.path,a.content,a.overwrite),...result};}}
 ];
}
