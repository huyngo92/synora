import {exportMasterAllure,masterAllurePath} from './allure';
// ─────────────────────────────────────────────────────────────────────────────
// Engine — load/validate kịch bản, lập plan (đường đi + data), chạy tuần tự.
// ─────────────────────────────────────────────────────────────────────────────

import * as fs   from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';
import { createHash } from 'node:crypto';
import { reviewedExecution, checkReviewedNative } from './reviewed';
import {
  Scenario, StepDef, OutputRule, Plan, PlanStep, ToolResolution, ToolId, ALL_TOOLS,
  RunRecord, StepResult, DataEvent, RunEvent, ToolSettings,
} from './types';
import { TemplateContext, ResolveTrace, resolveDeep, collectRefs, evalCondition, getPath } from './template';
import { ADAPTERS, ToolArtifacts, Cancellation } from './adapters';
import { loadToolSettings, isServerTool, checkAlive, startServer, waitAlive, TOOL_META, MASTER_DIR } from './tools';

export const SCENARIOS_DIR = path.join(MASTER_DIR, 'scenarios');
// Thẻ môi trường + active/inactive lưu trong file kịch bản (dùng chung các tool Synora)
// eslint-disable-next-line @typescript-eslint/no-var-requires
export const SuiteMeta = require('@synora-test/core/suite-meta');
export const RUNS_DIR      = path.join(MASTER_DIR, 'runs');
for(const dir of [SCENARIOS_DIR,RUNS_DIR]) {fs.mkdirSync(dir,{recursive:true,mode:0o700}); if(!fs.lstatSync(dir).isDirectory() || fs.realpathSync(dir)!==dir) throw new Error('Unsafe project directory');}

// ── Scenario I/O ──────────────────────────────────────────────────────────────

export interface ScenarioListItem {
  file: string; name: string; description?: string; steps: number; mtime: string; error?: string;
  env: string[]; envInferred: boolean; active: boolean; owner: string[];
}

/** Thẻ môi trường: `env:` khai báo → `vars.env` → đoán từ tên file */
function scenarioEnv(s: Scenario | undefined, file: string): { env: string[]; envInferred: boolean } {
  const declared = SuiteMeta.cleanEnv(s?.env ?? []);
  if (declared.length) return { env: declared, envInferred: false };
  const v = s?.vars?.env;
  if (typeof v === 'string' && !v.includes('${')) return { env: SuiteMeta.cleanEnv([v]), envInferred: true };
  return { env: SuiteMeta.inferEnv(file, s?.name), envInferred: true };
}

export function listScenarioFiles(): ScenarioListItem[] {
  return fs.readdirSync(SCENARIOS_DIR)
    .filter(f => /^[-A-Za-z0-9_.]+\.ya?ml$/i.test(f) && !f.startsWith('_') && safeScenarioFile(path.join(SCENARIOS_DIR,f)))
    .map(f => {
      const fp = path.join(SCENARIOS_DIR, f);
      const mtime = fs.statSync(fp).mtime.toISOString();
      try {
        const s = yaml.load(fs.readFileSync(fp, 'utf8')) as Scenario;
        const owner = SuiteMeta.cleanOwner(s?.owner ?? []);
        return { file: f, name: s?.name ?? f, description: s?.description, steps: s?.steps?.length ?? 0, mtime, ...scenarioEnv(s, f), active: s?.active !== false, owner };
      } catch (e) {
        return { file: f, name: f, steps: 0, mtime, error: (e as Error).message, env: SuiteMeta.inferEnv(f), envInferred: true, active: true, owner: [] };
      }
    })
    .sort((a, b) => a.file.localeCompare(b.file));
}

function safeScenarioFile(f:string):boolean {try{const st=fs.lstatSync(f);return st.isFile()&&st.nlink===1&&st.size<=1024*1024&&fs.realpathSync(f)===f;}catch{return false;}}
export function scenarioPath(file: string): string {
  if (!/^[-A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(file)) throw new Error('Invalid scenario filename');
  const base = file;
  const withExt = /\.ya?ml$/i.test(base) ? base : `${base}.yml`;
  const f = path.join(SCENARIOS_DIR, withExt); try {fs.lstatSync(f); if(!safeScenarioFile(f)) throw new Error('Unsafe scenario file');} catch(e:any) {if(e.code!=='ENOENT')throw e;} return f;
}

export function readScenarioText(file: string): string {
  const fp = scenarioPath(file);
  if (!fs.existsSync(fp)) throw new Error(`Không thấy kịch bản ${file}`);
  return fs.readFileSync(fp, 'utf8');
}

export function parseScenario(text: string): Scenario {
  if(Buffer.byteLength(text)>1024*1024) throw new Error('Scenario exceeds size limit');
  const s = yaml.load(text) as Scenario;
  const seen=new WeakSet(); let count=0; function inspect(v:any,depth=0){if(++count>100000||depth>40)throw new Error('Scenario structure exceeds limit'); if(v&&typeof v==='object'){if(seen.has(v))throw new Error('Repeated YAML references are unsupported'); seen.add(v); for(const [k,val] of Object.entries(v)){if(['__proto__','constructor','prototype'].includes(k))throw new Error('Reserved key'); inspect(val,depth+1);}}} inspect(s);
  if (!s || typeof s !== 'object' || !Array.isArray(s.steps) || s.steps.length > 1000) throw new Error('YAML rỗng hoặc không phải object');
  return s;
}

// ── Plan ──────────────────────────────────────────────────────────────────────

const reservedContextKey=(key:string)=>['__proto__','prototype','constructor'].includes(key.toLowerCase());
function outputNames(step: StepDef): string[] {
  if (step.tool === 'set') {
    const w = step.with ?? {};
    const vals = (w.vars && typeof w.vars === 'object') ? w.vars as object : w;
    return [...new Set([...Object.keys(vals), ...Object.keys(step.outputs ?? {})])];
  }
  return Object.keys(step.outputs ?? {});
}

export function resolveTools(
  scenario: Scenario, settings: ToolSettings, runOverrides: Partial<Record<ToolId, boolean>> = {},
): ToolResolution[] {
  const used = new Set((scenario.steps ?? []).map(s => s.tool));
  return ALL_TOOLS.map(id => {
    if (runOverrides[id] !== undefined) return { id, enabled: !!runOverrides[id], source: 'run' as const, used: used.has(id) };
    if (scenario.tools?.[id] !== undefined) return { id, enabled: !!scenario.tools[id], source: 'scenario' as const, used: used.has(id) };
    return { id, enabled: settings[id]?.enabled !== false, source: 'global' as const, used: used.has(id) };
  });
}

export function buildPlan(
  scenario: Scenario, runOverrides: Partial<Record<ToolId, boolean>> = {}, settings: ToolSettings = loadToolSettings(),
): Plan {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (scenario.active === false) errors.push('Scenario is inactive');
  if (!scenario.name) errors.push('Thiếu "name"');
  if (!Array.isArray(scenario.steps) || !scenario.steps.length) errors.push('Thiếu "steps" (danh sách bước)');

  const tools = resolveTools(scenario, settings, runOverrides);
  const toolOn = new Map(tools.map(t => [t.id, t.enabled]));

  // Biến nào sẽ có từ đâu (theo thứ tự)
  const producerOfVar = new Map<string, string>();
  for (const k of Object.keys(scenario.vars ?? {})) {
    if (reservedContextKey(k)) errors.push('Reserved context variable name');
    producerOfVar.set(k, 'init');
  }

  const seenIds = new Set<string>();
  const steps: PlanStep[] = [];
  const dataEdges: Plan['dataEdges'] = [];

  (scenario.steps ?? []).forEach((step, index) => {
    const id = step?.id ?? `step${index + 1}`;
    if (typeof step?.id !== 'string' || !/^[-A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/.test(step.id)) errors.push('Invalid step ID');
    if (!step?.id) errors.push(`Step #${index + 1} thiếu "id"`);
    if (reservedContextKey(String(id))) errors.push('Reserved step ID');
    if (seenIds.has(id)) errors.push(`Trùng id step "${id}"`);
    seenIds.add(id);
    if (Object.hasOwn(step ?? {}, 'provider')) errors.push('Named providers require the trusted programmatic API');
    if (step?.tool === 'shell') errors.push('Shell steps are unsupported');
    if (!ALL_TOOLS.includes(step?.tool)) errors.push(`Step "${id}": tool "${step?.tool}" không hợp lệ (${ALL_TOOLS.join('/')})`);

    let enabled = true;
    let disabledReason: string | undefined;
    if (step?.enabled === false) { enabled = false; disabledReason = 'step.enabled = false'; }
    else if (step?.tool && toolOn.get(step.tool) === false) {
      enabled = false;
      const t = tools.find(x => x.id === step.tool)!;
      disabledReason = `tool ${step.tool} đang tắt (${t.source})`;
    }

    // Child result contracts deliberately omit raw response bodies and DB rows.
    // Detect incompatible outputs before any earlier step can mutate a target.
    if (enabled && step) {
      if (step.tool === "database" && step.with?.vars !== undefined &&
          (typeof step.with.vars !== "object" || step.with.vars === null ||
           Array.isArray(step.with.vars) || Object.keys(step.with.vars).length > 0)) {
        errors.push("Database runtime variable overrides are unsupported; declare a dataset in the child project");
      }
      for (const output of Object.values(step.outputs ?? {})) {
        if (typeof output === "string" || !output || typeof output !== "object") continue;
        const from = output.from ?? (output.regex ? "log" : step.tool === "api" ? "response" : step.tool === "database" ? "rows" : "log");
        if (from === "rows") errors.push("Raw database row extraction is unsupported by the standalone child result contract");
        if (from === "response" && !["status", "response.status", "request.method"].includes(output.path ?? "data")) {
          errors.push("Raw API response extraction is unsupported; use normalized status or request method");
        }
      }
    }

    const refs = collectRefs([step?.with ?? {}, step?.when ?? '']);
    const inputs: PlanStep['inputs'] = [];
    for (const ref of refs) {
      let from = '?';
      if (ref.startsWith('steps.')) {
        const src = ref.split('.')[1];
        from = seenIds.has(src) && src !== id ? src : '?';
        if (from === '?') errors.push(`Step "${id}" tham chiếu ${ref} nhưng step "${src}" không đứng trước`);
      } else {
        const k = ref.slice(5).split(/[.[]/)[0];
        from = producerOfVar.get(k) ?? '?';
        if (from === '?') warnings.push(`Step "${id}" dùng ${ref} chưa có nguồn (không có trong vars/outputs trước đó) — cần fallback "| giá trị"`);
      }
      inputs.push({ ref, from });
      if (from !== '?' && from !== 'init') dataEdges.push({ from, to: id, key: ref });
    }
    const outs = outputNames(step ?? ({} as StepDef));
    if (outs.some(reservedContextKey)) errors.push('Reserved output name');
    if (enabled) for (const o of outs) producerOfVar.set(o, id);
    else for (const o of outs) if (!producerOfVar.has(o)) producerOfVar.set(o, id);

    steps.push({
      id, name: step?.name ?? id, tool: step?.tool, index, enabled, disabledReason,
      when: step?.when, outputs: outs, inputs,
    });
  });

  // Cảnh báo: step chạy nhưng dữ liệu phụ thuộc step bị tắt
  for (const s of steps) {
    if (!s.enabled) continue;
    for (const inp of s.inputs) {
      const src = steps.find(x => x.id === inp.from);
      if (src && !src.enabled) warnings.push(`Step "${s.id}" cần ${inp.ref} từ "${src.id}" nhưng "${src.id}" bị tắt → sẽ SKIP nếu không có fallback`);
    }
  }

  return { scenarioName: scenario.name ?? '(chưa đặt tên)', steps, tools, dataEdges, warnings, errors };
}

/** Validate selection before any adapter or server readiness callback. */
export function selectPlan(plan: Plan, only?: string[]): Plan {
  const enabled = new Set(plan.steps.filter(s => s.enabled).map(s => s.id));
  if (!enabled.size) plan.errors.push('No runnable scenario steps');
  if (only !== undefined) {
    if (!Array.isArray(only) || !only.length || only.some(id => typeof id !== 'string' || !enabled.has(id)) || new Set(only).size !== only.length) {
      plan.errors.push('Selection must contain unique enabled step IDs');
    } else {
      for (const step of plan.steps) if (!only.includes(step.id) && step.enabled) {
        step.enabled = false; step.disabledReason = 'Not selected';
      }
    }
  }
  return plan;
}

// ── Output extraction ─────────────────────────────────────────────────────────

function normRule(r: string | OutputRule): OutputRule {
  return typeof r === 'string' ? { from: 'log', regex: r } : r;
}

function extractOutput(rule: OutputRule, tool: ToolId, art: ToolArtifacts): { value: unknown; note: string } {
  const from = rule.from ?? (rule.regex ? 'log' : tool === 'api' ? 'response' : tool === 'database' ? 'rows' : tool === 'http' ? 'body' : tool === 'shell' ? 'json' : 'log');

  if (from === 'log') {
    if (!rule.regex) return { value: undefined, note: 'thiếu regex' };
    const re = new RegExp(rule.regex);
    const lines = rule.last ? [...art.lines].reverse() : art.lines;
    for (const l of lines) {
      const m = l.match(re);
      if (m) return { value: m[rule.group ?? (m.length > 1 ? 1 : 0)], note: `log /${rule.regex}/` };
    }
    return { value: undefined, note: `log không khớp /${rule.regex}/` };
  }

  if (from === 'response') {
    const rs = art.apiResults ?? [];
    const q = (rule.request ?? '').toLowerCase();
    const cands = q ? rs.filter(r => r.name.toLowerCase().includes(q) || r.path.toLowerCase().includes(q)) : rs;
    const hit = rule.last === false ? cands[0] : cands[cands.length - 1];
    if (!hit) return { value: undefined, note: `không có request khớp "${rule.request ?? ''}"` };
    // path mặc định đi vào response; cho phép "request.data.x" / "response.headers.y"
    const p = rule.path ?? 'data';
    const v = /^(request|response)\b/.test(p) ? getPath(hit, p) : getPath(hit.response, p.startsWith('data') || p.startsWith('status') || p.startsWith('headers') ? p : `data.${p}`);
    return { value: v, note: `response "${hit.name}" → ${p}` };
  }

  if (from === 'rows') {
    const scripts = art.dbScripts ?? [];
    const q = (rule.script ?? '').toLowerCase();
    const sc = q ? scripts.filter(s => s.id.toLowerCase().includes(q)) : scripts;
    const script = sc[sc.length - 1];
    if (!script) return { value: undefined, note: `không có script khớp "${rule.script ?? ''}"` };
    const stmts = script.steps ?? [];
    const stmt = rule.stmt !== undefined
      ? stmts[rule.stmt < 0 ? stmts.length + rule.stmt : rule.stmt]
      : [...stmts].reverse().find(s => s.rows?.length);
    if (!stmt) return { value: undefined, note: `script ${script.id} không có statement trả rows` };
    const row = stmt.rows[rule.row ?? 0];
    if (!row) return { value: undefined, note: `statement không có row ${rule.row ?? 0}` };
    if (!rule.column) return { value: row, note: `rows ${script.id}[${rule.row ?? 0}]` };
    const col = Object.keys(row).find(k => k.toLowerCase() === rule.column!.toLowerCase());
    return { value: col ? row[col] : undefined, note: `rows ${script.id}[${rule.row ?? 0}].${rule.column}` };
  }

  if (from === 'json') {
    try { return { value: getPath(JSON.parse((art.stdout ?? '').trim()), rule.path), note: `stdout JSON → ${rule.path ?? '.'}` }; }
    catch { return { value: undefined, note: 'stdout không phải JSON' }; }
  }
  if (from === 'body')   return { value: getPath(art.http?.body, rule.path), note: `body → ${rule.path ?? '.'}` };
  if (from === 'status') return { value: art.http?.status, note: 'http status' };
  if (from === 'header') return { value: art.http?.headers[(rule.name ?? '').toLowerCase()], note: `header ${rule.name}` };
  return { value: undefined, note: `from "${from}" không hỗ trợ` };
}

// ── Run execution ─────────────────────────────────────────────────────────────

export interface RunOptions {
  scenario: Scenario;
  scenarioFile?: string;
  trigger: RunRecord['trigger'];
  toolOverrides?: Partial<Record<ToolId, boolean>>;
  varOverrides?: Record<string, unknown>;
  /** Chỉ chạy các step này (theo id); các step khác = skip */
  only?: string[];
  /** Id định trước (run đã vào hàng đợi từ trước) */
  id?: string;
  queuedAt?: string;
  emit(ev: RunEvent): void;
}

export interface RunHandle {
  run: RunRecord;
  cancel(): void;
  done: Promise<RunRecord>;
}

export function makeRunId(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${Math.random().toString(36).slice(2, 5)}`;
}

export function saveRun(run: RunRecord): void {
  try { if(exportMasterAllure(RUNS_DIR,run))run.allureReportPath=masterAllurePath(RUNS_DIR,run); } catch { /* report failure does not change execution verdict */ }
  try { fs.writeFileSync(path.join(RUNS_DIR, `${run.id}.json`), JSON.stringify(run), {encoding:'utf8',mode:0o600}); } catch { /* ignore */ }
}

export interface RunDependencies {
  adapters?: Partial<typeof ADAPTERS>;
  settings?: ToolSettings;
  serverReady?: (tool: ToolId) => Promise<boolean>;
  persist?: (run: RunRecord) => void;
}

export function startRun(opts: RunOptions, deps: RunDependencies = {}): RunHandle {
  const { scenario, emit } = opts;
  const settings = deps.settings ?? loadToolSettings();
  const plan = selectPlan(buildPlan(scenario, opts.toolOverrides, settings), opts.only);
  const digest = createHash('sha256').update(JSON.stringify(scenario)).digest('hex');
  let reviewedDigest: string | undefined;
  if (reviewedExecution && plan.steps.some(s=>s.disabledReason?.includes('(global)')&&(!opts.only||opts.only.includes(s.id))))plan.errors.push('Reviewed tool disabled in local settings');
  if (reviewedExecution) { try { reviewedDigest = checkReviewedNative(opts.scenarioFile, scenario, opts.only, opts.toolOverrides, opts.varOverrides); } catch { plan.errors.push('Reviewed scenario or selection denied'); } }
  if(Object.keys(opts.varOverrides??{}).some(reservedContextKey))plan.errors.push('Reserved context override name');
  const id = opts.id ?? makeRunId();
  const startedAt = new Date().toISOString();

  const run: RunRecord = {
    id, scenarioName: scenario.name, scenarioFile: opts.scenarioFile, state: 'running', startedAt,
    trigger: opts.trigger, plan, queuedAt: opts.queuedAt,
    provenance: {engine:'native', scenarioSha256:reviewedDigest ?? digest, selectedSteps:plan.steps.filter(s=>s.enabled).map(s=>s.id), reviewed:Boolean(reviewedDigest)},
    options: { toolOverrides: opts.toolOverrides, vars: opts.varOverrides, only: opts.only },
    steps: plan.steps.map(ps => ({
      id: ps.id, name: ps.name, tool: ps.tool, attempt: 0, outputs: {}, lines: [],
      status: ps.enabled ? 'pending' : ps.disabledReason==='Not selected'?'skip':'disabled', reason: ps.disabledReason,
    })),
    context: { vars: {}, steps: {} },
    data: [],
    log: [],
  };

  let cancelled = false;
  let cancelHooks: Array<() => void> = [];
  const cancellation: Cancellation = {
    get cancelled() { return cancelled; },
    onCancel(fn) { cancelHooks.push(fn); },
  };

  const runLog = (line: string) => {
    const l = `[${new Date().toLocaleTimeString('vi-VN')}] ${line}`;
    run.log.push(l);
    emit({ type: 'run-log', line: l });
  };
  const data = (ev: Omit<DataEvent, 'ts'>) => {
    const full: DataEvent = { ts: new Date().toISOString(), ...ev };
    run.data.push(full);
    emit({ type: 'data', event: full });
  };

  const tctx: TemplateContext = { vars: run.context.vars, steps: run.context.steps, run: { id, startedAt } };

  const done = (async (): Promise<RunRecord> => {
    emit({ type: 'snapshot', run });
    if (plan.errors.length) {
      plan.errors.forEach(e => runLog(`✗ ${e}`));
      run.state = 'fail';
      return finish();
    }

    // Biến khởi tạo (vars + override khi chạy) — được resolve template (VD ${random:6})
    const initVars = { ...(scenario.vars ?? {}), ...(opts.varOverrides ?? {}) };
    for (const [k, v] of Object.entries(initVars)) {
      const val = resolveDeep(v, tctx);
      run.context.vars[k] = val;
      data({ stepId: null, key: `vars.${k}`, value: val, kind: 'init', note: opts.varOverrides && k in opts.varOverrides ? 'override khi chạy' : 'scenario.vars' });
    }

    const toolLine = plan.tools.filter(t => t.used).map(t => `${t.id}:${t.enabled ? 'ON' : 'OFF'}(${t.source})`).join('  ');
    runLog(`▶ ${scenario.name} — ${plan.steps.filter(s => s.enabled).length}/${plan.steps.length} step bật · tool ${toolLine}`);

    // Chuẩn bị server cho tool được bật và có step cần chạy
    const neededServers = [...new Set(plan.steps.filter(s => s.enabled && isServerTool(s.tool)).map(s => s.tool))];
    const deadServers = new Set<ToolId>();
    for (const tool of neededServers) {
      if (!isServerTool(tool)) continue;
      if (deps.serverReady) { if (!await deps.serverReady(tool)) deadServers.add(tool); continue; }
      if (await checkAlive(tool)) { runLog(`✓ ${tool} server sẵn sàng (:${TOOL_META[tool].port})`); continue; }
      if (settings[tool]?.autoStart === false) { runLog(`✗ ${tool} server chưa chạy (autoStart tắt)`); deadServers.add(tool); continue; }
      runLog(`… ${tool} server chưa chạy — đang khởi động`);
      const st = await startServer(tool);
      runLog(`  ${st.message}`);
      const alive = st.ok && await waitAlive(tool);
      runLog(alive ? `✓ ${tool} server đã lên` : `✗ ${tool} server không lên được`);
      if (!alive) deadServers.add(tool);
    }

    let stopped = false;
    for (let i = 0; i < plan.steps.length; i++) {
      const ps = plan.steps[i];
      const def = scenario.steps[i];
      const res = run.steps[i];
      if (cancelled) { if (res.status === 'pending') res.status = 'cancelled'; continue; }
      if (!ps.enabled) { emit({ type: 'step-done', stepId: ps.id, step: res }); continue; }
      if (stopped) { res.status = 'skip'; res.reason = 'dừng do step trước fail'; emit({ type: 'step-done', stepId: ps.id, step: res }); continue; }
      if (opts.only?.length && !opts.only.includes(ps.id)) { res.status = 'skip'; res.reason = 'Not selected'; emit({ type: 'step-done', stepId: ps.id, step: res }); continue; }

      const ok = await runStep(def, res, deadServers);
      if (!ok && !def.continueOnError && scenario.stopOnFailure !== false) stopped = true;
    }

    if (cancelled) run.state = 'cancelled';
    else run.state = run.steps.some(s => s.status === 'fail') || !run.steps.some(s=>s.status==='pass') || (reviewedExecution && plan.steps.some((s,i)=>s.enabled&&run.steps[i].status!=='pass')) ? 'fail' : 'pass';
    return finish();
  })();

  async function runStep(def: StepDef, res: StepResult, deadServers: Set<ToolId>): Promise<boolean> {
    const stepLog = (line: string) => {
      res.lines.push(line);
      if (res.lines.length > 5000) res.lines.shift();
      emit({ type: 'step-log', stepId: res.id, line });
    };
    const finishStep = (status: StepResult['status'], reason?: string) => {
      res.status = status;
      if (reason) res.reason = reason;
      res.endedAt = new Date().toISOString();
      if (res.startedAt) res.durationMs = Date.parse(res.endedAt) - Date.parse(res.startedAt);
      emit({ type: 'step-done', stepId: res.id, step: { ...res, lines: [] } });
      runLog(`${status === 'pass' ? '✓' : status === 'skip' ? '⏭' : '✗'} ${res.id} [${res.tool}] ${status.toUpperCase()}${res.summary ? ' · ' + res.summary : ''}${reason && reason !== res.summary ? ' · ' + reason : ''}`);
    };

    // when
    if (def.when) {
      const tr: ResolveTrace = { used: [], missing: [] };
      const ok = evalCondition(def.when, tctx, tr);
      if (!ok) { finishStep('skip', `when sai: ${def.when}`); return true; }
    }

    // Resolve input
    const trace: ResolveTrace = { used: [], missing: [] };
    const resolved = resolveDeep(def.with ?? {}, tctx, trace);
    res.resolvedWith = resolved;
    for (const u of trace.used) data({ stepId: res.id, key: u.ref, value: u.value, kind: 'use' });
    if (trace.missing.length) {
      for (const m of trace.missing) data({ stepId: res.id, key: m, value: null, kind: 'miss', note: 'không có giá trị' });
      const fromDisabled = trace.missing.some(m => {
        const src = run.plan.dataEdges.find(e => e.to === res.id && e.key === m)?.from;
        const st = run.steps.find(s => s.id === src);
        return st && (st.status === 'disabled' || st.status === 'skip' || st.status === 'fail');
      });
      if (fromDisabled) { finishStep('skip', `thiếu input do step nguồn tắt/skip/fail: ${trace.missing.join(', ')}`); return true; }
      res.startedAt = new Date().toISOString();
      finishStep('fail', `thiếu input: ${trace.missing.join(', ')}`);
      return false;
    }

    if (deadServers.has(def.tool)) {
      res.startedAt = new Date().toISOString();
      finishStep('fail', `${def.tool} server không chạy`);
      return false;
    }

    const retryCount = typeof def.retry === 'number' ? def.retry : def.retry?.count ?? 0;
    const retryDelay = typeof def.retry === 'object' ? def.retry.delaySec ?? 3 : 3;

    for (let attempt = 1; attempt <= retryCount + 1; attempt++) {
      res.attempt = attempt;
      res.status = 'running';
      res.startedAt = res.startedAt && attempt > 1 ? res.startedAt : new Date().toISOString();
      res.outputs = {};
      emit({ type: 'step-start', stepId: res.id, step: { ...res, lines: [] } });
      if (attempt > 1) stepLog(`──── retry ${attempt - 1}/${retryCount} ────`);

      // Mỗi attempt có cancel riêng (timeout) nhưng cũng nghe cancel toàn run
      let stepCancelled = false;
      const hooks: Array<() => void> = [];
      const stepCancel: Cancellation = {
        get cancelled() { return cancelled || stepCancelled; },
        onCancel(fn) { if (cancelled || stepCancelled) fn(); else hooks.push(fn); },
      };
      const notify = () => { for (const h of hooks.splice(0)) { try { h(); } catch { /**/ } } };
      cancellation.onCancel(notify);
      let timer: NodeJS.Timeout | undefined;
      if (def.timeout) {
        timer = setTimeout(() => { stepCancelled = true; stepLog(`⏱ timeout ${def.timeout}s — hủy`); notify(); }, def.timeout * 1000);
      }

      let pass = false;
      let failReason: string | undefined;
      try {
        const out = await (deps.adapters?.[def.tool] ?? ADAPTERS[def.tool])({ stepId: res.id, with: resolved, vars: run.context.vars, log: stepLog, cancel: stepCancel });
        res.summary = out.summary;
        res.reportUrl = out.reportUrl;
        res.subRunId = out.subRunId;
        if (out.resolvedRequest) res.resolvedWith = { ...resolved, _request: out.resolvedRequest };
        pass = out.pass && !stepCancelled && !cancelled;
        if (!pass) failReason = stepCancelled ? `timeout ${def.timeout}s` : out.summary;

        // Outputs
        const outRules: Record<string, OutputRule> = {};
        if (def.tool === 'set' && out.artifacts.values) {
          if(Object.keys(out.artifacts.values).some(reservedContextKey))throw new Error('Reserved output name');
          for (const [k, v] of Object.entries(out.artifacts.values)) res.outputs[k] = v;
        }
        for (const [k, r] of Object.entries(def.outputs ?? {})) outRules[k] = normRule(r);
        const missingOut: string[] = [];
        const notes: Record<string, string> = {};
        for (const k of Object.keys(res.outputs)) notes[k] = 'set';
        for (const [k, rule] of Object.entries(outRules)) {
          const { value, note } = extractOutput(rule, def.tool, out.artifacts);
          const isDefault = (value === undefined || value === null) && rule.default !== undefined;
          const final = isDefault ? rule.default : value;
          if (final === undefined || final === null) {
            data({ stepId: res.id, key: `steps.${res.id}.${k}`, value: null, kind: 'miss', note });
            if (rule.required !== false) missingOut.push(k);
            continue;
          }
          res.outputs[k] = final;
          notes[k] = isDefault ? `default (${note})` : note;
        }
        if (pass && missingOut.length) { pass = false; failReason = `không trích được output: ${missingOut.join(', ')}`; }
        if (pass) for (const [k, v] of Object.entries(res.outputs)) {
          const note = notes[k];
          data({ stepId: res.id, key: `steps.${res.id}.${k}`, value: v, kind: 'set', note });
          run.context.vars[k] = v;
          data({ stepId: res.id, key: `vars.${k}`, value: v, kind: 'set', note: `← steps.${res.id}.${k}` });
        }
        run.context.steps[res.id] = { ...(pass ? res.outputs : {}), status: pass ? 'pass' : 'fail' };
      } catch (e) {
        pass = false;
        failReason = (e as Error).message;
        stepLog(`[master] ✗ ${failReason}`);
      } finally {
        if (timer) clearTimeout(timer);
        cancelHooks = cancelHooks.filter(h => h !== notify);
      }

      if (cancelled) { finishStep('cancelled'); return false; }
      if (stepCancelled) { pass = false; failReason = `timeout ${def.timeout}s`; }
      if (pass) { finishStep('pass'); return true; }
      if (attempt <= retryCount) {
        stepLog(`[master] fail: ${failReason} — thử lại sau ${retryDelay}s`);
        await new Promise(r => setTimeout(r, retryDelay * 1000));
        if (cancelled) { finishStep('cancelled'); return false; }
        continue;
      }
      run.context.steps[res.id] = { ...(run.context.steps[res.id] ?? {}), status: 'fail' };
      finishStep('fail', failReason);
      return false;
    }
    return false;
  }

  function finish(): RunRecord {
    run.endedAt = new Date().toISOString();
    for (const s of run.steps) if (s.status === 'pending') s.status = cancelled ? 'cancelled' : 'skip';
    runLog(`■ Kết thúc: ${run.state.toUpperCase()} (${Math.round((Date.parse(run.endedAt) - Date.parse(run.startedAt)) / 1000)}s)`);
    (deps.persist ?? saveRun)(run);
    return run;
  }

  return {
    run,
    cancel() {
      if (cancelled) return;
      cancelled = true;
      const hooks = cancelHooks;
      cancelHooks = [];
      hooks.forEach(h => { try { h(); } catch { /**/ } });
    },
    done,
  };
}
