// Exact static milestones only. Never serialize helper arguments, field values,
// credentials, page source, driver exceptions or raw Appium output.
import type {FailureCategory} from '../reports/report';
const notices=new Set<string>([
  'Device action requested.',
  'Checking element state.',
  'Text input requested (value omitted).',
  'Reviewed helper started.',
  'Authentication screen recognized (masked).',
  'Authentication transition pending (masked).',
  'Authentication transition confirmed (masked).',
  'Authentication transition timed out before a verified screen.',
  'Manual confirmation required; no credentials submitted.',
  'Evidence requested.',
  'Evidence suppressed by policy',
]);
const reasons=new Set<string>([
  'Step deadline exceeded','Provider lifecycle action timed out','Provider app stop could not be confirmed','Run cancelled','Text assertion failed',
  'Ambiguous scroll target','Scroll target not found','Selector is ambiguous.',
  'Expected element condition was not met.',
]);
const fallback:Record<FailureCategory,string>={
  timeout:'Timeout: step deadline exceeded.',
  cancelled:'Run cancelled.',
  assertion:'Assertion did not match expected result; inspect reviewed report.',
  unavailable:'Required precondition not satisfied; step did not execute fully.',
  configuration:'Runner configuration error; inspect local setup.',
  execution:'Driver or lifecycle error; raw driver error hidden by policy.',
};
export const safeStepNotice=(value:unknown):string|undefined=>typeof value==='string'&&notices.has(value)?value:undefined;
export function safeStepFailure(category:FailureCategory|undefined,error:unknown):string|undefined{
  if(typeof error==='string'){
    if(reasons.has(error))return error;
    if(/^Ambiguous selector: [0-9]+ visible elements \([A-Za-z]+\)$/.test(error))return 'Selector is ambiguous.';
    if(/^Expected element condition was not met \([A-Za-z]+, expected (visible|hidden), last visible count [0-9]+\)$/.test(error))return 'Expected element condition was not met.';
  }
  return category&&Object.hasOwn(fallback,category)?fallback[category]:undefined;
}
export const isSafeStepFailure=(value:unknown):value is string=>typeof value==='string'&&(reasons.has(value)||Object.values(fallback).includes(value));
export function commandNotice(command:string):string {
  if(command==='runScript')return 'Reviewed helper started.';
  if(command==='inputText'||command==='clearText')return 'Text input requested (value omitted).';
  if(command==='takeScreenshot')return 'Evidence requested.';
  if(command.startsWith('assert')||command==='waitFor'||command==='scrollUntilVisible')return 'Checking element state.';
  return 'Device action requested.';
}
