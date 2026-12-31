/**
 * server.ts — Synora Runner v2   (http://localhost:7736)
 *
 * Kịch bản YAML tuần tự xuyên suốt các tool (api / web / database / shell / http …),
 * data truyền giữa các bước qua context. Không còn UI kéo thả.
 *
 * Tools
 *   GET    /api/tools                     → trạng thái bật/tắt + server alive
 *   PATCH  /api/tools/:id                 → { enabled?, autoStart? } (lưu config/tools.json)
 *   POST   /api/tools/:id/start|stop      → bật/tắt sub-runner server
 *   GET    /api/tools/:id/logs            → log server do master spawn
 *   GET    /api/tools/:id/items           → collection/suite có sẵn (gợi ý khi viết YAML)
 * Scenarios
 *   GET    /api/scenarios                 → danh sách file scenarios/*.yml
 *   GET    /api/scenarios/:file           → { text, plan }
 *   PUT    /api/scenarios/:file           → lưu { text } (kiểm tra YAML hợp lệ)
 *   DELETE /api/scenarios/:file
 *   POST   /api/plan                      → { text | file, toolOverrides } → plan (đường đi + data)
 * Runs
 *   POST   /api/runs                      → { file | text, toolOverrides?, vars?, only? } → { id }
 *   GET    /api/runs                      → lịch sử (mới nhất trước)
 *   GET    /api/runs/:id                  → RunRecord đầy đủ
 *   GET    /api/runs/:id/stream           → SSE (snapshot, step-*, data, run-log, run-done)
 *   DELETE /api/runs/:id                  → hủy
 *   GET    /api/runs/:id/report           → HTML report
 *   GET    /api/runs/:id/brief            → tóm tắt (dạng 1 dòng lịch sử)
 * History (giao diện mới — Synora Runner UI)
 *   GET    /api/history                   → { runs, maxParallel, running, queued }
 *   DELETE /api/history/:id               → xoá 1 run đã kết thúc (runs/<id>.json)
 *   POST   /api/history/delete            → { ids } | { all: true }
 *
 * Tối đa MASTER_MAX_PARALLEL (mặc định 5) kịch bản chạy cùng lúc, run thêm vào hàng đợi.
 * Schedules
 *   GET/POST /api/schedules · PATCH/DELETE /api/schedules/:id
 */

import * as fs   from 'fs';
import * as path from 'path';
import { createHash } from 'node:crypto';
import { aiRunId, strictKeys, checkedMasterPolicy, loadAiScenario, aiRunSummary, aiRunDependencies } from './ai-full';
import express, { Request, Response } from 'express';
import { RunRecord, RunEvent, ToolId, ALL_TOOLS, ScheduledJob, Scenario } from './types';
import {
  listTools, saveToolSettings, startServer, stopServer, serverLogs, isServerTool, httpJson, toolBaseUrl,
  stopAllManaged, MASTER_DIR, schedulesAllowed,
} from './tools';
import {
  listScenarioFiles, readScenarioText, parseScenario, scenarioPath, buildPlan, startRun, RunHandle, RUNS_DIR, saveRun, makeRunId, SuiteMeta, RunDependencies,
} from './engine';
import { prepareExecution, executeMasterRun } from './execution';
import { reviewedExecution, reviewedEntry } from './reviewed';
import { renderReport, sendWebhook } from './report';
import {exportMasterAllure,masterAllurePath,terminalMaster} from './allure';
import {generateAllure,removeAllure} from '@synora-test/core/allure';
import { parseCron, cronMatches } from './cron';

const PORT = Number(process.env.MASTER_PORT ?? 7736);
const MAX_PARALLEL = Math.max(1, Number(process.env.MASTER_MAX_PARALLEL ?? 5) || 5);
const {mountStudio,renderPdf}=require('@synora-test/studio');
const {localOnly,confinedFile}=require('@synora-test/core/http');
const PUBLIC_DIR = path.resolve(__dirname, '../public');
const SCHEDULES_FILE = path.join(MASTER_DIR, 'config', 'schedules.json');

// ── Run registry + hàng đợi ───────────────────────────────────────────────────

interface ActiveRun { handle: RunHandle; clients: Set<Response> }
const active = new Map<string, ActiveRun>();

type LaunchParams = {
  scenario: Scenario; file?: string; trigger: RunRecord['trigger'];
  toolOverrides?: Partial<Record<ToolId, boolean>>; vars?: Record<string, unknown>; only?: string[];
  dependencies?: RunDependencies;
};
/** Run đang chờ slot: record giữ chỗ (state 'queued') + client SSE đang chờ */
interface QueuedRun { params: LaunchParams; run: RunRecord; clients: Set<Response>; onStart: Array<(h: RunHandle) => void> }
const queued = new Map<string, QueuedRun>();
const queueOrder: string[] = [];

const runningCount = () => [...active.values()].filter(a => a.handle.run.state === 'running').length;

function loadRun(id: string): RunRecord | null {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(id)) return null;
  const q = queued.get(id);
  if (q) return q.run;
  const a = active.get(id);
  if (a) return a.handle.run;
  const fp = path.join(RUNS_DIR, `${path.basename(id)}.json`);
  if (!confinedFile(RUNS_DIR,fp)) return null;
  try { const r=JSON.parse(fs.readFileSync(fp, 'utf8')) as RunRecord;return reviewedExecution&&!r.provenance?.reviewed?null:r; } catch { return null; }
}

type RunBrief = Omit<RunRecord, 'steps' | 'data' | 'log' | 'plan' | 'context'> & { counts: Record<string, number>; enabledSteps: number; queuePosition?: number };
function brief(r: RunRecord): RunBrief {
  const counts: Record<string, number> = {};
  for (const s of r.steps) counts[s.status] = (counts[s.status] ?? 0) + 1;
  return {
    id: r.id, scenarioName: r.scenarioName, scenarioFile: r.scenarioFile, state: r.state, startedAt: r.startedAt, endedAt: r.endedAt,
    trigger: r.trigger, webhook: r.webhook, provenance:r.provenance, counts, queuedAt: r.queuedAt, options: r.options, allureReportPath:masterAllurePath(RUNS_DIR,r),
    enabledSteps: r.steps.filter(s => s.status !== 'disabled').length,
    queuePosition: r.state === 'queued' ? queueOrder.indexOf(r.id) + 1 : undefined,
  };
}

function listRuns(limit = 50): RunBrief[] {
  const files = fs.readdirSync(RUNS_DIR).filter(f => /^[A-Za-z0-9_-]{1,100}\.json$/.test(f)&&confinedFile(RUNS_DIR,path.join(RUNS_DIR,f))).sort().reverse().slice(0, limit);
  const fromDisk = files.map(f => { try { return JSON.parse(fs.readFileSync(path.join(RUNS_DIR, f), 'utf8')) as RunRecord; } catch { return null; } })
    .filter((r): r is RunRecord => !!r&&(!reviewedExecution||r.provenance?.reviewed===true));
  const live = [...[...queued.values()].map(q => q.run), ...[...active.values()].map(a => a.handle.run)];
  const liveIds = new Set(live.map(r => r.id));
  const all = [...live, ...fromDisk.filter(r => !liveIds.has(r.id))];
  return all.sort((a, b) => (b.queuedAt ?? b.startedAt).localeCompare(a.queuedAt ?? a.startedAt)).slice(0, limit).map(brief);
}

/** Vào hàng đợi; chạy ngay nếu còn slot. Trả id (run có thể chưa bắt đầu). */
function enqueue(params: LaunchParams, onStart?: (h: RunHandle) => void): string {
  let id = makeRunId();
  for(let i=0; loadRun(id); i++){if(i>=100)throw Error('Run id unavailable');id=makeRunId();}
  const queuedAt = new Date().toISOString();
  const prepared = prepareExecution({scenario:params.scenario,scenarioFile:params.file,trigger:params.trigger,only:params.only,toolOverrides:params.toolOverrides,varOverrides:params.vars});
  const plan=prepared.plan;
  const run: RunRecord = {
    id, scenarioName: params.scenario.name, scenarioFile: params.file, state: 'queued', startedAt: queuedAt, queuedAt,
    trigger: params.trigger, plan,
    provenance:{engine:prepared.provider?'providers':'native',scenarioSha256:prepared.digest??createHash('sha256').update(JSON.stringify(params.scenario)).digest('hex'),selectedSteps:plan.steps.filter(s=>s.enabled).map(s=>s.id),reviewed:Boolean(prepared.digest)},
    steps: plan.steps.map(ps => ({ id: ps.id, name: ps.name, tool: ps.tool, attempt: 0, outputs: {}, lines: [], status: ps.enabled ? 'pending' : 'disabled', reason: ps.disabledReason })),
    context: { vars: {}, steps: {} }, data: [], log: [],
    options: { toolOverrides: params.toolOverrides, vars: params.vars, only: params.only },
  };
  queued.set(id, { params, run, clients: new Set(), onStart: onStart ? [onStart] : [] });
  queueOrder.push(id);
  pump();
  return id;
}

function pump(): void {
  while (runningCount() < MAX_PARALLEL && queueOrder.length) {
    const id = queueOrder.shift()!;
    const q = queued.get(id);
    queued.delete(id);
    if (!q || q.run.state !== 'queued') continue;
    let h:RunHandle;
    try { h = launch(q.params, id, q.run.queuedAt, q.clients); } catch {q.run.state='fail';q.run.endedAt=new Date().toISOString();q.run.log.push('Execution review changed while queued');saveRun(q.run);for(const c of q.clients){try{c.write('data: '+JSON.stringify({type:'run-done',run:q.run})+'\n\n');c.end();}catch{}}continue;}
    for (const fn of q.onStart) try { fn(h); } catch { /* ignore */ }
  }
}

function cancelQueued(id: string): boolean {
  const q = queued.get(id);
  if (!q) return false;
  queued.delete(id);
  const i = queueOrder.indexOf(id);
  if (i >= 0) queueOrder.splice(i, 1);
  q.run.state = 'cancelled';
  q.run.endedAt = new Date().toISOString();
  for (const s of q.run.steps) if (s.status === 'pending') s.status = 'cancelled';
  q.run.log.push('[master] Huỷ khi đang chờ trong hàng đợi');
  saveRun(q.run);
  const msg = `data: ${JSON.stringify({ type: 'run-done', run: q.run })}\n\n`;
  for (const c of q.clients) { try { c.write(msg); c.end(); } catch { /**/ } }
  return true;
}

function launch(params: LaunchParams, id?: string, queuedAt?: string, clients: Set<Response> = new Set()): RunHandle {
  const send = (ev: RunEvent) => {
    const msg = `data: ${JSON.stringify(ev)}\n\n`;
    for (const c of clients) { try { c.write(msg); } catch { /* gone */ } }
  };
  const handle = executeMasterRun({
    scenario: params.scenario, scenarioFile: params.file, trigger: params.trigger, id, queuedAt,
    toolOverrides: params.toolOverrides, varOverrides: params.vars, only: params.only, emit: send,
  },params.dependencies);
  active.set(handle.run.id, { handle, clients });
  send({ type: 'snapshot', run: handle.run });
  handle.done.then(async run => {
    const wh = await sendWebhook(reviewedExecution?undefined:params.scenario.webhook, run, `http://localhost:${PORT}/api/runs/${run.id}/report`);
    if (wh) { run.webhook = wh; saveRun(run); }
    send({ type: 'run-done', run: stripLines(run) });
    for (const c of clients) { try { c.end(); } catch { /**/ } }
    // Giữ trong bộ nhớ 10 phút rồi chỉ còn trên disk
    setTimeout(() => active.delete(run.id), 10 * 60 * 1000);
    pump();
  });
  return handle;
}

/** Xoá 1 run đã kết thúc khỏi lịch sử (runs/<id>.json). */
function deleteRun(id: string): 'deleted' | 'active' | 'missing' {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(id)) return 'missing';
  if (queued.has(id)) return 'active';
  const a = active.get(id);
  if (a && a.handle.run.state === 'running') return 'active';
  const fp = path.join(RUNS_DIR, `${path.basename(id)}.json`);
  if (!fs.existsSync(fp)) {if(a){removeAllure(RUNS_DIR,id);active.delete(id);return 'deleted';}return 'missing';}
  try { fs.unlinkSync(fp); } catch { return 'missing'; }
  removeAllure(RUNS_DIR,id);
  active.delete(id);
  return 'deleted';
}

function stripLines(run: RunRecord): RunRecord {
  return { ...run, steps: run.steps.map(s => ({ ...s, lines: [] })) };
}

function bodyScenario(body: { file?: string; text?: string }): { scenario: Scenario; file?: string } {
  if(reviewedExecution){if(!body.file||body.text!==undefined)throw Error('Saved reviewed scenario required');const saved=reviewedEntry(body.file)!;return {scenario:parseScenario(saved.text),file:body.file};}
  if (body.text) return { scenario: parseScenario(body.text), file: body.file };
  if (body.file) return { scenario: parseScenario(readScenarioText(body.file)), file: path.basename(scenarioPath(body.file)) };
  throw new Error('Cần "file" hoặc "text"');
}

// ── Schedules ─────────────────────────────────────────────────────────────────

let schedules: ScheduledJob[] = [];
try { if(!reviewedExecution&&schedulesAllowed()&&confinedFile(MASTER_DIR,SCHEDULES_FILE)) schedules = JSON.parse(fs.readFileSync(SCHEDULES_FILE, 'utf8')); } catch { schedules = []; }
function persistSchedules(): void {
  if(!schedulesAllowed()) throw new Error('Schedules not enabled by manifest');
  fs.mkdirSync(path.dirname(SCHEDULES_FILE), { recursive: true, mode:0o700 });
  if(fs.realpathSync(path.dirname(SCHEDULES_FILE))!==path.dirname(SCHEDULES_FILE))throw new Error('Unsafe config directory');
  try {fs.lstatSync(SCHEDULES_FILE); if(!confinedFile(MASTER_DIR,SCHEDULES_FILE)) throw new Error('Unsafe schedule file');} catch(e:any){if(e.code!=='ENOENT')throw e;}
  fs.writeFileSync(SCHEDULES_FILE, JSON.stringify(schedules, null, 2), {encoding:'utf8',mode:0o600});
}

let lastTickMinute = -1;
if(!reviewedExecution&&schedulesAllowed()) setInterval(() => {
  const now = new Date();
  const minuteKey = Math.floor(now.getTime() / 60000);
  if (minuteKey === lastTickMinute) return;
  lastTickMinute = minuteKey;
  for (const job of schedules) {
    if (!job.enabled) continue;
    const c = parseCron(job.expression);
    if (!c || !cronMatches(c, now)) continue;
    try {
      const { scenario, file } = bodyScenario({ file: job.scenario });
      if (scenario.active === false) { console.log(`[schedule] ${job.scenario} đang tạm tắt — bỏ qua`); continue; }
      const id = enqueue({ scenario, file, trigger: 'schedule' }, h => {
        job.lastRunState = 'running';
        h.done.then(r => { job.lastRunState = r.state; persistSchedules(); });
      });
      job.lastRunAt = now.toISOString();
      job.lastRunId = id;
      job.lastRunState = queued.has(id) ? 'queued' : 'running';
      console.log(`[schedule] ${job.scenario} → run ${id}`);
    } catch (e) {
      console.warn(`[schedule] ${job.scenario}: ${(e as Error).message}`);
    }
  }
  persistSchedules();
}, 15000);

// ── Express ───────────────────────────────────────────────────────────────────

const app = express();
// Explicit case-sensitive route matching avoids case-folding bypasses of policy.
if(reviewedExecution)app.enable('case sensitive routing');
app.disable('x-powered-by');
app.use(localOnly);
app.use(express.json({ limit: '5mb' }));
// Strict owner-controlled mode exposes only reviewed launch, read-only catalog and run cancellation.
app.use((req,res,next)=>{
  if(!reviewedExecution)return next();
  const requestPath=req.path;
  const readOnly=req.method==='GET'||req.method==='HEAD';
  const lower=requestPath.toLowerCase();
  // API routes are an exact allowlist, not a prefix denylist. Reject aliases
  // (case-folds, trailing slash, encoded segments) before any adapter handler.
  if(lower==='/api'||lower.startsWith('/api/')){
    const readPath=['/api/execution-policy','/api/tools','/api/scenarios','/api/runs','/api/history','/api/schedules'].includes(requestPath)
      || /^\/api\/scenarios\/[A-Za-z0-9][A-Za-z0-9_.-]{0,110}\.ya?ml$/i.test(requestPath)&&requestPath.startsWith('/api/scenarios/')
      || /^\/api\/runs\/[-A-Za-z0-9_]{1,100}(?:\/(?:brief|stream|report|pdf|allure))?$/.test(requestPath);
    const allowed=(readOnly&&readPath)||(req.method==='POST'&&['/api/runs','/api/plan'].includes(requestPath))
      ||(req.method==='DELETE'&&/^\/api\/runs\/[-A-Za-z0-9_]{1,100}$/.test(requestPath));
    if(!allowed)return res.status(403).json({error:'Reviewed workspace: operation denied'});
  } else if(!readOnly)return res.status(403).json({error:'Reviewed workspace: operation denied'});
  next();
});
app.get('/assets/master-workbench.css',(_req,res)=>res.sendFile(path.join(PUBLIC_DIR,'assets/master-workbench.css')));
mountStudio(app,{project:MASTER_DIR,toolLabel:'Master Suite',engineLabel:'Orchestration'});
const wrap = (fn: (req: Request, res: Response) => Promise<unknown> | unknown) =>
  async (req: Request, res: Response) => {
    try { await fn(req, res); }
    catch (e) { if (!res.headersSent) res.status(400).json({ error: (e as Error).message }); }
  };

const toolParam = (req: Request): ToolId => {
  const id = req.params.id as ToolId;
  if (!ALL_TOOLS.includes(id)) throw new Error(`Tool không hợp lệ: ${id}`);
  return id;
};

app.get('/api/execution-policy',(_req,res)=>res.json({reviewed:Boolean(reviewedExecution)}));
app.get('/health', (_req, res) => { res.json({ ok: true, version: '1.0.3' }); });

// All Full Access routes are denied unless the shared operator-local policy
// guard authenticates the private AI token and exact Studio/project identity.
// Never publish raw histories, raw inputs, credentials, or config through them.
app.get('/api/ai/identity',(_req,res)=>{
  res.setHeader('Cache-Control','no-store');
  res.json({engine:'master',projectFingerprint:createHash('sha256').update(fs.realpathSync(MASTER_DIR)).digest('hex')});
});
const {createAiFullGuard}=require('@synora-test/core/ai-full');
app.use('/api/ai/full',createAiFullGuard({engine:'master',projectRoot:MASTER_DIR}));
const aiFullRuns=new Set<string>();
const aiWrap=(fn:(req:Request,res:Response)=>unknown|Promise<unknown>)=>async(req:Request,res:Response)=>{
  res.setHeader('Cache-Control','no-store');
  try{await fn(req,res);}catch{if(!res.headersSent)res.status(400).json({error:'AI Full Access request rejected'});}
};
function masterAiPolicy(req:Request){const r=req as Request&{aiFullPolicy?:unknown;aiFullEnvelope?:unknown};return checkedMasterPolicy(r.aiFullPolicy,r.aiFullEnvelope);}
app.post('/api/ai/full/list',aiWrap((req,res)=>{
  const policy=masterAiPolicy(req);
  if(!strictKeys(req.body,['environment'])||req.body.environment!==policy.environment)throw Error('Invalid list request');
  const files=listScenarioFiles().slice(0,500).flatMap(x=>{
    try {const y=loadAiScenario(x.file,policy);return [{file:y.file,sha256:y.sha256,stepIds:y.enabledIds}];}
    catch{return [];}
  });
  res.json({scenarios:files});
}));
app.post('/api/ai/full/run',aiWrap((req,res)=>{
  const policy=masterAiPolicy(req);
  if(!strictKeys(req.body,['file','environment','only','expectedSha256'])||req.body.environment!==policy.environment
    ||typeof req.body.expectedSha256!=='string'||!(/^[0-9a-f]{64}$/).test(req.body.expectedSha256))throw Error('Exact scenario required');
  if(aiFullRuns.size>=200){
    for(const id of aiFullRuns){const r=loadRun(id);if(!r||!['running','queued'].includes(r.state)){aiFullRuns.delete(id);break;}}
    if(aiFullRuns.size>=200)throw Error('AI run capacity exceeded');
  }
  const prepared=loadAiScenario(req.body.file,policy,req.body.only,req.body.expectedSha256);
  const id=enqueue({scenario:prepared.scenario,file:prepared.file,trigger:'api',only:prepared.only,dependencies:aiRunDependencies(policy)});
  aiFullRuns.add(id);
  const r=loadRun(id);if(!r)throw Error('AI run unavailable');
  res.json(aiRunSummary(r));
}));
app.get('/api/ai/full/run/:id/status',aiWrap((req,res)=>{
  masterAiPolicy(req);
  const id=aiRunId(req.params.id);if(!aiFullRuns.has(id))throw Error('Not an AI Full Access run');
  const r=loadRun(id);if(!r)throw Error('AI run unavailable');
  res.json(aiRunSummary(r));
}));
app.delete('/api/ai/full/run/:id',aiWrap((req,res)=>{
  masterAiPolicy(req);
  const id=aiRunId(req.params.id);if(!aiFullRuns.has(id))throw Error('Not an AI Full Access run');
  const r=loadRun(id);if(!r)throw Error('AI run unavailable');
  if(cancelQueued(id))return res.json({id,cancelRequested:true});
  if(r.state==='running'){const item=active.get(id);if(!item)throw Error('AI run unavailable');item.handle.cancel();return res.json({id,cancelRequested:true});}
  return res.json({id,cancelRequested:false});
}));

// Tools
app.get('/api/tools', wrap(async (_req, res) => { res.json(reviewedExecution?ALL_TOOLS.map(id=>({id,label:id,kind:isServerTool(id)?'server':'builtin',enabled:true,alive:false})):await listTools()); }));
app.patch('/api/tools/:id', wrap(async (req, res) => {
  const id = toolParam(req);
  const { enabled, autoStart } = req.body as { enabled?: boolean; autoStart?: boolean };
  const patch: Record<string, unknown> = {};
  if (enabled !== undefined) patch.enabled = !!enabled;
  if (autoStart !== undefined) patch.autoStart = !!autoStart;
  saveToolSettings({ [id]: patch } as never);
  res.json(await listTools());
}));
app.post('/api/tools/:id/start', wrap(async (req, res) => {
  const id = toolParam(req);
  if (!isServerTool(id)) throw new Error(`${id} là tool nội bộ, không có server`);
  res.json(await startServer(id));
}));
app.post('/api/tools/:id/stop', wrap(async (req, res) => {
  const id = toolParam(req);
  if (!isServerTool(id)) throw new Error(`${id} là tool nội bộ, không có server`);
  res.json(stopServer(id));
}));
app.get('/api/tools/:id/logs', wrap(async (req, res) => {
  const id = toolParam(req);
  res.json({ logs: isServerTool(id) ? serverLogs(id) : [] });
}));
app.get('/api/tools/:id/items', wrap(async (req, res) => {
  const id = toolParam(req);
  if (!isServerTool(id)) return res.json([]);
  const base = toolBaseUrl(id);
  if (id === 'api') {
    const r = await httpJson<Array<{ id: string; name: string; environments?: string[] }>>('GET', `${base}/api/collections`, undefined, 4000);
    return res.json(r.data.map(c => ({ id: c.id, name: c.name, meta: (c.environments ?? []).join(', ') })));
  }
  if (id === 'web') {
    const [s, f] = await Promise.all([
      httpJson<Array<{ id: string; name: string; relativePath: string }>>('GET', `${base}/api/suites`, undefined, 4000),
      httpJson<Array<{ id: string; name: string; relativePath: string }>>('GET', `${base}/api/flows`, undefined, 4000),
    ]);
    return res.json([...s.data.map(x => ({ id: x.id, name: x.name, meta: 'suite' })), ...f.data.map(x => ({ id: x.id, name: x.name, meta: 'flow' }))]);
  }
  const r = await httpJson<Array<{ id: string; name: string; count: number }>>('GET', `${base}/api/suites`, undefined, 4000);
  return res.json(r.data.map(x => ({ id: x.id, name: x.name, meta: `${x.count} script` })));
}));

// Scenarios
app.get('/api/scenarios', wrap((_req, res) => { res.json(listScenarioFiles().filter(s=>{if(!reviewedExecution)return true;try{return Boolean(reviewedEntry(s.file));}catch{return false;}})); }));
app.get('/api/scenarios/:file', wrap((req, res) => {
  const text = reviewedExecution?reviewedEntry(req.params.file)!.text:readScenarioText(req.params.file);
  let plan = null; let error: string | undefined;
  try { plan = prepareExecution({scenario:parseScenario(text),scenarioFile:req.params.file,trigger:'ui'}).plan; } catch (e) { error = (e as Error).message; }
  res.json({ file: path.basename(scenarioPath(req.params.file)), text, plan, error, reviewed:Boolean(reviewedExecution) });
}));
app.put('/api/scenarios/:file', wrap((req, res) => {
  const { text } = req.body as { text: string };
  if (typeof text !== 'string') throw new Error('Thiếu text');
  const plan = buildPlan(parseScenario(text)); // throw nếu YAML hỏng
  const fp = scenarioPath(req.params.file);
  fs.writeFileSync(fp, text, {encoding:'utf8',mode:0o600});
  res.json({ ok: true, file: path.basename(fp), plan });
}));
// Thẻ môi trường / owner → ghi vào file kịch bản (env: [...], owner: ...); active: false sửa tay trong file
app.patch('/api/scenarios/:file/meta', wrap((req, res) => {
  const fp = scenarioPath(req.params.file);
  if (!fs.existsSync(fp)) throw new Error('Không thấy file');
  const { env, owner } = req.body as { env?: string[]; owner?: string[] };
  const text = SuiteMeta.writeMeta(fs.readFileSync(fp, 'utf8'), { env, owner });
  parseScenario(text); // không ghi nếu YAML hỏng
  fs.writeFileSync(fp, text, {encoding:'utf8',mode:0o600});
  res.json(listScenarioFiles().find(s => s.file === path.basename(fp)));
}));
app.delete('/api/scenarios/:file', wrap((req, res) => {
  const fp = scenarioPath(req.params.file);
  if (!fs.existsSync(fp)) throw new Error('Không thấy file');
  fs.unlinkSync(fp);
  res.json({ ok: true });
}));
app.post('/api/plan', wrap((req, res) => {
  if(reviewedExecution&&!strictKeys(req.body,['file','only','toolOverrides','vars']))throw Error('Reviewed plan request denied');
  const { scenario,file } = bodyScenario(req.body);
  res.json(prepareExecution({scenario,scenarioFile:file,trigger:'ui',toolOverrides:req.body.toolOverrides,varOverrides:req.body.vars,only:req.body.only}).plan);
}));

// Runs
app.post('/api/runs', wrap((req, res) => {
  if(reviewedExecution && !strictKeys(req.body,['file','only','toolOverrides','vars']))throw Error('Reviewed run request denied');
  const { scenario, file } = bodyScenario(req.body);
  const id = enqueue({ scenario, file, trigger: 'ui', toolOverrides: req.body.toolOverrides, vars: req.body.vars, only: req.body.only });
  res.json({ id, status: queued.has(id) ? 'queued' : 'running', maxParallel: MAX_PARALLEL });
}));
app.get('/api/runs', wrap((_req, res) => { res.json(listRuns()); }));
app.get('/api/runs/:id', wrap((req, res) => {
  const run = loadRun(req.params.id);
  if (!run) return res.status(404).json({ error: 'Không thấy run' });
  res.json(run);
}));
app.get('/api/runs/:id/brief', wrap((req, res) => {
  const run = loadRun(req.params.id);
  if (!run) return res.status(404).json({ error: 'Không thấy run' });
  res.json(brief(run));
}));
app.get('/api/history', wrap((_req, res) => {
  res.json({ runs: listRuns(500), maxParallel: MAX_PARALLEL, running: runningCount(), queued: queueOrder.length });
}));
app.delete('/api/history/:id', wrap((req, res) => {
  const r = deleteRun(req.params.id);
  if (r === 'missing') return res.status(404).json({ error: 'Không thấy run' });
  if (r === 'active') return res.status(409).json({ error: 'Run đang chạy / đang chờ — dừng trước khi xoá' });
  res.json({ ok: true });
}));
app.post('/api/history/delete', wrap((req, res) => {
  const body = (req.body ?? {}) as { ids?: string[]; all?: boolean };
  const ids = body.all ? listRuns(100000).filter(r => r.state !== 'running' && r.state !== 'queued').map(r => r.id)
    : Array.isArray(body.ids) ? body.ids.map(String) : [];
  const deleted: string[] = []; const skipped: string[] = [];
  for (const id of ids) (deleteRun(id) === 'deleted' ? deleted : skipped).push(id);
  res.json({ deleted, skipped });
}));
app.get('/api/runs/:id/report', wrap((req, res) => {
  const run = loadRun(req.params.id);
  if (!run) return res.status(404).send('Không thấy run');
  res.type('html').send(renderReport(run));
}));
app.get('/api/runs/:id/pdf',wrap(async(req,res)=>{
  const run=loadRun(req.params.id); if(!run||!terminalMaster(run))return res.status(404).json({error:'Completed report unavailable'});
  try {const pdf=await renderPdf(renderReport(run));res.type('application/pdf').attachment(run.id+'.pdf').send(Buffer.from(pdf));}
  catch {return res.status(503).json({error:'PDF unavailable. Install a supported Chromium browser or use HTML report print.'});}
}));
app.get('/api/runs/:id/allure',wrap(async(req,res)=>{
  if(!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress??'')||!['localhost','127.0.0.1','::1','[::1]'].includes(req.hostname))return res.status(403).json({error:'Local report access only'});
  const run=loadRun(req.params.id);
  if(!run||run.id!==req.params.id||!terminalMaster(run)||!exportMasterAllure(RUNS_DIR,run))return res.status(404).json({error:'Completed Allure report unavailable'});
  try{const file=await generateAllure(RUNS_DIR,run.id);res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer');res.sendFile(file);}
  catch{return res.status(503).type('text').send('Allure 3 unavailable. Use the original HTML report. Check Node >=22.18 and workspace dependencies.');}
}));
app.delete('/api/runs/:id', wrap((req, res) => {
  if (cancelQueued(req.params.id)) return res.json({ ok: true });
  const a = active.get(req.params.id);
  if (!a) throw new Error('Run không còn chạy');
  a.handle.cancel();
  res.json({ ok: true });
}));
app.get('/api/runs/:id/stream', (req: Request, res: Response) => {
  const run = loadRun(req.params.id);
  if (!run) { res.status(404).json({ error: 'Không thấy run' }); return; }
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  res.write(`data: ${JSON.stringify({ type: 'snapshot', run } satisfies RunEvent)}\n\n`);
  const q = queued.get(run.id);
  if (q) {
    // Chờ slot: giữ kết nối, launch() sẽ gửi snapshot + event khi bắt đầu
    q.clients.add(res);
    const hb = setInterval(() => { try { res.write(`data: {"type":"heartbeat"}\n\n`); } catch { /**/ } }, 15000);
    req.on('close', () => { clearInterval(hb); q.clients.delete(res); const a2 = active.get(run.id); if (a2) a2.clients.delete(res); });
    return;
  }
  const a = active.get(run.id);
  if (!a || run.state !== 'running') {
    res.write(`data: ${JSON.stringify({ type: 'run-done', run: stripLines(run) } satisfies RunEvent)}\n\n`);
    res.end();
    return;
  }
  a.clients.add(res);
  const hb = setInterval(() => { try { res.write(`data: {"type":"heartbeat"}\n\n`); } catch { /**/ } }, 15000);
  req.on('close', () => { clearInterval(hb); a.clients.delete(res); });
});

// Schedules
app.get('/api/schedules', (_req, res) => { res.json(schedules); });
app.post('/api/schedules', wrap((req, res) => {
  if(!schedulesAllowed())throw new Error('Schedules not enabled by manifest');
  const { scenario, expression, label } = req.body as { scenario: string; expression: string; label?: string };
  if (!scenario || !expression) throw new Error('Cần scenario và expression');
  if (!parseCron(expression)) throw new Error(`Cron không hợp lệ: "${expression}" (5 trường: phút giờ ngày tháng thứ)`);
  readScenarioText(scenario);
  const job: ScheduledJob = { id: Date.now().toString(36), scenario, expression, label, enabled: true, createdAt: new Date().toISOString() };
  schedules.push(job);
  persistSchedules();
  res.json(job);
}));
app.patch('/api/schedules/:id', wrap((req, res) => {
  if(!schedulesAllowed())throw new Error('Schedules not enabled by manifest');
  const job = schedules.find(s => s.id === req.params.id);
  if (!job) throw new Error('Không thấy lịch');
  if (req.body.enabled !== undefined) job.enabled = !!req.body.enabled;
  persistSchedules();
  res.json(job);
}));
app.delete('/api/schedules/:id', wrap((req, res) => {
  if(!schedulesAllowed())throw new Error('Schedules not enabled by manifest');
  schedules = schedules.filter(s => s.id !== req.params.id);
  persistSchedules();
  res.json({ ok: true });
}));

app.get('/', (_req, res) => { res.sendFile(path.join(PUBLIC_DIR, 'index.html')); });

export const studioServer=app.listen(PORT, '127.0.0.1', () => {
  console.log(`\n  Synora Runner v2 — http://localhost:${PORT}`);
  console.log(`  Scenarios: ${path.join(MASTER_DIR, 'scenarios')}`);
  console.log(`  Lịch chạy: ${schedules.length} · tối đa ${MAX_PARALLEL} kịch bản song song\n`);
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => { stopAllManaged(); process.exit(0); });
}
