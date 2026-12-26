import fs from 'node:fs';
import path from 'node:path';
import {FLOWS,ROOT} from '../../src/paths';
import {parseFlow} from '../../src/schema/load';
import type {Flow,Vars} from '../../src/schema/model';

// The browser may only address the exact spelling of an ordinary published
// flow found by discovery. Do not normalize user-controlled paths or inspect
// local/hidden/auth-secret stores (even if they happen to contain valid YAML).
const publicPart = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const restrictedPart = /(?:^|[._-])(?:draft|local|private|secrets?|credentials?|auth-secrets?|tokens?|passwords?|backup)(?:[._-]|$)/i;
export function isPublicFlowPathPart(part:string):boolean {
  return publicPart.test(part)&&!restrictedPart.test(part);
}
export function isPublicFlowId(id:string):boolean {
  if(!id||id.length>240||!id.endsWith('.yml')&&!id.endsWith('.yaml'))return false;
  const parts=id.split('/');
  return parts.every(isPublicFlowPathPart)&&parts[0].toLowerCase()!=='suites'&&!id.toLowerCase().startsWith('common/legacy/');
}

const variable=/^\$\{(?:SECRET:)?[A-Za-z_][A-Za-z0-9_]*\}$/;
const privateField=/(?:^|_)(?:password|passwd|pwd|passphrase|secret|token|credential|username|login|login_name|pin|otp|totp|cif|id_number|id_no|idnumber|cccd|cmnd|staff_code|acct_exec|account_no|account_number|customer_name|customer_id|client_no|staff_id|employee_code|full_name|phone|email)(?:_|$)/i;
function protectedKey(key:string){
  return privateField.test(key.replace(/([a-z])([A-Z])/g,'$1_$2').replace(/[-.]/g,'_'))||/^id$/i.test(key);
}
function checkVars(vars:Vars|undefined,all=false){
  if(!vars)return;
  for(const [key,value] of Object.entries(vars))
    if((all||protectedKey(key))&&value!==''&&!variable.test(value))throw new Error('Source unavailable by policy');
}
// Preserve comments and exact line order for safe source. Fail closed for
// obvious account literals, token material, long numeric identifiers, or any
// literal interactive input rather than attempting to redact YAML in-place.
export function validateDisplaySource(source:string,flow:Flow){
  if(/\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b|\b\d{7,}\b|\botpauth:\/\/|-----BEGIN [A-Z ]*PRIVATE KEY-----|\bBearer\s+[^\s$]+|\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/.test(source))throw new Error('Source unavailable by policy');
  // Credentials in comments/inline key-value entries must be variable
  // references. Schema validation covers executable params separately.
  const sensitiveAssignments=/(?:^|[\s,{#])["']?([A-Za-z_][A-Za-z0-9_.-]*)["']?\s*[:=]\s*["']?([^\s,}\]"'#]+(?:\})?)/gm;
  for(const m of source.matchAll(sensitiveAssignments)){
    if(!protectedKey(m[1])||/^id$/i.test(m[1])||variable.test(m[2])||['','null','{'].includes(m[2]))continue;
    const at=m.index??0,from=source.lastIndexOf('\n',at)+1,to=source.indexOf('\n',at);
    const line=source.slice(from,to<0?source.length:to);
    const escaped=m[1].replace(/[.*+?^\${}()|[\]\\]/g,'\\$&');
    // Manual traceability often contains prose like "verify by CIF: enter a
    // valid value". Unlike credential assignments/comments and structured
    // data/params, that descriptive label is not a literal customer value.
    // Long numeric identifiers are rejected globally, including manual prose.
    const credential=/(?:password|passwd|pwd|passphrase|secret|token|credential|username|login|pin|otp|totp)/i.test(m[1]);
    if(credential||/^\s*#/.test(line)||new RegExp('^\\s*(?:-\\s*)?'+escaped+'\\s*[:=]').test(line))throw new Error('Source unavailable by policy');
  }
  checkVars(flow.header.data);
  for(const step of flow.steps){
    if('inputText' in step){
      const text=typeof step.inputText==='string'?step.inputText:step.inputText.text;
      if(!variable.test(text))throw new Error('Source unavailable by policy');
    }
    if('runFlow' in step)checkVars(step.runFlow.data);
    if('runScript' in step)checkVars(step.runScript.params,/(?:^|[._-])(?:auth|login|ssologin|password|pin|otp|totp)(?:[._-]|$)/i.test(step.runScript.name));
  }
}

type PathEntry={file:string;stat:fs.Stats};
function exactPath(id:string):PathEntry[]{
  if(!isPublicFlowId(id))throw new Error('Invalid flow ID');
  const root=fs.lstatSync(FLOWS);
  if(!root.isDirectory()||path.relative(fs.realpathSync(ROOT),fs.realpathSync(FLOWS))!=='flows')throw new Error('Invalid flow root');
  const parts=id.split('/'),entries:PathEntry[]=[{file:FLOWS,stat:root}];
  let parent=FLOWS;
  for(let i=0;i<parts.length;i++){
    const name=parts[i];
    // The Mac filesystem can be case-insensitive. Check the actual dirent name
    // so the selector is exactly the discovery ID, not an alias.
    const entry=fs.readdirSync(parent,{withFileTypes:true}).find(e=>e.name===name);
    if(!entry||entry.isSymbolicLink()||(i===parts.length-1?!entry.isFile():!entry.isDirectory()))throw new Error('Invalid flow path');
    parent=path.join(parent,name);
    const stat=fs.lstatSync(parent);
    if(i===parts.length-1?(!stat.isFile()||stat.nlink!==1):!stat.isDirectory())throw new Error('Invalid flow path');
    entries.push({file:parent,stat});
  }
  return entries;
}
function sameEntry(a:fs.Stats,b:fs.Stats){return a.dev===b.dev&&a.ino===b.ino;}
export function readFlowSource(id:string){
  const chain=exactPath(id);
  const file=chain.at(-1)!;
  const fd=fs.openSync(file.file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try {
    const stat=fs.fstatSync(fd);
    if(!stat.isFile()||stat.nlink!==1||stat.size>512000||!sameEntry(stat,file.stat))throw new Error('Invalid flow file');
    const fresh=exactPath(id);
    if(fresh.some((e,i)=>!sameEntry(e.stat,chain[i].stat)))throw new Error('Invalid flow path');
    // Read a bounded amount even if a file is modified after fstat. Re-check
    // the opened inode and path after reading before accepting/displaying it.
    const buf=Buffer.alloc(512001);let used=0;
    while(used<buf.length){const n=fs.readSync(fd,buf,used,buf.length-used,null);if(!n)break;used+=n;}
    const after=fs.fstatSync(fd),final=exactPath(id);
    if(used>512000||after.size!==stat.size||after.mtimeMs!==stat.mtimeMs||after.ctimeMs!==stat.ctimeMs||after.nlink!==1||final.some((e,i)=>!sameEntry(e.stat,chain[i].stat)))throw new Error('Invalid flow file');
    const yaml=new TextDecoder('utf-8',{fatal:true}).decode(buf.subarray(0,used));
    const flow=parseFlow(yaml);validateDisplaySource(yaml,flow);
    return {file:'flows/'+id,yaml,editable:false as const};
  }finally{fs.closeSync(fd);}
}
