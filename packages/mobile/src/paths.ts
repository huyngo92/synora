import fs from 'node:fs';
import path from 'node:path';
export const PACKAGE_ROOT = fs.existsSync(path.resolve(__dirname, '../package.json')) ? path.resolve(__dirname, '..') : path.resolve(__dirname, '../..');
export const ROOT = fs.realpathSync(path.resolve(process.env.SYNORA_PROJECT_ROOT??process.cwd()));
export const FLOWS = path.join(ROOT, 'flows');
export const SUITES = path.join(ROOT,'suites');
export const LEGACY_SUITES = path.join(FLOWS,'suites');
export const RESULTS = path.join(ROOT, 'test-results');
export function confined(root: string, candidate: string, mustExist = true): string {
  const base = fs.realpathSync(root);
  const target = path.resolve(root, candidate);
  const rel = path.relative(path.resolve(root), target);
  if (rel.startsWith('..' + path.sep) || rel === '..' || path.isAbsolute(rel)) throw new Error('Path outside permitted directory');
  // Validate existing ancestor as well as target, preventing symlink escapes.
  let ancestor = target;
  while (!fs.existsSync(ancestor)) {
    if (mustExist) throw new Error('File does not exist');
    const parent = path.dirname(ancestor);
    if (parent === ancestor) throw new Error('Invalid path');
    ancestor = parent;
  }
  const realRel = path.relative(base, fs.realpathSync(ancestor));
  if (realRel === '..' || realRel.startsWith('..' + path.sep) || path.isAbsolute(realRel)) throw new Error('Symlink outside permitted directory');
  return target;
}
export function yamlPath(root: string, input: string, mustExist = true) {
  if (!/\.ya?ml$/i.test(input)) throw new Error('Expected a YAML path');
  return confined(root, input, mustExist);
}


// IDs stay stable as suites/<environment>/..., even when reading an old physical
// flows/suites/ file. New canonical files win if both locations contain the same ID.
export const SMOKE_SUITE_ALIAS='suites/smoke.yml';
export const SMOKE_SUITE_PATH='suites/smoke.yml';
const relativeInside=(root:string,target:string)=>{const rel=path.relative(root,target);return rel!==''&&rel!=='..'&&!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel)?rel:undefined;};
export function suiteRelativePath(file:string):string {
  const relative=relativeInside(SUITES,path.resolve(file))??relativeInside(LEGACY_SUITES,path.resolve(file));
  if(!relative)throw new Error('Suite path outside permitted directories');
  return 'suites/'+relative.split(path.sep).join('/');
}
export function isSuitePath(file:string):boolean {
  return Boolean(relativeInside(SUITES,path.resolve(file))??relativeInside(LEGACY_SUITES,path.resolve(file)));
}
function checkSuiteRoot(root:string){
  if(!fs.lstatSync(root).isDirectory())throw new Error('Invalid suite directory');
  if(!relativeInside(fs.realpathSync(ROOT),fs.realpathSync(root)))throw new Error('Suite directory outside project');
}
function suiteCandidate(root:string,relative:string):string|undefined {
  if(!fs.existsSync(root))return;
  checkSuiteRoot(root);
  const candidate=yamlPathIfPresent(root,relative);
  return candidate;
}
function yamlPathIfPresent(root:string,relative:string):string|undefined {
  const target=yamlPath(root,relative,false);
  // lstat also sees a dangling symlink; never silently reinterpret it as an old file.
  try{if(!fs.lstatSync(target).isFile())throw new Error('Expected regular suite file');}
  catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return;throw e;}
  return yamlPath(root,relative);
}
export function suitePath(input:string):string {
  const normalized=input.replace(/\\/g,'/').replace(/^\.\//,'');
  if(normalized.split('/').includes('..'))throw new Error('Suite path traversal denied');
  let relative:string;
  if(path.isAbsolute(normalized)){
    relative=suiteRelativePath(normalized).slice('suites/'.length);
  }else relative=normalized.replace(/^flows\/suites\//,'').replace(/^suites\//,'');
  if(!relative||relative.startsWith('/')||!/^.+\.ya?ml$/i.test(relative))throw new Error('Invalid suite path');
  if('suites/'+relative===SMOKE_SUITE_ALIAS)relative=SMOKE_SUITE_PATH.slice('suites/'.length);
  const canonical=suiteCandidate(SUITES,relative);if(canonical)return canonical;
  const old=suiteCandidate(LEGACY_SUITES,relative);if(old)return old;
  throw new Error('Suite file does not exist');
}
