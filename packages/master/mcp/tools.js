/** MCP authoring helpers. These tools perform local static analysis only. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import yaml from 'js-yaml';
import template from '../dist/template.js';

const limit=256*1024;
const allowed=new Set(['api','web','database','mobile','http','wait','set']);
const reserved=new Set(['__proto__','prototype','constructor']);
const filename=/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,110}\.ya?ml$/i;
const stepid=/^[A-Za-z0-9_-]{1,100}$/;
const plain=v=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.getPrototypeOf(v)===Object.prototype;
const own=(v,k)=>Object.hasOwn(v,k);
const hash=text=>crypto.createHash('sha256').update(text).digest('hex');
const schema=(properties,required=[])=>({type:'object',properties,required,additionalProperties:false});
const nameSpec={type:'string',pattern:filename.source,description:'Exact YAML filename in project scenarios/; no subdirectories'};
const textSpec={type:'string',minLength:1,maxLength:limit,description:'Complete workflow YAML; use placeholders instead of credentials'};
function checkedTree(v){
 const seen=new WeakSet();let n=0;
 function walk(value,depth){
  if(++n>50000||depth>35)throw Error('Workflow structure exceeds safety limit');
  if(value&&typeof value==='object'){
   if(seen.has(value))throw Error('YAML aliases and repeated references are unsupported');
   seen.add(value);
   if(!Array.isArray(value)&&!plain(value))throw Error('Only simple YAML objects and arrays are supported');
   for(const [k,x] of Object.entries(value)){if(reserved.has(k.toLowerCase()))throw Error('Reserved key');walk(x,depth+1);}
  }
 }
 walk(v,0);
}
function checkedText(t){
 if(typeof t!=='string'||!t.trim()||Buffer.byteLength(t)>limit)throw Error('Workflow YAML must be nonempty and at most 256 KiB');
 return t;
}
function containsSensitiveLiteral(v){
 // Prevent reading or storing obvious credential literals. Placeholder refs remain useful.
 if(Array.isArray(v))return v.some(containsSensitiveLiteral);
 if(!plain(v))return false;
 for(const [k,x] of Object.entries(v)){
  if(/(?:pass(?:word|phrase)?|secret|token|authorization|cookie|private[_-]?key|api[_-]?key|totp|otp|pin)$/i.test(k)&&typeof x==='string'&&x.trim()&&!/^\s*\$\{[^{}]+\}\s*$/.test(x))return true;
  if(containsSensitiveLiteral(x))return true;
 }
 return false;
}
function analyze(text){
 let data;
 try{data=yaml.load(checkedText(text),{schema:yaml.CORE_SCHEMA});checkedTree(data);}
 catch(e){return {valid:false,errors:['Invalid or unsafe workflow YAML'],warnings:[],steps:[],dataEdges:[]};}
 const errors=[],warnings=[],steps=[],dataEdges=[];
 if(!plain(data)||typeof data.name!=='string'||!data.name.trim())errors.push('Workflow name is required');
 if(!Array.isArray(data?.steps)||!data.steps.length||data.steps.length>500){errors.push('Expected 1–500 workflow steps');return {valid:false,errors,warnings,steps,dataEdges};}
 if(data.webhook!==undefined)errors.push('Webhooks cannot be authored by MCP');
 if(data.vars!==undefined&&!plain(data.vars))errors.push('vars must be an object');
 if(containsSensitiveLiteral(data))errors.push('Literal credential-like fields are not allowed; use project-managed credentials or placeholders');
 const ids=new Set(),produced=new Map(Object.keys(plain(data.vars)?data.vars:{}).map(k=>[k,'init'])),outputsById=new Map();
 const keys={api:['collection','collectionId'],web:['suite','suiteId','flow'],database:['suite','suiteId'],mobile:['suite','flow'],http:['url']};
 for(const [i,s] of data.steps.entries()){
  if(!plain(s)){errors.push('Step '+(i+1)+' must be an object');continue;}
  const id=s.id;
  if(typeof id!=='string'||!stepid.test(id)||reserved.has(id.toLowerCase())||ids.has(id)){errors.push('Step '+(i+1)+' requires a unique safe id');continue;}
  if(own(s,'provider')){errors.push('Named providers require the trusted programmatic API');continue;}
  if(!allowed.has(s.tool)){errors.push('Step '+id+': unsupported tool');continue;}
  if(s.with!==undefined&&!plain(s.with)){errors.push('Step '+id+': with must be an object');continue;}
  if(s.outputs!==undefined&&!plain(s.outputs)){errors.push('Step '+id+': outputs must be an object');continue;}
  if(s.when!==undefined&&typeof s.when!=='string')errors.push('Step '+id+': when must be a string');
  if(keys[s.tool]&&!keys[s.tool].some(k=>typeof s.with?.[k]==='string'&&s.with[k].trim()))errors.push('Step '+id+': required tool target is missing');
  if(s.tool==='http'&&typeof s.with?.url==='string'&&!s.with.url.includes('${')) {
   try{const u=new URL(s.with.url);if(!['http:','https:'].includes(u.protocol)||u.username||u.password)throw Error();warnings.push('Step '+id+': HTTP origin must be authorized in runtime manifest');}
   catch{errors.push('Step '+id+': invalid HTTP URL');}
  }
  const refs=template.collectRefs([s.with??{},s.when??'']),inputs=[];
  for(const ref of refs){
   const parts=ref.split('.');let from='?';
   if(ref.startsWith('steps.')){from=parts[1];if(!ids.has(from)){errors.push('Step '+id+' refers to a future or missing step');from='?';}else if(parts[2]&&!outputsById.get(from)?.includes(parts[2].split('[')[0]))warnings.push('Step '+id+' references an undeclared output');}
   else if(ref.startsWith('vars.')){from=produced.get(parts[1].split('[')[0])??'?';if(from==='?')warnings.push('Step '+id+' has an unresolved variable reference');}
   inputs.push({ref,from});if(from!=='?'&&from!=='init')dataEdges.push({from,to:id,key:ref});
  }
  const out=[...new Set([...Object.keys(s.outputs??{}),...(s.tool==='set'?Object.keys(plain(s.with?.vars)?s.with.vars:s.with??{}):[])])];
  const enabled=s.enabled!==false&&data.tools?.[s.tool]!==false;
  for(const k of out)if(enabled||!produced.has(k))produced.set(k,id);
  ids.add(id);outputsById.set(id,out);steps.push({id,tool:s.tool,index:i,enabled,inputs,outputs:out});
 }
 return {valid:!errors.length,errors,warnings:[...new Set(warnings)],steps,dataEdges};
}
function namespace(root){
 if(typeof root!=='string')throw Error('Project root required');
 const p=fs.realpathSync(root);if(!fs.statSync(p).isDirectory())throw Error('Invalid project root');
 const folder=path.join(p,'scenarios');
 function directory(create=false){
  if(!fs.existsSync(folder)){
   if(!create)return null;
   fs.mkdirSync(folder,{mode:0o700});
  }
  const st=fs.lstatSync(folder);if(!st.isDirectory()||fs.realpathSync(folder)!==folder)throw Error('Unsafe scenarios directory');
  return folder;
 }
 function target(name,create=false){
  if(typeof name!=='string'||!filename.test(name))throw Error('Invalid workflow filename');
  const dir=directory(create);if(!dir)throw Error('Scenarios directory not found');
  return path.join(dir,name);
 }
 function read(name){
  const f=target(name);const fd=fs.openSync(f,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{const s=fs.fstatSync(fd);if(!s.isFile()||s.nlink!==1||s.size>limit||fs.realpathSync(f)!==f)throw Error('Unsafe workflow file');return fs.readFileSync(fd,'utf8');}finally{fs.closeSync(fd);}
 }
 function write(name,text,overwrite=false,expectedSha256){
  // Validate before creating directory or file. Use exclusive lock per target.
  const plan=analyze(text);if(!plan.valid)return {saved:false,...plan};
  const f=target(name,true),lock=f+'.mcp.lock';const fd=fs.openSync(lock,fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_WRONLY,0o600);
  const tmp=path.join(folder,'.mcp-'+crypto.randomUUID());
  try{
   let exists=false;try{fs.lstatSync(f);exists=true;}catch(e){if(e.code!=='ENOENT')throw e;}
   if(exists){
    if(overwrite!==true||typeof expectedSha256!=='string')throw Error('Existing workflow requires overwrite=true and expectedSha256');
    if(hash(read(name))!==expectedSha256)throw Error('Workflow changed; read it again before overwriting');
   }else if(overwrite)throw Error('Cannot overwrite a missing workflow');
   fs.writeFileSync(tmp,text,{encoding:'utf8',mode:0o600,flag:'wx'});
   if(exists){
    // Revalidate immediately before replacement under cooperative lock.
    if(hash(read(name))!==expectedSha256)throw Error('Workflow changed before save');
    fs.renameSync(tmp,f);
   }else{
    fs.linkSync(tmp,f);fs.unlinkSync(tmp);
   }
   return {saved:true,file:name,sha256:hash(text),steps:plan.steps.length};
  }finally{try{fs.unlinkSync(tmp);}catch{}fs.closeSync(fd);fs.unlinkSync(lock);}
 }
 return {directory,read,write};
}
export function createTools({projectRoot}={}){
 const n=namespace(projectRoot);
 return [
  {name:'master_list_workflows',readOnly:true,description:'List local Master scenario filenames and static validation status. Does not read configs, reports or execute tests.',inputSchema:schema({}),handler(){
   const dir=n.directory();if(!dir)return {workflows:[]};
   const workflows=fs.readdirSync(dir).filter(f=>filename.test(f)).sort().slice(0,500).flatMap(file=>{
    try{const text=n.read(file),p=analyze(text);return [{file,sha256:hash(text),valid:p.valid,steps:p.steps.length}];}catch{return [];}
   });return {workflows};
  }},
  {name:'master_read_workflow',readOnly:true,description:'Inspect static normalized workflow steps and dependencies plus file hash. No raw YAML, comments or variable values are returned.',inputSchema:schema({file:nameSpec},['file']),handler({file}){
   const text=n.read(file),p=analyze(text);
   const indexes=new Map(p.steps.map(s=>[s.id,s.index+1]));
   return {file,sha256:hash(text),valid:p.valid,errorCount:p.errors.length,warningCount:p.warnings.length,
    steps:p.steps.map(s=>({index:s.index+1,tool:s.tool,enabled:s.enabled,inputCount:s.inputs.length,outputCount:s.outputs.length})),
    dataEdges:p.dataEdges.map(e=>({from:indexes.get(e.from),to:indexes.get(e.to)}))};
  }},
  {name:'master_validate_workflow',readOnly:true,description:'Statically validate provided YAML and return structural issues, without creating files or running tests.',inputSchema:schema({text:textSpec},['text']),handler({text}){return analyze(text);}},
  {name:'master_plan_workflow',readOnly:true,description:'Build ordered dependency plan for proposed workflow YAML. No adapter, shell, schedule or network execution.',inputSchema:schema({text:textSpec},['text']),handler({text}){return analyze(text);}},
  {name:'master_save_workflow',readOnly:false,description:'Explicitly save validated scenario YAML in project scenarios/. Existing files require overwrite=true and matching SHA256 from master_read_workflow.',inputSchema:schema({file:nameSpec,text:textSpec,overwrite:{type:'boolean',default:false},expectedSha256:{type:'string',pattern:'^[0-9a-f]{64}$'}},['file','text']),handler({file,text,overwrite=false,expectedSha256}){return n.write(file,text,overwrite,expectedSha256);}}
 ];
}
