import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {ROOT} from '../paths';
import {parseOne} from '../schema/load';
import {datasetsSchema,environmentDatasetsSchema,selectionId,vars,Vars} from '../schema/model';
import {environment} from './resolve';
type DatasetCatalog=ReturnType<typeof datasetsSchema.parse>['environments'];
function statIfExists(file:string){try{return fs.lstatSync(file);}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return;throw e;}}
function regular(file:string,privateFile=false){
  const stat=statIfExists(file);
  if(!stat)return false;
  if(!stat.isFile()||stat.nlink!==1||(privateFile&&((stat.mode&0o077)!==0||(process.getuid&&stat.uid!==process.getuid()))))throw new Error('Dataset file must be regular; local datasets must be private');
  return true;
}
function safeDirectory(dir:string,mustExist=true){
  const stat=statIfExists(dir);
  if(!stat&&!mustExist)return false;
  if(!stat?.isDirectory())throw new Error('Invalid dataset directory');
  return true;
}
function legacyCatalog(root:string,local:boolean):DatasetCatalog {
  const configs=path.join(root,'configs');if(!safeDirectory(configs,false))return {};
  const file=path.join(configs,local?'datasets.local.yml':'datasets.example.yml');
  return regular(file,local)?parseOne(file,datasetsSchema).environments:{};
}
function jsonRows(file:string,env:string):DatasetCatalog[string] {
  let rows:unknown;
  try{rows=JSON.parse(fs.readFileSync(file,'utf8'));}catch{throw new Error('Invalid dataset JSON');}
  if(!Array.isArray(rows))throw new Error('Dataset JSON must be an array');
  const sets:DatasetCatalog[string]=Object.create(null);
  for(const row of rows){
    if(!row||typeof row!=='object'||Array.isArray(row)||!Object.hasOwn(row,'datasetId'))throw new Error('Invalid JSON dataset row');
    const {datasetId,...values}=row;
    if(!selectionId.safeParse(datasetId).success)throw new Error('Invalid dataset identifier');
    const id=datasetId as string;
    if(Object.hasOwn(sets,id))throw new Error('Duplicate dataset ID');
    businessData({},values);
    const parsed=vars.safeParse(values);
    if(!parsed.success)throw new Error('Invalid dataset variables');
    const validated=parsed.data;
    sets[id]={values:validated};
  }
  return environmentDatasetsSchema.parse({version:1,environment:env,datasets:sets}).datasets;
}
function environmentFile(dir:string,env:string,local:boolean){
  const json=path.join(dir,local?'datasets.local.json':'datasets.example.json');
  // JSON is authoritative when present. Malformed/insecure JSON is an error, not silent YAML fallback.
  if(regular(json,local))return jsonRows(json,env);
  const file=path.join(dir,local?'datasets.local.yml':'datasets.example.yml');
  if(!regular(file,local))return undefined;
  const result=parseOne(file,environmentDatasetsSchema);
  if(result.environment!==env)throw new Error('Dataset environment must match its folder');
  return result.datasets;
}
/** Local values are never exposed by Studio; only validated dataset/environment identifiers leave this module.
 * A per-environment local file replaces its example. Legacy local catalog entries remain fallback until migrated. */
export function datasets(root=ROOT):DatasetCatalog{
  const data=path.join(root,'data'),example=legacyCatalog(root,false),legacy=legacyCatalog(root,true);
  const out:DatasetCatalog=Object.assign(Object.create(null),example,legacy);
  if(!safeDirectory(data,false))return out;
  for(const entry of fs.readdirSync(data,{withFileTypes:true})){
    if(!entry.isDirectory()||entry.name==='private'||!selectionId.safeParse(entry.name).success)continue;
    const dir=path.join(data,entry.name);
    const local=environmentFile(dir,entry.name,true);
    const sample=environmentFile(dir,entry.name,false);
    const inherited=Object.hasOwn(legacy,entry.name)?legacy[entry.name]:undefined;
    if(local||inherited||sample)out[entry.name]=local??inherited??sample!;
  }
  return out;
}
/** Convert effective current catalog into private per-environment JSON without modifying YAML.
 * Return counts only. Existing authoritative JSON is validated but never overwritten. */
export function migrateLegacyDatasets(root=ROOT):{created:number;existing:number}{
  const current=datasets(root),data=path.join(root,'data');
  for(const sets of Object.values(current))for(const dataset of Object.values(sets))businessData({},dataset.values);
  if(!safeDirectory(data,false))fs.mkdirSync(data,{mode:0o700});
  let created=0,existing=0;
  for(const [env,sets] of Object.entries(current)){
    selectionId.parse(env);const dir=path.join(data,env);
    if(!safeDirectory(dir,false))fs.mkdirSync(dir,{mode:0o700});
    const file=path.join(dir,'datasets.local.json');
    if(regular(file,true)){jsonRows(file,env);existing++;continue;}
    const rows=Object.entries(sets).map(([datasetId,entry])=>{
      if(Object.hasOwn(entry.values,'datasetId'))throw new Error('datasetId is reserved in JSON dataset rows');
      return {datasetId,...entry.values};
    });
    // Exclusive creation; no private YAML delete and no overwriting existing JSON.
    const temp=path.join(dir,'.datasets-'+randomUUID()+'.local.json');
    try{
      fs.writeFileSync(temp,JSON.stringify(rows,null,2)+'\n',{flag:'wx',mode:0o600});
      fs.linkSync(temp,file);
    }finally{if(statIfExists(temp))fs.unlinkSync(temp);}
    created++;
  }
  return {created,existing};
}
export function datasetMetadata(get:()=>DatasetCatalog=()=>datasets()):{environment:string;id:string}[]{
  const all=get();return Object.entries(all).flatMap(([env,sets])=>Object.keys(sets).map(id=>({environment:env,id})));
}
export function datasetValues(env:string|undefined,id:string,get:()=>DatasetCatalog=()=>datasets()):Vars{
  if(!env)throw new Error('Named dataset requires environment');
  selectionId.parse(env);selectionId.parse(id);
  const all=get(),group=Object.hasOwn(all,env)?all[env]:undefined;
  if(!group||!Object.hasOwn(group,id))throw new Error('Dataset is not available in this environment');
  return {...group[id].values};
}
// Do not allow any per-scenario or per-run data choice to rewrite credential/profile/environment values.
const protectedKey=/^(?:(?:[A-Z0-9]+_)*(?:USER(?:NAME)?|PASSWORD|PIN|TOTP.*|SSO.*|SECRET.*|LOGIN.*|SUITE.*|STRICT.*)(?:_|$)|SSO(?:_|$)|TOTP(?:_|$)|APP(?:_|$)|APPIUM(?:_|$)|DEVICE(?:_|$)|ENV(?:IRONMENT)?(?:_|$)|SYNTHETIC_FIXTURE_ID$)/i;
export function businessData(base:Vars,extra:Vars|undefined):Vars{
  for(const key of Object.keys(extra??{})){
    if(Object.hasOwn(base,key)||protectedKey.test(key)||['constructor','prototype','__proto__'].includes(key))throw new Error('Dataset or override cannot replace protected environment data');
  }
  return {...extra};
}
export function valuesForDataset(env:string|undefined,id:string|undefined,getEnv=environment,getData=datasetValues):Vars{
  const base=getEnv(env);
  return id?{...base,...businessData(base,getData(env,id))}:base;
}
