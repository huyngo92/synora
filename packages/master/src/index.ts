export { buildProviderPlan, providerScenarioDigest, runWithProviders } from './providers';
export type { ProviderScenario, ProviderStep, ProviderReview, ProviderInvocation, ProviderRunOptions, TrustedProvider } from './providers';
export { renderReport as renderProviderReport } from './report';
export { masterAllureCases as providerAllureCases, exportMasterAllure } from './allure';

import type {TrustedProvider} from './providers';
import type {Server} from 'node:http';
/** Owner entrypoint for a reviewed local Studio. Importing the SDK does not open a port.
 * One canonical project per process; callbacks are supplied as functions, never module paths.
 */
export function startMasterStudio(opts:{project:string;port?:number;providers?:Readonly<Record<string,TrustedProvider>>}):Server{
  const fs=require('node:fs') as typeof import('node:fs');
  const path=require('node:path') as typeof import('node:path');
  if(!path.isAbsolute(opts.project))throw Error('Explicit absolute project directory required');
  const project=fs.realpathSync(opts.project);
  const port=opts.port??7736;
  if(!fs.statSync(project).isDirectory()||!Number.isSafeInteger(port)||port<1||port>65535||require.cache[require.resolve('./server')])throw Error('Invalid Studio configuration or already started');
  if(require.cache[require.resolve('./tools')]&&require('./tools').MASTER_DIR!==project)throw Error('Only one Master project per process');
  process.env.SYNORA_PROJECT_ROOT=project;process.env.MASTER_PORT=String(port);
  if(opts.providers)require('./reviewed').registerProviderCallbacks(opts.providers);
  return require('./server').studioServer;
}

import type {RunHandle} from './engine';
import type {Plan,RunEvent} from './types';
export interface MasterFileOptions {
  project:string;
  file:string;
  only?:string[];
  providers?:Readonly<Record<string,TrustedProvider>>;
  emit?:(event:RunEvent)=>void;
}
function fileRequest(opts:MasterFileOptions){
  const fs=require('node:fs') as typeof import('node:fs');
  const path=require('node:path') as typeof import('node:path');
  if(!path.isAbsolute(opts.project))throw Error('Explicit absolute project directory required');
  const project=fs.realpathSync(opts.project);
  if(require.cache[require.resolve('./tools')]&&require('./tools').MASTER_DIR!==project)throw Error('Only one Master project per process');
  process.env.SYNORA_PROJECT_ROOT=project;
  if(opts.providers)require('./reviewed').registerProviderCallbacks(opts.providers);
  const engine:typeof import('./engine')=require('./engine');
  // Exact names only for programmatic execution.
  const policy:typeof import('./reviewed')=require('./reviewed');
  const saved=policy.reviewedEntry(opts.file);
  const scenario=engine.parseScenario(saved?.text??engine.readScenarioText(opts.file));
  const execution:typeof import('./execution')=require('./execution');
  return {execution,request:{scenario,scenarioFile:path.basename(engine.scenarioPath(opts.file)),only:opts.only,trigger:'cli' as const,emit:opts.emit??(()=>{})}};
}
export function planMasterFile(opts:MasterFileOptions):Plan{
  const {execution,request}=fileRequest(opts);
  return execution.prepareExecution(request).plan;
}
export function runMasterFile(opts:MasterFileOptions):RunHandle{
  const {execution,request}=fileRequest(opts);
  return execution.executeMasterRun(request);
}
