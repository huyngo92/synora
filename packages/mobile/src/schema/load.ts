import {hasHelper} from '../commands/registry';
import {MobileProvider,providerState} from '../provider';
import fs from 'node:fs';
import path from 'node:path';
import { parseAllDocuments, stringify } from 'yaml';
import { z } from 'zod/v3';
import { FLOWS, ROOT, yamlPath, suitePath, suiteRelativePath } from '../paths';
import { Flow, Suite, flowSchema, suiteSchema, catalogSchema, Catalog } from './model';
import {validateManualMappings,ManualTrace} from './manual';
export function parseYaml(source:string):unknown[] {
  if (Buffer.byteLength(source)>512_000) throw new Error('YAML exceeds size limit');
  const docs=parseAllDocuments(source,{uniqueKeys:true,strict:true});
  if (docs.length>2 || docs.some(d=>d.errors.length || d.warnings.length)) throw new Error('Invalid YAML: '+docs.flatMap(d=>[...d.errors,...d.warnings]).map(e=>e.message.split('\n')[0]).join('; '));
  return docs.map(d=>d.toJS({maxAliasCount:0}));
}
export function readYaml(file:string):unknown[] {
  if(fs.statSync(file).size>512_000)throw new Error('YAML exceeds size limit');
  return parseYaml(fs.readFileSync(file,'utf8'));
}
export function parseOne<T extends z.ZodTypeAny>(file:string,schema:T):z.output<T> {
  const docs=readYaml(file);
  if(docs.length!==1)throw new Error('Expected one YAML document');
  return schema.parse(docs[0]);
}
export function parseFlow(source:string):Flow {
  const docs=parseYaml(source);
  if(docs.length!==2)throw new Error('Flow requires metadata and steps documents');
  return flowSchema.parse({header:docs[0],steps:docs[1]});
}
export function loadFlow(file:string):Flow {
  const target=yamlPath(FLOWS,file);
  if(/\.draft\.ya?ml$/i.test(target)||/\.draft\.ya?ml$/i.test(fs.realpathSync(target)))throw new Error('Unpublished draft cannot execute');
  if(fs.statSync(target).size>512_000)throw new Error('YAML exceeds size limit');
  return parseFlow(fs.readFileSync(target,'utf8'));
}
export function loadSuite(file:string,provider?:MobileProvider):Suite {
  const trusted=providerState(provider);
  const target=suitePath(file);
  if(/\.draft\.ya?ml$/i.test(target)||/\.draft\.ya?ml$/i.test(fs.realpathSync(target)))throw new Error('Unpublished draft cannot execute');
  const suite=parseOne(target,suiteSchema);
  const rel=suiteRelativePath(target).split('/');
  if(rel[0]==='suites'&&rel.length>2&&suite.config.environment!==rel[1])throw new Error('Suite environment must match its folder');
  if((suite.config.account&&!trusted?.resolveAccount)||(suite.lifecycle?.authProfile&&!trusted?.resolveAuthProfile&&!suite.config.account))throw new Error('Project-specific account and authentication profiles are unsupported; use explicit project lifecycle flows and environment secret references');
  if(suite.config.datasets&&new Set(suite.config.datasets).size!==suite.config.datasets.length)throw new Error('Duplicate suite dataset');
  const bound=[suite.config.dataset,...suite.groups.flatMap(g=>g.flows.map(f=>f.dataset))].filter(Boolean);
  if((bound.length||suite.config.datasets)&&!suite.config.environment)throw new Error('Dataset requires a bound suite environment');
  if(suite.config.datasets&&bound.some(id=>!suite.config.datasets!.includes(id!)))throw new Error('Suite dataset outside the allowed list');
  if(suite.manualPlan){
    const plan=suite.manualPlan,byCase=new Map<number,ManualTrace>(),rows=new Map<number,number>();
    for(const item of suite.groups.flatMap(g=>g.flows)){
      const manual=loadFlow(resolveSuiteFlow(target,item.file)).header.manual;
      if(!manual||manual.workbook!==plan.workbook||manual.sheet!==plan.sheet)throw new Error('Suite manual plan requires matching manual source on each business flow');
      const previous=byCase.get(manual.caseNo),same=(a:ManualTrace,b:ManualTrace)=>JSON.stringify([a.row,a.sourceId,a.funcId,a.title,a.precondition,a.steps,a.expected])===JSON.stringify([b.row,b.sourceId,b.funcId,b.title,b.precondition,b.steps,b.expected]);
      if(previous&&!same(previous,manual)||rows.has(manual.row)&&rows.get(manual.row)!==manual.caseNo)throw new Error('Conflicting workbook testcase reference across variants');
      byCase.set(manual.caseNo,manual);rows.set(manual.row,manual.caseNo);
    }
    if(plan.excluded.some(x=>byCase.has(x.caseNo)||rows.has(x.row))||byCase.size+plan.excluded.length!==plan.sourceCaseCount)throw new Error('Suite manual scope must explicitly account for source cases');
  }
  return suite;
}
export function resolveChild(parent:string,child:string):string {return yamlPath(FLOWS,path.resolve(path.dirname(parent),child));}
// Only suite files may address the sibling flows directory. Flow-to-flow references
// continue to be constrained to FLOWS and retain their existing relative semantics.
export function resolveSuiteFlow(parent:string,child:string):string {
  const target=suitePath(parent);
  const normalized=child.replace(/\\/g,'/');
  return yamlPath(FLOWS,normalized.startsWith('flows/')?normalized.slice('flows/'.length):path.resolve(path.dirname(target),normalized));
}
function graph(file:string,stack:string[],budget:{steps:number},provider?:MobileProvider):{flow:Flow;ids:string[]}{
  const target=yamlPath(FLOWS,file); const canonical=fs.realpathSync(target);
  if(stack.includes(canonical)||stack.length>=12)throw new Error('Flow cycle or nesting limit');
  const flow=loadFlow(target);
  for(const step of flow.steps)if('runScript'in step&&!hasHelper(step.runScript.name,provider))throw new Error('Unknown registered helper');
  budget.steps+=flow.steps.length;
  if(budget.steps>5000)throw new Error('Expanded step limit exceeded');
  const ids=flow.steps.flatMap((s,i)=>'runFlow'in s?graph(resolveChild(target,s.runFlow.file),[...stack,canonical],budget,provider).ids.map(id=>(i+1)+'.'+id):[String(i+1)]);
  validateManualMappings(flow.header.manual,ids);
  return {flow,ids};
}
export function validateGraph(file:string,stack:string[]=[],budget={steps:0},provider?:MobileProvider):Flow{providerState(provider);return graph(file,stack,budget,provider).flow;}
export function serializeFlow(flow:Flow):string {const f=flowSchema.parse(flow);return stringify(f.header)+'---\n'+stringify(f.steps);}
export function loadCatalog():Catalog {
  const dir=path.join(ROOT,'selectors');const out:Catalog=Object.create(null);if(!fs.existsSync(dir))return out;
  for(const entry of fs.readdirSync(dir).filter(f=>/\.ya?ml$/.test(f)).sort()){
    const {selectors}=parseOne(yamlPath(dir,entry),catalogSchema);
    for(const [key,value] of Object.entries(selectors)){
      if(Object.hasOwn(out,key))throw new Error('Duplicate selector: '+key);
      if(Object.values(value).some(s=>s&&('ref' in s||'point' in s)))throw new Error('Catalog requires concrete selector: '+key);
      out[key]=value;
    }
  }return out;
}

/** Validate an unsaved new flow against references relative to its intended path. */
export function validateDraft(source:string,target:string):Flow {
  const planned=yamlPath(FLOWS,target,false);
  if(/\.draft\.ya?ml$/i.test(planned))throw new Error('Invalid publication filename');
  if(fs.existsSync(planned))throw new Error('Draft target already exists');
  const flow=parseFlow(source),budget={steps:flow.steps.length};
  const ids=flow.steps.flatMap((s,i)=>'runFlow'in s?graph(resolveChild(planned,s.runFlow.file),[planned],budget).ids.map(id=>(i+1)+'.'+id):[String(i+1)]);
  validateManualMappings(flow.header.manual,ids);
  return flow;
}
