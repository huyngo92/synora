import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {CallToolRequestSchema,ListToolsRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import Ajv from 'ajv';
import {createController,trialWriters} from './controlled.js';
import {planProvider} from './planned.js';
import {createFullAccess} from './full-access.js';

export const engines = ['api','web','db','master','mobile'];
// Never resolve a module from the consumer project. Only installed package adapters.
const req = createRequire(import.meta.url);
function resolveAdapter(engine,kind='tools') {
  const pkg = req.resolve('@synora-test/'+engine+'/mcp'+(kind==='trial'?'/trial':kind==='full'?'/full':''));
  return pathToFileURL(pkg).href;
}
function rootDirectory(p) {
  if (!p || !path.isAbsolute(p)) throw Error('An absolute project directory is required');
  const canonical = fs.realpathSync(p);
  if (!fs.statSync(canonical).isDirectory() || canonical===path.parse(canonical).root) throw Error('Invalid project directory');
  return canonical;
}
export async function createGateway(options) {
  // Only trusted JS callers may supply the test seam 'resolve'. The public CLI does not expose it.
  if(!options||typeof options!=='object'||Object.keys(options).some(k=>!['project','tool','allowWrite','testRecord','policyFile','mode','resolve'].includes(k)))throw Error('Unknown gateway option');
  let {project,tool,allowWrite=false,testRecord=false,policyFile,mode,resolve=resolveAdapter}=options;
  if (typeof project !== 'string' || !project.trim()) throw Error('Project required');
  const root = rootDirectory(path.resolve(project));
  if(tool && !engines.includes(tool)) throw Error('Unknown engine');
  if(mode!==undefined&&!['planned','approved','full-access','full'].includes(mode))throw Error('Unknown AI mode');
  if(mode&&(allowWrite||testRecord))throw Error('Mode and legacy flags cannot be combined');
  const planned=mode==='planned',approved=mode==='approved',fullAccess=mode==='full-access'||mode==='full';
  if(approved)testRecord=true;
  if(testRecord&&(allowWrite||!policyFile))throw Error('Test-record requires an explicit policy and excludes direct writers');
  if(fullAccess&&!policyFile)throw Error('Full Access needs explicit operator policy');
  if(!testRecord&&!fullAccess&&policyFile)throw Error('Policy only applies to Approved, Test & Record or Full Access');
  const controller=testRecord?createController({root,policyFile}):null;
  const full=fullAccess?createFullAccess({root,policyFile}):null;
  const selected = tool?[tool]:engines;
  const ajv = new Ajv({allErrors:false,strict:false,validateFormats:false});
  const tools = new Map();
  for (const engine of selected) {
    const projectRoot = tool?root:rootDirectory(path.join(root,engine));
    if(!tool && projectRoot!==path.join(root,engine)) throw Error('Project engine directories must not escape the root');
    const mod = await import(resolve(engine));
    const definitions = await mod.createTools({projectRoot});
    if (!Array.isArray(definitions) || !definitions.length) throw Error('Missing engine adapter');
    let trialWriter;
    for (const def of definitions) {
      if (!new RegExp('^'+engine+'_[a-z0-9_]+$').test(def.name) || tools.has(def.name) ||
          typeof def.handler!=='function' || def.inputSchema?.type!=='object') throw Error('Invalid engine tool');
      // Only list/describe/validate/plan operations may be offered in read-only mode.
      const readOnly = /_(?:list|describe|read|inspect|validate|plan)(?:_|$)/.test(def.name) && def.readOnly!==false;
      const schema = {...def.inputSchema,additionalProperties:false};
      const validate = ajv.compile(schema);
      const descriptor={...def,inputSchema:schema,validate,readOnly};
      if(def.name===trialWriters[engine])trialWriter=descriptor;
      if(!readOnly){
        if(full&&full.enabled(engine))descriptor.handler=full.wrapWrite(engine,descriptor.handler);
        else if(testRecord||!allowWrite)continue;
      }
      tools.set(def.name,descriptor);
    }
    if(full&&full.enabled(engine)){
      const provider=(await import(resolve(engine,'full'))).createFullTools;
      if(typeof provider!=='function')throw Error('Full execution adapter unavailable');
      const defs=await provider({projectRoot,policy:full.policy(engine),request:full.request(engine,projectRoot)});
      if(!Array.isArray(defs)||!defs.length)throw Error('Invalid full execution provider');
      for(const def of defs){
        if(!new RegExp('^'+engine+'_full_[a-z0-9_]+$').test(def.name)||tools.has(def.name)||typeof def.handler!=='function'||def.inputSchema?.type!=='object')throw Error('Invalid full execution tool');
        const schema={...def.inputSchema,additionalProperties:false};
        tools.set(def.name,{...def,inputSchema:schema,validate:ajv.compile(schema),readOnly:def.readOnly===true||def.annotations?.readOnlyHint===true,openWorld:true});
      }
    }
    if(planned){
      if(!trialWriter)throw Error('Plan writer unavailable');
      const plan=planProvider(engine,definitions);
      const schema={type:'object',properties:{draft:{...trialWriter.inputSchema,additionalProperties:false}},required:['draft'],additionalProperties:false};
      const name=engine+'_plan_draft';
      tools.set(name,{name,description:'Validate and summarize a proposed draft offline. Planned mode never executes or writes.',inputSchema:schema,validate:ajv.compile(schema),readOnly:true,handler:({draft})=>plan(draft)});
    }
    if(controller){
      if(!trialWriter)throw Error('Trial writer unavailable');
      const provider=(await import(resolve(engine,'trial'))).trial;
      if(typeof provider!=='function')throw Error('Trial adapter unavailable');
      const draftSchema={type:'object',properties:{draft:{...trialWriter.inputSchema,additionalProperties:false}},required:['draft'],additionalProperties:false};
      tools.set(engine+'_trial_draft',{
        name:engine+'_trial_draft',description:'Run a new draft under the operator local AI policy. Never writes the official script. Only verified PASS may yield a short-lived commit proof; simulated results cannot commit.',
        inputSchema:draftSchema,validate:ajv.compile(draftSchema),readOnly:false,openWorld:['api','db','web','mobile'].includes(engine),
        handler:({draft})=>controller.run({engine,projectRoot,writer:trialWriter,provider,draft})
      });
      if(approved){
        const name=engine+'_trial_and_record';
        tools.set(name,{name,description:'Execute the draft under the standing operator policy and automatically record the exact new artifact only on verified PASS. No per-draft commit request is needed; failed or simulated trials never save.',
          inputSchema:draftSchema,validate:ajv.compile(draftSchema),readOnly:false,openWorld:['api','db','web','mobile'].includes(engine),
          handler:async({draft})=>{
            const result=await controller.run({engine,projectRoot,writer:trialWriter,provider,draft});
            if(!result.canCommit||!result.trialId)return {...result,saved:false};
            const recorded=await controller.commit(engine,result.trialId);
            const {trialId,...publicResult}=result;
            return {...publicResult,recorded,saved:recorded.saved};
          }});
      }
      const proofSchema={type:'object',properties:{trialId:{type:'string',pattern:'^[0-9a-f-]{36}$'}},required:['trialId'],additionalProperties:false};
      tools.set(engine+'_commit_trial',{
        name:engine+'_commit_trial',description:'Save the exact new draft from a verified PASS proof. One-time, expiring token; no draft changes or overwrites.',
        inputSchema:proofSchema,validate:ajv.compile(proofSchema),readOnly:false,handler:({trialId})=>controller.commit(engine,trialId)
      });
    }
  }
  if(full){
    const schema={type:'object',properties:{},additionalProperties:false};
    tools.set('ai_control_status',{name:'ai_control_status',description:'Return standing Full Access mode and run budget. No endpoints or credentials.',inputSchema:schema,validate:ajv.compile(schema),readOnly:true,handler:()=>full.status()});
  }
  if(planned){
    const schema={type:'object',properties:{},additionalProperties:false};
    tools.set('ai_control_status',{name:'ai_control_status',description:'Show offline Planned mode.',inputSchema:schema,validate:ajv.compile(schema),readOnly:true,handler:()=>({mode:'planned',executionAllowed:false,writeAllowed:false})});
  }
  if(controller){
    const schema={type:'object',properties:{},additionalProperties:false};
    tools.set('ai_control_status',{name:'ai_control_status',description:'Return policy mode, remaining attempts, proof expiry and enabled engines without disclosing endpoints or credentials.',inputSchema:schema,validate:ajv.compile(schema),readOnly:true,handler:()=>({...controller.status(),mode:approved?'approved':'test-record'})});
  }
  const server = new Server({name:'synora-mcp',version:'1.0.3'},{capabilities:{tools:{}}});
  server.setRequestHandler(ListToolsRequestSchema,async()=>({tools:[...tools.values()].map(t=>({
    name:t.name,description:t.description,inputSchema:t.inputSchema,
    annotations:{readOnlyHint:t.readOnly,destructiveHint:!t.readOnly,openWorldHint:t.openWorld===true}
  }))}));
  const error = message=>({content:[{type:'text',text:message}],isError:true});
  server.setRequestHandler(CallToolRequestSchema,async ({params})=>{
    const t=tools.get(params.name);
    if (!t) return error('Unknown or disabled tool.');
    const args=params.arguments??{};
    if(!t.validate(args)) return error('Invalid arguments. Consult the tool input schema.');
    try {
      const result = await t.handler(args);
      const serialized = JSON.stringify(result??null);
      if (Buffer.byteLength(serialized)>1024*1024) return error('Result too large; narrow the request.');
      return {content:[{type:'text',text:serialized}]};
    } catch {
      // Do not disclose arbitrary exception text, paths, credentials, or file contents.
      return error('Operation rejected. Check project layout, validation rules and overwrite guard.');
    }
  });
  return server;
}
export async function serve(options) {
  const server=await createGateway(options);
  await server.connect(new StdioServerTransport());
}
