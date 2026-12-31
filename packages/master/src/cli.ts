/**
 * cli.ts — chạy kịch bản từ terminal (không cần mở UI)
 *
 *   npm run scenario -- <file.yml> [--plan] [--var key=value]... [--tool web=off]... [--only s1,s2] [--quiet]
 *
 *   --plan    chỉ in đường đi + data, không chạy
 *   --quiet   không in log chi tiết từng step
 */

import * as fs from 'fs';
import * as path from 'path';
import { parseScenario, readScenarioText, buildPlan, startRun, RUNS_DIR } from './engine';
import { prepareExecution, executeMasterRun } from './execution';
import { Plan, ToolId, ALL_TOOLS } from './types';
import { stopAllManaged } from './tools';
import { renderReport } from './report';

const C = { dim: '\x1b[2m', red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m', blue: '\x1b[34m', mag: '\x1b[35m', cyan: '\x1b[36m', b: '\x1b[1m', r: '\x1b[0m' };

function parseArgs() {
  const a = process.argv.slice(2);
  const out = { file: '', plan: false, quiet: false, vars: {} as Record<string, string>, tools: {} as Partial<Record<ToolId, boolean>>, only: undefined as string[]|undefined };
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    if (x === '--plan') out.plan = true;
    else if (x === '--quiet') out.quiet = true;
    else if (x === '--var') { const [k, ...v] = a[++i].split('='); out.vars[k] = v.join('='); }
    else if (x === '--tool') {
      const [k, v] = a[++i].split('=');
      if (!ALL_TOOLS.includes(k as ToolId)) throw new Error(`tool không hợp lệ: ${k}`);
      out.tools[k as ToolId] = !/^(off|false|0|no)$/i.test(v ?? 'on');
    } else if (x === '--only') {if(out.only!==undefined||a[i+1]===undefined)throw Error('Specify one selection');out.only = a[++i].split(',').map(s => s.trim());}
    else if (!out.file && !x.startsWith('--')) out.file = x;
    else throw Error('Unexpected command argument');
  }
  if (!out.file) throw new Error('Cần đường dẫn kịch bản. VD: npm run scenario -- example-e2e.yml');
  return out;
}

function printPlan(plan: Plan): void {
  console.log(`\n${C.b}▶ ${plan.scenarioName}${C.r}`);
  console.log(`${C.dim}Tool:${C.r} ` + plan.tools.filter(t => t.used).map(t => `${t.enabled ? C.green + '●' : C.dim + '○'} ${t.id}${C.r}${C.dim}(${t.source})${C.r}`).join('  '));
  console.log(`${C.dim}Đường đi:${C.r}`);
  for (const s of plan.steps) {
    const mark = s.enabled ? `${C.blue}●${C.r}` : `${C.dim}○${C.r}`;
    const ins = s.inputs.length ? `${C.dim} ← ${s.inputs.map(i => `${i.ref}${i.from !== 'init' ? `@${i.from}` : ''}`).join(', ')}${C.r}` : '';
    const outs = s.outputs.length ? `${C.mag} → ${s.outputs.join(', ')}${C.r}` : '';
    console.log(`  ${mark} ${String(s.index + 1).padStart(2)}. [${s.tool.padEnd(8)}] ${s.id}${s.enabled ? '' : C.dim + ' (tắt: ' + s.disabledReason + ')' + C.r}${ins}${outs}`);
  }
  plan.warnings.forEach(w => console.log(`  ${C.yellow}⚠ ${w}${C.r}`));
  plan.errors.forEach(e => console.log(`  ${C.red}✗ ${e}${C.r}`));
  console.log('');
}

async function main() {
  const args = parseArgs();
  const text = readScenarioText(args.file);
  const scenario = parseScenario(text);
  const request = {scenario,scenarioFile:path.basename(args.file),trigger:'cli' as const,toolOverrides:args.tools,varOverrides:args.vars,only:args.only};
  const {plan} = prepareExecution(request);
  printPlan(plan);
  if (args.plan) {if(plan.errors.length) process.exitCode=2; return;}

  const h = executeMasterRun({
    scenario, scenarioFile: path.basename(args.file), trigger: 'cli',
    toolOverrides: args.tools, varOverrides: args.vars, only: args.only,
    emit(ev) {
      if (ev.type === 'run-log') console.log(`${C.cyan}${ev.line}${C.r}`);
      else if (ev.type === 'step-start') console.log(`\n${C.b}── ${ev.step.id} [${ev.step.tool}] ${ev.step.name}${ev.step.attempt > 1 ? ` (lần ${ev.step.attempt})` : ''}${C.r}`);
      else if (ev.type === 'step-log' && !args.quiet) console.log(`${C.dim}│${C.r} ${ev.line}`);
      else if (ev.type === 'data') {
        const col = ev.event.kind === 'set' ? C.green : ev.event.kind === 'miss' ? C.red : ev.event.kind === 'use' ? C.blue : C.mag;
        const v = typeof ev.event.value === 'object' ? JSON.stringify(ev.event.value) : String(ev.event.value);
        console.log(`${col}  ◆ ${ev.event.kind.toUpperCase().padEnd(4)} ${ev.event.key} = ${v.slice(0, 200)}${ev.event.note ? C.dim + '  (' + ev.event.note + ')' : ''}${C.r}`);
      }
    },
  });
  process.on('SIGINT', () => { console.log('\nHủy…'); h.cancel(); });
  const run = await h.done;
  const reportFile = path.join(RUNS_DIR, `${run.id}.html`);
  fs.writeFileSync(reportFile, renderReport(run), 'utf8');
  console.log(`\n${run.state === 'pass' ? C.green : C.red}${C.b}${run.state.toUpperCase()}${C.r}  report: ${reportFile}`);
  stopAllManaged();
  process.exit(run.state === 'pass' ? 0 : 1);
}

main().catch(e => { console.error(`${C.red}✗ ${(e as Error).message}${C.r}`); stopAllManaged(); process.exit(2); });
