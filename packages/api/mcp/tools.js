import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import Model from '../src/model.js';

const MAX=64*1024, reserved=new Set(['environments','node_modules','test-results','collection.bru','folder.bru','bruno.json','package.json','package-lock.json']);
const vars=/^\{\{[A-Za-z_][A-Za-z0-9_.-]{0,63}\}\}$/;
const variableName=/^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;
const METHODS=['GET','POST','PUT','PATCH','DELETE','HEAD','OPTIONS'];
const string=(maxLength=100)=>({type:'string',minLength:1,maxLength});
const object=(properties,required=[])=>({type:'object',properties,required,additionalProperties:false});
const requestSchema=object({name:string(),method:{type:'string',enum:METHODS},urlPath:string(500),baseUrlVariable:string(64),sequence:{type:'integer',minimum:1,maximum:10000},expectedStatus:{type:'integer',minimum:100,maximum:599},bearerVariable:string(64),jsonBody:{type:'object',description:'Optional JSON object. Use {{variable}} references for all string values; only numeric/boolean/null literals are accepted.'}},['name','method','urlPath','expectedStatus']);
const collectionId=string(500);
function fail(message){throw new Error(message)}
function strict(args,keys,required=[]){
  if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).some(k=>!keys.includes(k))||required.some(k=>!(k in args)))fail('Invalid tool arguments');
}
function title(value){if(typeof value!=='string'||!value.trim()||value.length>100||!/^[\p{L}\p{N}][\p{L}\p{N} ._()\-]{0,99}$/u.test(value)||/\d{6,}/.test(value))fail('Use a short static name without identifiers');return value}
function segment(value){
  if(typeof value!=='string'||! /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(value)||reserved.has(value.toLowerCase()))fail('Invalid project directory name');return value;
}
function relPath(value,request){
  if(typeof value!=='string'||value.length>400||value.includes('\\')||value.startsWith('/')||value.includes('//'))fail('Invalid relative path');
  const parts=value.split('/');if(parts.length>8)fail('Path nesting limit');
  if(request){const last=parts.pop();if(!last?.endsWith('.bru'))fail('Request path must end in .bru');if(reserved.has(last.toLowerCase()))fail('Reserved Bruno filename');parts.forEach(segment);segment(last.slice(0,-4));return [...parts,last]}
  return parts.map(segment);
}
function ensureDir(root,parts,create=true){
  let dir=root;for(const part of parts){dir=path.join(dir,part);if(!fs.existsSync(dir)){if(!create)fail('Directory not found');try{fs.mkdirSync(dir,{mode:0o700})}catch{fail('Directory unavailable or unsafe')}}
    try{Model.safe(root,dir,'dir')}catch{fail('Unsafe project directory')}
  }return dir;
}
function fileExists(file){try{fs.lstatSync(file);return true}catch(e){if(e.code==='ENOENT')return false;throw e}}
function writeFile(root,target,text,overwrite){
  if(Buffer.byteLength(text)>MAX)fail('Generated file exceeds the size limit');
  const dir=path.dirname(target);Model.safe(root,dir,'dir');
  const existing=fileExists(target);
  if(existing&&!overwrite)fail('File already exists; explicit overwrite=true required');
  if(existing){try{Model.safe(root,target)}catch{fail('Unsafe request file')}}
  const temp=path.join(dir,'.synora-'+randomUUID());
  try{
    fs.writeFileSync(temp,text,{flag:'wx',mode:0o600});
    if(existing){Model.safe(root,target);fs.renameSync(temp,target)}
    else{fs.linkSync(temp,target);fs.unlinkSync(temp)}
  }catch{fail('File write refused or target changed')}finally{if(fileExists(temp))fs.unlinkSync(temp)}
  return existing?'updated':'created';
}
function jsonBody(value,depth=0,state={nodes:0}){
  if(depth>8||++state.nodes>150)fail('JSON body is too complex');
  if(value===null||typeof value==='boolean')return value;
  if(typeof value==='number'){if(!Number.isFinite(value)||Math.abs(value)>=100000)fail('Use a variable reference for large or sensitive numeric values');return value}
  if(typeof value==='string'){if(!vars.test(value))fail('Use only variable references for JSON string values');return value}
  if(Array.isArray(value))return value.map(x=>jsonBody(x,depth+1,state));
  if(typeof value!=='object')fail('Invalid JSON body');
  const out=Object.create(null);for(const [k,v] of Object.entries(value)){
    if(!/^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/.test(k)||['__proto__','constructor','prototype'].includes(k))fail('Invalid JSON field name');
    if(/password|token|credential|secret|api.?key|authorization|pin|otp|passcode/i.test(k)&&(typeof v!=='string'||!vars.test(v)))fail('Sensitive fields require a variable reference');
    out[k]=jsonBody(v,depth+1,state)
  }return out
}
function compileRequest(args){
  strict(args,Object.keys(requestSchema.properties),requestSchema.required);
  const name=title(args.name),method=args.method,variable=args.baseUrlVariable??'baseUrl',bearer=args.bearerVariable;
  if(!METHODS.includes(method)||!variableName.test(variable)||typeof variable!=='string'||(bearer!==undefined&&(typeof bearer!=='string'||!variableName.test(bearer))))fail('Invalid HTTP method or variable name');
  const seq=args.sequence??1;
  if(!Number.isInteger(seq)||seq<1||seq>10000||!Number.isInteger(args.expectedStatus)||args.expectedStatus<100||args.expectedStatus>599)fail('Invalid sequence or status assertion');
  const url=args.urlPath;
  if(typeof url!=='string'||url.length>500||!url.startsWith('/')||url.startsWith('//')||/[\r\n\t #\\]/.test(url)||url.includes('://')||url.includes('@')||url.split('?').length>2)fail('Use a relative URL path without host or credentials');
  const [pathname,query]=url.split('?');
  const parts=pathname.slice(1).split('/');
  if(parts.some(p=>p==='.'||p==='..'||!(vars.test(p)||/^[A-Za-z0-9_-][A-Za-z0-9_.~-]{0,79}$/.test(p)||p==='')||/\d{6,}/.test(p)))fail('Use static path segments or variable references');
  if(query!==undefined&&query.split('&').some(q=>{const i=q.indexOf('=');return i<1||!/^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/.test(q.slice(0,i))||!vars.test(q.slice(i+1))}))fail('Query values must be variable references');
  if(args.jsonBody!==undefined&&(!args.jsonBody||typeof args.jsonBody!=='object'||Array.isArray(args.jsonBody)))fail('JSON body must be an object');
  if(args.jsonBody!==undefined&&['GET','HEAD','OPTIONS'].includes(method))fail('JSON body not supported for this method');
  const body=args.jsonBody===undefined?null:jsonBody(args.jsonBody);
  const lines=[`meta {\n  name: ${name}\n  type: http\n  seq: ${seq}\n}`,`${method.toLowerCase()} {\n  url: {{${variable}}}${url}\n  body: ${body?'json':'none'}\n  auth: ${bearer?'bearer':'none'}\n}`];
  if(bearer)lines.push(`auth:bearer {\n  token: {{${bearer}}}\n}`);
  if(body)lines.push('body:json {\n'+JSON.stringify(body,null,2).split('\n').map(x=>'  '+x).join('\n')+'\n}');
  lines.push(`assert {\n  res.status: eq ${args.expectedStatus}\n}`);
  const source=lines.join('\n\n')+'\n';
  return {source,variables:[...new Set([...source.matchAll(/\{\{([A-Za-z_][A-Za-z0-9_.-]{0,63})\}\}/g)].map(m=>m[1]))],expectedStatus:args.expectedStatus,method};
}
// Trial preflight uses the same compiler, collection discovery and path checks as authoring.
 // It must not call the write handler or create any directory.
export function inspectTrialDraft({projectRoot,draft}){
  strict(draft,['collectionId','requestPath','request','overwrite'],['collectionId','requestPath','request']);
  if(typeof draft.collectionId!=='string'||(draft.overwrite!==undefined&&draft.overwrite!==false))fail('Trial requires a new request file');
  const root=fs.realpathSync(projectRoot);Model.safe(root,root,'dir');
  const collection=Model.listCollections(root).find(c=>c.id===draft.collectionId);
  if(!collection||!collection.active)fail('Active collection required');
  const compiled=compileRequest(draft.request),parts=relPath(draft.requestPath,true);
  let dir=collection.dir;
  Model.safe(root,dir,'dir');
  for(const part of parts.slice(0,-1)){
    dir=path.join(dir,part);
    if(fileExists(dir))Model.safe(root,dir,'dir');
  }
  if(fileExists(path.join(dir,parts.at(-1))))fail('Trial requires an unused request filename');
  return {method:compiled.method,variables:compiled.variables,expectedStatus:compiled.expectedStatus};
}
export function createTools({projectRoot}){
  if(typeof projectRoot!=='string')fail('Project root required');
  const root=fs.realpathSync(projectRoot);Model.safe(root,root,'dir');
  const find=id=>{if(typeof id!=='string')fail('Collection ID required');const c=Model.listCollections(root).find(c=>c.id===id);if(!c)fail('Collection not found');return c};
  const info=c=>({id:c.id,name:c.name,relativePath:c.relativePath,active:c.active,environmentNames:c.environments,requestCount:Model.info(root,c).taskCount});
  return [
    {name:'api_list_collections',readOnly:true,annotations:{readOnlyHint:true},description:'List local Bruno collections, environment names and request counts. No environment values or request bodies are read.',inputSchema:object({}),handler(args){strict(args,[]);return {collections:Model.listCollections(root).map(info)}}},
    {name:'api_describe_collection',readOnly:true,annotations:{readOnlyHint:true},description:'Inspect local collection folder and request filenames only. Never returns source, secrets, payloads or absolute paths.',inputSchema:object({collectionId},['collectionId']),handler(args){strict(args,['collectionId'],['collectionId']);const c=find(args.collectionId);const m=Model.info(root,c);return {...info(c),requestPaths:m.requests,folders:m.folders,dataFileCount:m.dataFiles.length}}},
    {name:'api_create_collection',readOnly:false,annotations:{readOnlyHint:false},description:'Create a new empty Bruno collection under automation/ or collections/. Refuses existing directories; does not create environment credentials or execute requests.',inputSchema:object({directory:string(400),name:string(100)},['directory','name']),handler(args){
      strict(args,['directory','name'],['directory','name']);const parts=relPath(args.directory,false),name=title(args.name);
      if(parts.length<2||!['automation','collections'].includes(parts[0]))fail('Collection must be under automation/ or collections/');
      const parent=ensureDir(root,parts.slice(0,-1)),target=path.join(parent,parts.at(-1));
      if(Model.listCollections(root).some(c=>target===c.dir||target.startsWith(c.dir+path.sep)||c.dir.startsWith(target+path.sep)))fail('Nested or existing collection is not supported');
      if(fileExists(target))fail('Collection directory already exists');
      try{fs.mkdirSync(target,{mode:0o700});writeFile(root,path.join(target,'bruno.json'),JSON.stringify({version:'1',name,type:'collection',ignore:['node_modules','.git']},null,2)+'\n',false)}
      catch{fail('Unable to create empty collection')}
      return {id:Buffer.from(parts.join('/')).toString('base64url'),relativePath:parts.join('/'),name,created:true}
    }},
    {name:'api_validate_request',readOnly:true,annotations:{readOnlyHint:true},description:'Validate and render a declarative Bruno HTTP request draft without writing or running it. URL is variable-based; query and string JSON values must be variable references. Returns required variable names, assertion and draft only.',inputSchema:requestSchema,handler(args){return {valid:true,...compileRequest(args)}}},
    {name:'api_write_request',readOnly:false,annotations:{readOnlyHint:false},description:'Write a validated Bruno HTTP draft within an existing local collection. Existing .bru request requires overwrite=true; reserved files, traversal, symlinks and hard links are refused. Does not execute the request.',inputSchema:object({collectionId,requestPath:string(400),request:requestSchema,overwrite:{type:'boolean',default:false}},['collectionId','requestPath','request']),handler(args){
      strict(args,['collectionId','requestPath','request','overwrite'],['collectionId','requestPath','request']);if(args.overwrite!==undefined&&typeof args.overwrite!=='boolean')fail('Overwrite must be a boolean');
      const c=find(args.collectionId),draft=compileRequest(args.request),parts=relPath(args.requestPath,true);
      if(!c.active)fail('Collection is inactive');
      const dir=ensureDir(c.dir,parts.slice(0,-1)),target=path.join(dir,parts.at(-1)),result=writeFile(c.dir,target,draft.source,args.overwrite===true);
      return {path:c.relativePath+'/'+parts.join('/'),result,variables:draft.variables,expectedStatus:draft.expectedStatus,method:draft.method};
    }},
  ];
}
