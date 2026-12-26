import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {parseFlow,parseYaml}=require('../dist/src/schema/load.js');
const {suiteSchema}=require('../dist/src/schema/model.js');
const {validateManualMappings}=require('../dist/src/schema/manual.js');
const {validateDisplaySource}=require('../dist/tools/src/flow-source.js');
const limit=512000;
const part=/^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/;
const privatePart=/(?:^|[._-])(?:draft|local|private|secret[s]?|credential[s]?|token[s]?|password[s]?|backup|auth)(?:[._-]|$)/i;
const sha256=s=>createHash('sha256').update(s).digest('hex');
const ordinaryVar=/^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/;
const okPart=x=>part.test(x)&&!privatePart.test(x);
const badSource=/(?:\$\{SECRET:|otpauth:\/\/|-----BEGIN [A-Z ]*PRIVATE KEY-----|\bBearer\s+[^\s$]+|\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b|\b\d{7,}\b)/i;
function safeText(text){
 if(typeof text!=='string'||!text.trim()||Buffer.byteLength(text)>limit||badSource.test(text)||/(?:password|passwd|credential|secret|token|totp|otp|pin|username|login)\s*[:=]\s*[^\s$]/i.test(text))throw Error('YAML is too large or contains protected material');
}
function safeVars(values){
 if(values&&Object.entries(values).some(([key,value])=>privatePart.test(key)||/(?:password|passwd|secret|credential|token|totp|otp|pin|username|login)/i.test(key)||value!==''&&!ordinaryVar.test(value)))throw Error('Gateway accepts non-sensitive variable references only; configure data locally');
}
function artifactId(id,expected){
 if(typeof id!=='string'||id.length>240||id.includes('\\')||! /\.ya?ml$/.test(id))throw Error('Expected a relative YAML artifact path');
 const parts=id.split('/');
 if(!parts.every(okPart)||!['flows','suites'].includes(parts[0])||parts[0]=== 'flows'&&parts.length<2||parts[0]==='suites'&&parts.length<3||(expected&&parts[0]!==expected))throw Error('Artifact path outside public flows or environment suites');
 return parts;
}
function suiteDocument(text,id){
 let suite;try{const docs=parseYaml(text);if(docs.length!==1)throw Error();suite=suiteSchema.parse(docs[0]);}catch{throw Error('Invalid suite YAML or schema');}
 const parts=artifactId(id,'suites');
 if(suite.config.account||suite.lifecycle?.authProfile)throw Error('Account/authentication profiles must not be authored by gateway');
 if(suite.config.environment!==parts[1])throw Error('Suite environment must match folder');
 if(new Set(suite.config.devices).size!==suite.config.devices.length)throw Error('Duplicate device profile');
 if(suite.config.datasets&&new Set(suite.config.datasets).size!==suite.config.datasets.length)throw Error('Duplicate dataset');
 if(suite.config.datasets&&[suite.config.dataset,...suite.groups.flatMap(g=>g.flows.map(f=>f.dataset))].some(v=>v&&!suite.config.datasets.includes(v)))throw Error('Dataset outside suite selection');
 for(const item of suite.groups.flatMap(g=>g.flows))safeVars(item.data);
 return suite;
}
function flowDocument(text,id){
 safeText(text);
 let flow;try{flow=parseFlow(text);}catch{throw Error('Invalid flow YAML or schema');}
 validateDisplaySource(text,flow);
 safeVars(flow.header.data);
 if(flow.header.appId)throw Error('Keep app identifiers in local profiles');
 for(const step of flow.steps){
  if('runScript'in step)throw Error('Project plugins are unavailable in offline AI authoring');
  if('runFlow'in step)safeVars(step.runFlow.data);
  if('inputText'in step){
   const value=typeof step.inputText==='string'?step.inputText:step.inputText.text;
   if(!ordinaryVar.test(value))throw Error('Mobile text entry requires a non-sensitive variable reference');
  }
 }
 return flow;
}
function schemas(extra,required=[]){return {type:'object',properties:extra,required,additionalProperties:false};}
const artifact={type:'string',minLength:1,maxLength:240};
const yaml={type:'string',minLength:1,maxLength:limit};
export function createTools({projectRoot}){
 const root=fs.realpathSync(projectRoot);
 if(!fs.statSync(root).isDirectory())throw Error('Expected project directory');
 function verifyDir(parts,create=false){
  let cur=root;
  for(const segment of parts){
   cur=path.join(cur,segment);
   if(!fs.existsSync(cur)){
    if(!create)throw Error('Artifact directory missing');
    try{fs.mkdirSync(cur,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}
   }
   const st=fs.lstatSync(cur);
   if(!st.isDirectory()||st.isSymbolicLink()||fs.realpathSync(cur)!==cur)throw Error('Unsafe artifact directory');
  }
  return cur;
 }
 function read(id){
  const parts=artifactId(id),dir=verifyDir(parts.slice(0,-1)),file=path.join(dir,parts.at(-1));
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try{
   const st=fs.fstatSync(fd);
   if(!st.isFile()||st.nlink!==1||st.size>limit)throw Error('Unsafe YAML artifact');
   const buf=Buffer.alloc(limit+1),n=fs.readSync(fd,buf,0,buf.length,null);
   const after=fs.fstatSync(fd),listed=fs.lstatSync(file);
   if(n>limit||n!==st.size||after.size!==st.size||after.mtimeMs!==st.mtimeMs||after.ctimeMs!==st.ctimeMs||listed.ino!==st.ino||listed.dev!==st.dev||listed.nlink!==1)throw Error('Artifact changed during read');
   return new TextDecoder('utf-8',{fatal:true}).decode(buf.subarray(0,n));
  }finally{fs.closeSync(fd);}
 }
 function resolveChild(parent,child,suite=false){
  if(typeof child!=='string'||child.includes('\\')||path.posix.isAbsolute(child)||child.split('/').some(x=>!okPart(x)))throw Error('Invalid flow reference');
  const target=suite?(child.startsWith('flows/')?child:null):path.posix.join(path.posix.dirname(parent),child);
  if(!target)throw Error('Suite must reference flows/ relative to project');
  artifactId(target,'flows');return target;
 }
 function validate(id,text){
  const parts=artifactId(id);safeText(text);
  // Offline traversal reads only permitted public YAML paths. It never returns YAML,
  // device profiles, data, environment variables or selector catalogs.
  let count=0;
  const inspectFlow=(flowId,source,stack=[])=>{
   if(stack.includes(flowId)||stack.length>12)throw Error('Flow cycle or nesting limit');
   const doc=flowDocument(source,flowId);
   count+=doc.steps.length;if(count>5000)throw Error('Expanded step limit exceeded');
   const ids=doc.steps.flatMap((step,i)=>{
    if(!('runFlow'in step))return [String(i+1)];
    const child=resolveChild(flowId,step.runFlow.file);
    return inspectFlow(child,child===id?text:read(child),[...stack,flowId]).ids.map(v=>(i+1)+'.'+v);
   });
   validateManualMappings(doc.header.manual,ids);
   return {doc,ids};
  };
  if(parts[0]==='flows'){
   const result=inspectFlow(id,text);
   return {kind:'flow',file:id,id:result.doc.header.id,steps:result.ids.length,sha256:sha256(text)};
  }
  const suite=suiteDocument(text,id),cases=suite.groups.flatMap(g=>g.flows),caseKeys=new Set(),byCase=new Map(),rows=new Map();
  for(const c of cases){
   if(c.id&&caseKeys.has(c.id))throw Error('Duplicate explicit suite case ID');
   if(c.id)caseKeys.add(c.id);
   const ref=resolveChild(id,c.file,true);
   const {doc}=inspectFlow(ref,read(ref));
   if(suite.manualPlan){
    const manual=doc.header.manual,plan=suite.manualPlan;
    if(!manual||manual.workbook!==plan.workbook||manual.sheet!==plan.sheet)throw Error('Manual suite references must match source workbook and sheet');
    const previous=byCase.get(manual.caseNo),trace=x=>JSON.stringify([x.row,x.sourceId,x.funcId,x.title,x.precondition,x.steps,x.expected]);
    if(previous&&trace(previous)!==trace(manual)||rows.has(manual.row)&&rows.get(manual.row)!==manual.caseNo)throw Error('Conflicting manual case references');
    byCase.set(manual.caseNo,manual);rows.set(manual.row,manual.caseNo);
   }
  }
  if(suite.manualPlan){
   const plan=suite.manualPlan;
   if(plan.excluded.some(x=>byCase.has(x.caseNo)||rows.has(x.row))||byCase.size+plan.excluded.length!==plan.sourceCaseCount)throw Error('Manual suite scope must account for source cases');
  }
  if(suite.lifecycle)for(const hook of [suite.lifecycle.setup,suite.lifecycle.teardown]){const ref=resolveChild(id,hook.file,true);inspectFlow(ref,read(ref));}
  // Workbook contents must still be reviewed manually.
  return {kind:'suite',file:id,cases:cases.length,devices:suite.config.devices.length,expandedSteps:count,sha256:sha256(text),manualWorkbookRequiresHumanReview:!!suite.manualPlan};
 }
 function list(){
  let visited=0;const out=[];
  function walk(parts){
   if(++visited>2000||out.length>=500||parts.length>12)return;
   let dir;try{dir=verifyDir(parts);}catch{return;}
   for(const entry of fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
    if(out.length>=500)break;
    if(!okPart(entry.name)||entry.isSymbolicLink())continue;
    const p=[...parts,entry.name],id=p.join('/');
    if(entry.isDirectory()){walk(p);continue;}
    if(!entry.isFile()||! /\.ya?ml$/.test(entry.name))continue;
    try{artifactId(id);const st=fs.lstatSync(path.join(dir,entry.name));if(st.nlink===1&&st.size<=limit)out.push({file:id,kind:p[0]==='flows'?'flow':'suite'});}catch{}
   }
  }
  walk(['flows']);walk(['suites']);return {artifacts:out,truncated:out.length>=500||visited>2000};
 }
 function save({file,yaml:source,overwrite=false,expectedSha256}){
  const summary=validate(file,source),parts=artifactId(file),dir=verifyDir(parts.slice(0,-1),true),target=path.join(dir,parts.at(-1));
  // A new file uses an exclusive link. Overwrite requires explicit approval of the
  // exact existing bytes; no hidden or symlink files, no replacement on mismatch.
  let existing;
  try{existing=fs.lstatSync(target);}catch(e){if(e.code!=='ENOENT')throw e;}
  if(existing){
   if(overwrite!==true||typeof expectedSha256!=='string'||! /^[a-f0-9]{64}$/.test(expectedSha256))throw Error('Existing artifact requires overwrite:true and its exact SHA-256');
   if(!existing.isFile()||existing.nlink!==1||sha256(read(file))!==expectedSha256)throw Error('Artifact changed or is unsafe');
  }else if(overwrite||expectedSha256)throw Error('No existing artifact to overwrite');
  const temp=path.join(dir,'.synora-author-'+randomUUID());
  try{
   fs.writeFileSync(temp,source,{mode:0o600,flag:'wx'});
   verifyDir(parts.slice(0,-1));
   if(existing){
    if(sha256(read(file))!==expectedSha256)throw Error('Artifact changed during save');
    fs.renameSync(temp,target);
   }else fs.linkSync(temp,target);
  }finally{try{fs.unlinkSync(temp);}catch(e){if(e.code!=='ENOENT')throw e;}}
  return {...summary,saved:true,overwritten:!!existing};
 }
 return [
  {name:'mobile_list_artifacts',description:'List public Mobile flow and environment-suite YAML filenames only. No device or credential information.',inputSchema:schemas({}),handler:()=>list()},
  {name:'mobile_validate_yaml',description:'Validate proposed Mobile flow or suite YAML and bounded nested references offline. No runner, device or data access.',inputSchema:schemas({file:artifact,yaml},['file','yaml']),handler:({file,yaml})=>validate(file,yaml)},
  {name:'mobile_describe_artifact',description:'Validate an existing public Mobile YAML and return counts and exact SHA-256; never disclose source/configs.',inputSchema:schemas({file:artifact},['file']),handler:({file})=>validate(file,read(file))},
  {name:'mobile_save_yaml',description:'Write an offline-validated Mobile YAML to flows/ or suites/<environment>/; existing files require explicit overwrite and exact SHA-256.',inputSchema:schemas({file:artifact,yaml,overwrite:{type:'boolean'},expectedSha256:{type:'string',pattern:'^[a-f0-9]{64}$'}},['file','yaml']),handler:save}
 ];
}
