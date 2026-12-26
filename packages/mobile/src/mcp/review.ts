import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {FLOWS,ROOT,yamlPath} from '../paths';
import {validateDraft} from '../schema/load';

// Separate from executable flows. No MCP tool can promote a staged file.
function paths(file:string){
  if(!/^[A-Za-z0-9][A-Za-z0-9._-]*\.ya?ml$/.test(file)||/\.draft\.ya?ml$/i.test(file))throw new Error('Invalid review filename');
  let dir=ROOT;
  for(const segment of ['data','private','ai-review']){
    dir=path.join(dir,segment);
    try{fs.mkdirSync(dir,{mode:0o700});}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}
    if(!fs.lstatSync(dir).isDirectory()||fs.lstatSync(dir).isSymbolicLink())throw new Error('Invalid review directory');
  }
  return {staged:path.join(dir,file),target:yamlPath(path.join(FLOWS,'record'),file,false)};
}
export function reviewDigest(yaml:string){return createHash('sha256').update(yaml).digest('hex');}
function approvalDigest(file:string,yaml:string){return reviewDigest(file+'\0'+yaml);}
export function stageAiDraft(file:string,yaml:string){
  const {staged,target}=paths(file);validateDraft(yaml,target);
  fs.writeFileSync(staged,yaml,{flag:'wx',mode:0o600});
  return {file,staged:true};
}
export function readAiDraft(file:string){
  const {staged,target}=paths(file);
  const fd=fs.openSync(staged,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  let yaml:string;
  try{const info=fs.fstatSync(fd);if(!info.isFile()||info.size>512000)throw new Error('Invalid staged draft');yaml=fs.readFileSync(fd,'utf8');}finally{fs.closeSync(fd);}
  validateDraft(yaml,target);
  return {yaml,digest:approvalDigest(file,yaml),target};
}
export function approveAiDraft(file:string,digest:string){
  const review=readAiDraft(file);
  if(review.digest!==digest)throw new Error('Staged draft changed after review');
  fs.writeFileSync(review.target,review.yaml,{flag:'wx',mode:0o600});
  return path.relative(FLOWS,review.target);
}
