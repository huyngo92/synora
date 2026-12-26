import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import runner from '../src/runner/YamlRunner.js';
import suiteRunner from '../src/cli/suite.js';

const MAX_FILE = 1024 * 1024;
const string = {type:'string', minLength:1, maxLength:500};
const obj = (properties, required=Object.keys(properties)) => ({type:'object', properties, required, additionalProperties:false});
const filename = {type:'string', minLength:5, maxLength:180, description:'Relative to flows/, no traversal or hidden files; .yaml or .yml'};
const locatorKeys = ['id','text','label','placeholder','role','css','xpath'];
const locatorProps = Object.fromEntries([...locatorKeys,'name'].map(k=>[k,string]));
locatorProps.nth = {type:'integer',minimum:0,maximum:100};
const locator = {oneOf:[string,obj(locatorProps,[])]};
const locatorCommands = ['tapOn','doubleTapOn','clearText','hover','check','uncheck','waitForVisible','waitForHidden','assertVisible','assertNotVisible'];
const textCommands = ['inputText','assertText','assertTitle','assertUrl'];
const keys = ['Enter','Tab','Escape','Backspace','Delete','Up','Down','Left','Right','Home','End','PageUp','PageDown'];
const loadStates=['load','domcontentloaded','networkidle'];
const stepProps = Object.fromEntries([...locatorCommands.map(k=>[k,locator]),...textCommands.map(k=>[k,string]),['openLink',{...string,description:'Root-relative route, e.g. /search; no absolute URLs'}],['pressKey',{enum:keys}],['scroll',{enum:['up','down']}],['wait',{type:'integer',minimum:0,maximum:10000}],['waitForLoadState',{enum:loadStates}]]);
const stepSchema = {oneOf:Object.entries(stepProps).map(([k,v])=>obj({[k]:v}))};
const flowProps={name:string,steps:{type:'array',minItems:1,maxItems:200,items:stepSchema}};
const groupProps={name:string,flows:{type:'array',minItems:1,maxItems:100,uniqueItems:true,items:filename},parallel:{type:'integer',minimum:1,maximum:4}};
const suiteProps={name:string,browser:{enum:['chromium','firefox','webkit']},groups:{type:'array',minItems:1,maxItems:20,items:obj(groupProps,['name','flows'])}};
const writeProps={path:filename,overwrite:{type:'boolean',description:'Default false. To replace an existing file, true plus the exact SHA-256 from web_list_scripts.'},expectedSha256:{type:'string',pattern:'^[a-f0-9]{64}$'}};
function fail(msg){ throw new Error(msg); }
function exact(arg, allowed, required=allowed) {
  if (!arg || typeof arg !== 'object' || Array.isArray(arg)) fail('Expected object');
  for (const k of Object.keys(arg)) if (!allowed.includes(k)) fail('Unsupported field');
  for(const k of required) if(!Object.hasOwn(arg,k)) fail('Required field missing');
}
function bounded(v,min,max) {if(!Number.isInteger(v)||v<min||v>max) fail('Integer outside permitted range');return v;}
function plain(v) {
  if(typeof v!=='string'||!v.trim()||v.length>500||/[\u0000-\u001f\u007f]|\$\{/.test(v)) fail('Expected bounded single-line literal (no environment interpolation)');
  return v;
}
function label(v) {
  plain(v);
  if(/[#"']/.test(v)||v!==v.trim())fail('Use plain name without quotes or comments');
  return v;
}
function choose(v,options){if(!options.includes(v))fail('Unsupported option');return v;}
function quote(v){return '"'+v.replace(/\\/g,'\\\\').replace(/"/g,'\\"')+'"';}
function safeLocator(v) {
  if(typeof v==='string')return plain(v);
  exact(v,[...locatorKeys,'name','nth'],[]);
  const selected=locatorKeys.filter(k=>Object.hasOwn(v,k));
  if(selected.length!==1)fail('Provide exactly one locator strategy');
  const key=selected[0], result={[key]:plain(v[key])};
  // ID is interpolated into a quoted CSS attribute selector by the runner.
  if(key==='id'&&!/^[A-Za-z0-9_.:-]{1,100}$/.test(v.id))fail('Invalid id selector');
  if(Object.hasOwn(v,'name')){if(key!=='role')fail('name requires role');result.name=plain(v.name);}
  if(Object.hasOwn(v,'nth')){if(!['role','css','xpath'].includes(key))fail('nth requires role, css or xpath');result.nth=bounded(v.nth,0,100);}
  return result;
}
function route(v){
  plain(v);
  if(!/^\/(?!\/)[A-Za-z0-9_.~!$&'()*+,;=:@%/?#-]*$/.test(v) || /%(?:0[0-9a-f]|1[0-9a-f]|7f|2f|5c)/i.test(v))fail('Use a single-origin root-relative route');
  return '${config.baseUrl}'+v;
}
function cleanStep(step){
  exact(step,Object.keys(stepProps),[]);
  const entries=Object.entries(step);if(entries.length!==1)fail('Each step must contain one supported command');
  const [cmd,value]=entries[0];
  if(locatorCommands.includes(cmd))return {[cmd]:safeLocator(value)};
  if(textCommands.includes(cmd))return {[cmd]:plain(value)};
  if(cmd==='openLink')return {[cmd]:route(value)};
  if(cmd==='wait')return {[cmd]:bounded(value,0,10000)};
  if(cmd==='pressKey')return {[cmd]:choose(value,keys)};
  if(cmd==='scroll')return {[cmd]:choose(value,['up','down'])};
  if(cmd==='waitForLoadState')return {[cmd]:choose(value,loadStates)};
  fail('Unsupported command');
}
function renderFlow(arg){
  exact(arg,Object.keys(flowProps));const name=label(arg.name);
  if(!Array.isArray(arg.steps)||!arg.steps.length||arg.steps.length>200)fail('Expected 1–200 steps');
  const steps=arg.steps.map(cleanStep);
  if(!steps.some(s=>Object.keys(s)[0].startsWith('assert')))fail('At least one assertion is required');
  const parts=['appId: browser','name: '+quote(name),'config:','  baseUrl: "${BASE_URL}"','---'];
  for(const step of steps){
    const [k,v]=Object.entries(step)[0];
    if(typeof v==='object'){parts.push('- '+k+':');for(const [lk,lv] of Object.entries(v))parts.push('    '+lk+': '+(typeof lv==='number'?lv:quote(lv)));}
    else parts.push('- '+k+': '+(typeof v==='number'?v:quote(v)));
  }
  const yaml=parts.join('\n')+'\n';
  const parsed=runner.parseYamlText(yaml);
  try{assert.deepEqual(parsed,{frontMatter:{appId:'browser',name,config:{baseUrl:'${BASE_URL}'}},steps});}catch{fail('Generated YAML did not round-trip through Web runner');}
  return {yaml,stepCount:steps.length,assertionCount:steps.filter(s=>Object.keys(s)[0].startsWith('assert')).length};
}
function fileRel(v,kind){
  if(typeof v!=='string'||v.length>180||!v.split('/').every(s=>/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,79}$/.test(s)&&!s.startsWith('_run_')&&!/\.local(?:\.|$)/i.test(s))||!/\.(yml|yaml)$/i.test(v))fail('Invalid relative script path');
  if(kind==='suite'&&!v.startsWith('suites/'))fail('Suite must be under flows/suites/');
  if(kind==='flow'&&/^suites\//i.test(v))fail('Flow must not be under flows/suites/');
  return v;
}
function checkDir(dir){
  const st=fs.lstatSync(dir);
  if(!st.isDirectory()||st.isSymbolicLink()||fs.realpathSync(dir)!==dir)fail('Unsafe directory');
}
function exists(p){try{return fs.lstatSync(p);}catch(e){if(e.code==='ENOENT')return null;throw e;}}
function checkedFile(p){
  const st=fs.lstatSync(p);
  if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>MAX_FILE||fs.realpathSync(p)!==p)fail('Unsafe or oversized file');
  return st;
}
function readHash(p){
  const before=checkedFile(p);const fd=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{const st=fs.fstatSync(fd);if(st.dev!==before.dev||st.ino!==before.ino||st.nlink!==1||st.size>MAX_FILE)fail('File changed');
    const data=fs.readFileSync(fd);if(data.length>MAX_FILE)fail('Oversized file');return crypto.createHash('sha256').update(data).digest('hex');
  }finally{fs.closeSync(fd);}
}
function resolveFile(root,rel,kind,create=false){
  fileRel(rel,kind);checkDir(root);
  let current=root;
  for(const name of ['flows',...rel.split('/').slice(0,-1)]){
    current=path.join(current,name);
    if(!exists(current)){if(!create)fail('Script directory not found');fs.mkdirSync(current,{mode:0o700});}
    checkDir(current);
  }
  return path.join(current,rel.split('/').at(-1));
}
function renderSuite(root,arg,targetRel){
  exact(arg,Object.keys(suiteProps),['name','groups']);const name=label(arg.name),browser=choose(arg.browser??'chromium',['chromium','firefox','webkit']);
  if(!Array.isArray(arg.groups)||!arg.groups.length||arg.groups.length>20)fail('Expected 1–20 groups');
  const parts=['name: '+name,'config:','  browser: '+browser,'groups:'];
  const groupNames=new Set();const expected=[];
  for(const g of arg.groups){
    exact(g,Object.keys(groupProps),['name','flows']);const groupName=label(g.name);if(groupNames.has(groupName))fail('Duplicate group name');groupNames.add(groupName);
    const parallel=bounded(g.parallel??1,1,4);
    if(!Array.isArray(g.flows)||!g.flows.length||g.flows.length>100||new Set(g.flows).size!==g.flows.length)fail('Expected 1–100 unique flow paths');
    const flows=g.flows.map(p=>{const abs=resolveFile(root,p,'flow');checkedFile(abs);return path.posix.relative(path.posix.dirname(targetRel),p);});
    parts.push('  - name: '+groupName,'    parallel: '+parallel,'    flows:',...flows.map(f=>'      - '+f));
    expected.push({name:groupName,parallel,dependsOn:null,flows});
  }
  const yaml=parts.join('\n')+'\n';
  try{assert.deepEqual(suiteRunner.parseSuiteText(yaml),{name,config:{browser},data:null,groups:expected});}catch{fail('Generated suite did not round-trip through Web runner');}
  return {yaml,groupCount:expected.length,flowCount:expected.reduce((n,g)=>n+g.flows.length,0)};
}
function write(root,kind,rel,result,options){
  const file=resolveFile(root,rel,kind,true);const existing=exists(file);
  if(typeof options.overwrite!=='undefined'&&typeof options.overwrite!=='boolean')fail('overwrite must be boolean');
  if(existing){
    if(options.overwrite!==true||typeof options.expectedSha256!=='string'||options.expectedSha256!==readHash(file))fail('Existing script: explicit overwrite and matching SHA-256 required');
  }else if(options.overwrite||Object.hasOwn(options,'expectedSha256'))fail('Overwrite requested but file is absent');
  const dir=path.dirname(file);const temp=path.join(dir,'.mcp-'+crypto.randomUUID()+'.tmp');
  const data=Buffer.from(result.yaml);
  try{
    fs.writeFileSync(temp,data,{flag:'wx',mode:0o600});
    checkDir(dir);
    if(existing){
      const now=checkedFile(file);
      if(now.ino!==existing.ino||now.dev!==existing.dev||readHash(file)!==options.expectedSha256)fail('Existing script changed');
      fs.renameSync(temp,file);
    }else{fs.linkSync(temp,file);fs.unlinkSync(temp);}
  }finally{if(exists(temp))fs.unlinkSync(temp);}
  const {yaml,...summary}=result;return {path:'flows/'+rel,sha256:crypto.createHash('sha256').update(data).digest('hex'),...summary,executed:false};
}
function list(root){
  const result=[];let examined=0;let truncated=false;checkDir(root);
  const flows=path.join(root,'flows');if(!exists(flows))return {scripts:[],truncated:false};
  checkDir(flows);
  const walk=(dir,depth)=>{
    if(depth>12){truncated=true;return;}
    for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
      if(++examined>2000||result.length>=300){truncated=true;return;}
      const p=path.join(dir,entry.name);const rel=path.relative(flows,p).split(path.sep).join('/');
      if(!/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,79}$/.test(entry.name)||entry.name.startsWith('_run_')||/\.local(?:\.|$)/i.test(entry.name)||entry.isSymbolicLink())continue;
      if(entry.isDirectory()){checkDir(p);walk(p,depth+1);continue;}
      if(!entry.isFile()||!/\.(yaml|yml)$/i.test(rel))continue;
      const type=rel.startsWith('suites/')?'suite':'flow';
      try{fileRel(rel,type);const sha256=readHash(p);result.push({path:rel,type,sha256});}catch{/* unsafe file excluded */}
    }
  };
  walk(flows,0);return {scripts:result.sort((a,b)=>a.path.localeCompare(b.path)),truncated};
}
export function createTools({projectRoot}){
  if(typeof projectRoot!=='string'||!projectRoot)fail('Explicit projectRoot required');
  const root=path.resolve(projectRoot);checkDir(root);
  const descriptor=(name,description,inputSchema,handler)=>({name,description,inputSchema,handler});
  const flowWriteSchema=obj({...flowProps,...writeProps},['name','steps','path']);
  const suiteWriteSchema=obj({...suiteProps,...writeProps},['name','groups','path']);
  const suiteValidateSchema=obj({...suiteProps,path:filename},['name','groups','path']);
  const flowInput=a=>({name:a.name,steps:a.steps});
  const suiteInput=a=>({name:a.name,groups:a.groups,...(Object.hasOwn(a,'browser')?{browser:a.browser}:{})});
  return [
    descriptor('web_list_scripts','List relative Web flow/suite paths and SHA-256 only. No existing YAML, credentials or logs are returned.',obj({},[]),a=>{exact(a,[],[]);return list(root);}),
    descriptor('web_validate_flow','Validate and preview a declarative Web flow without browser launch. Supply synthetic inputs only. Requires an assertion and owner-provided BASE_URL at manual execution.',obj(flowProps),a=>renderFlow(a)),
    descriptor('web_write_flow','Write a validated flow to flows/. No execution; overwrite requires explicit true and matching SHA-256.',flowWriteSchema,a=>{exact(a,Object.keys(flowWriteSchema.properties),flowWriteSchema.required);fileRel(a.path,'flow');return write(root,'flow',a.path,renderFlow(flowInput(a)),a);}),
    descriptor('web_validate_suite','Validate and preview a suite referencing existing flow filenames. No flow execution or contents read.',suiteValidateSchema,a=>{exact(a,Object.keys(suiteValidateSchema.properties),suiteValidateSchema.required);fileRel(a.path,'suite');return renderSuite(root,suiteInput(a),a.path);}),
    descriptor('web_write_suite','Write a validated suite under flows/suites/. No run; overwrite requires explicit true and matching SHA-256.',suiteWriteSchema,a=>{exact(a,Object.keys(suiteWriteSchema.properties),suiteWriteSchema.required);fileRel(a.path,'suite');return write(root,'suite',a.path,renderSuite(root,suiteInput(a),a.path),a);}),
  ];
}

