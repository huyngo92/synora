import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {parseDocument} from 'yaml';
import {SMOKE_SUITE_ALIAS,SMOKE_SUITE_PATH,suitePath,suiteRelativePath} from '../../src/paths';
import {parseYaml,loadSuite} from '../../src/schema/load';
import {suiteOwners,suiteOwnerList,suiteSchema} from '../../src/schema/model';

// Only the top-level owner field is editable; execution metadata and comments
// are retained. Resolve the same exact ID as discovery, never arbitrary files.
export function updateSuiteOwners(id:string,owner:string[],expected:string[]):string[]{
  if(!/^suites\/(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.ya?ml$/.test(id)||id.split('/').some(x=>x==='.'||x==='..')||/\.draft\.ya?ml$/i.test(id))throw new Error('Invalid suite ID');
  const file=suitePath(id),canonical=id===SMOKE_SUITE_ALIAS?SMOKE_SUITE_PATH:id;
  if(suiteRelativePath(file)!==canonical||fs.realpathSync(file)!==file)throw new Error('Invalid suite path');
  const stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.nlink!==1||stat.size>512000)throw new Error('Invalid suite file');
  const before=fs.readFileSync(file,'utf8'),suite=loadSuite(file),current=suiteOwners(suite.owner);
  const next=suiteOwnerList.parse(owner);
  if(JSON.stringify(current)!==JSON.stringify(expected))throw new Error('Owner changed; refresh suite');
  if(JSON.stringify(current)===JSON.stringify(next))return current;
  const doc=parseDocument(before,{uniqueKeys:true,strict:true});
  if(next.length)doc.set('owner',next.length===1?next[0]:next);else doc.delete('owner');
  const after=doc.toString({lineWidth:0});
  const [rawBefore]=parseYaml(before),[rawAfter]=parseYaml(after);
  const withoutOwner=(raw:unknown)=>{const {owner:_,...rest}=raw as Record<string,unknown>;return rest;};
  suiteSchema.parse(rawAfter);
  if(JSON.stringify(withoutOwner(rawBefore))!==JSON.stringify(withoutOwner(rawAfter)))throw new Error('Unexpected suite change');
  const temp=path.join(path.dirname(file),'.suite-owner-'+randomUUID()+'.tmp');
  try{
    fs.writeFileSync(temp,after,{flag:'wx',mode:stat.mode&0o777});
    const now=fs.lstatSync(file);
    if(now.ino!==stat.ino||now.dev!==stat.dev||now.nlink!==1||fs.realpathSync(file)!==file||fs.readFileSync(file,'utf8')!==before)throw new Error('Suite changed; refresh');
    fs.renameSync(temp,file);
  }finally{fs.rmSync(temp,{force:true});}
  return next;
}
