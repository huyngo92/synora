'use strict';
// Construct an offline test graph from the actual reviewed workspace lock.
// Keep third-party resolved versions/integrities unchanged; map workspace links
// to exact scanned tarballs. This is not a fresh unrestricted npm resolution.
const fs=require('node:fs'),path=require('node:path');
const names=['core','studio','api','web','db','mobile','master','mcp'];
const consumerName='synora-fixture-consumer';
function rowMap(rows){
 if(!Array.isArray(rows)||rows.length!==names.length)throw Error('Candidate package set mismatch');
 const map=new Map();let version;
 for(const name of names){
  const matching=rows.filter(r=>r?.name==='@synora-test/'+name);if(matching.length!==1)throw Error('Candidate package set mismatch');
  const r=matching[0];if(!/^\d+\.\d+\.\d+$/.test(r.version)||version&&r.version!==version||r.filename!==`synora-test-${name}-${r.version}.tgz`||!/^sha512-[A-Za-z0-9+/]+={0,2}$/.test(r.integrity))throw Error('Candidate archive metadata invalid');
  version=r.version;map.set(name,r);
 }
 return {map,version};
}
function buildTemplate(lock,rows){
 const {map,version}=rowMap(rows);
 if(lock.lockfileVersion!==3||lock.packages?.['']?.version!==version||!Array.isArray(lock.packages[''].workspaces))throw Error('Reviewed workspace lock version mismatch');
 const dependencies=Object.fromEntries(names.map(name=>[map.get(name).name,'file:./'+map.get(name).filename]));
 const packages={'':{name:consumerName,version:'0.0.0',dependencies}};
 for(const [key,value] of Object.entries(lock.packages)){
  if(!key)continue;
  if(value.link){
   const name=names.find(n=>key==='node_modules/@synora-test/'+n&&value.resolved==='packages/'+n);
   if(!name)throw Error('Unexpected workspace link');continue;
  }
  if(key.startsWith('packages/')){
   const m=/^packages\/([^/]+)(\/node_modules\/.*)?$/.exec(key),row=m&&map.get(m[1]);if(!row)throw Error('Unexpected workspace lock path');
   const target='node_modules/'+row.name+(m[2]||'');
   if(Object.hasOwn(packages,target))throw Error('Duplicate consumer lock entry');
   if(!m[2]){
    if(value.name!==row.name||value.version!==version)throw Error('Workspace lock package mismatch');
    packages[target]={...value,resolved:dependencies[row.name],integrity:row.integrity};delete packages[target].devDependencies;
   }else packages[target]=structuredClone(value);
  }else{
   if(!key.startsWith('node_modules/')||Object.hasOwn(packages,key))throw Error('Unexpected third-party lock entry');
   packages[key]=structuredClone(value);
  }
 }
 for(const n of names)if(!packages['node_modules/'+map.get(n).name])throw Error('Incomplete scoped consumer lock');
 return {name:consumerName,version:'0.0.0',lockfileVersion:3,requires:true,packages};
}
function materialize(template,rows,release,dir){
 const {map}=rowMap(rows),lock=structuredClone(template),deps=lock.packages?.['']?.dependencies;
 if(lock.lockfileVersion!==3||!deps||Object.keys(deps).length!==names.length)throw Error('Invalid consumer lock template');
 for(const n of names){
  const row=map.get(n),key='node_modules/'+row.name,local='file:./'+row.filename,entry=lock.packages[key];
  if(deps[row.name]!==local||entry?.name!==row.name||entry.version!==row.version||entry.resolved!==local||entry.integrity!==row.integrity)throw Error('Consumer lock archive mismatch');
  deps[row.name]='file:'+path.join(release,row.filename);entry.resolved=deps[row.name];
 }
 const pkg={name:lock.name,version:lock.version,private:true,dependencies:deps};
 fs.writeFileSync(path.join(dir,'package.json'),JSON.stringify(pkg,null,2)+'\n',{mode:0o600});
 fs.writeFileSync(path.join(dir,'package-lock.json'),JSON.stringify(lock,null,2)+'\n',{mode:0o600});
 return Object.keys(lock.packages).length;
}
module.exports={buildTemplate,materialize};
