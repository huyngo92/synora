// ─────────────────────────────────────────────────────────────────────────────
// Adapter cho từng tool. Mỗi adapter nhận tham số `with` đã resolve, stream log
// qua ctx.log và trả về artifacts để engine trích xuất outputs.
// ─────────────────────────────────────────────────────────────────────────────

import * as fs   from 'fs';
import * as path from 'path';
import * as http from 'http';

import { ToolId, ServerToolId } from './types';
import { httpJson, toolBaseUrl, TOOL_META, validateHttpUrl, readToolJson } from './tools';

export interface Cancellation {
  cancelled: boolean;
  onCancel(fn: () => void): void;
}

export interface ToolExecContext {
  stepId: string;
  with: Record<string, unknown>;
  /** Toàn bộ vars hiện tại (database dùng để thay {{key}} trong SQL) */
  vars: Record<string, unknown>;
  log(line: string): void;
  cancel: Cancellation;
}

export interface ApiRequestResult { name: string; path: string; status: string; request?: unknown; response?: unknown }
export interface DbScriptOut { id: string; status: string; steps?: Array<{ label: string; db: string; rows: Record<string, unknown>[]; error?: string }> }

export interface ToolArtifacts {
  lines: string[];
  apiResults?: ApiRequestResult[];
  dbScripts?: DbScriptOut[];
  stdout?: string;
  http?: { status: number; headers: Record<string, string>; body: unknown };
  /** tool=set: giá trị đã gán */
  values?: Record<string, unknown>;
}

export interface ToolExecResult {
  pass: boolean;
  summary: string;
  reportUrl?: string;
  subRunId?: string;
  resolvedRequest?: Record<string, unknown>;
  artifacts: ToolArtifacts;
}

type Adapter = (ctx: ToolExecContext) => Promise<ToolExecResult>;

// ── Helpers ───────────────────────────────────────────────────────────────────

function str(v: unknown, def = ''): string { return v === undefined || v === null ? def : String(v); }

type DiscoveryItem = { id: string; name?: string; relativePath?: string; legacyId?: string; legacyRelativePath?: string };

function matchItem<T extends DiscoveryItem>(items: T[], key: string, kind: string): T {
  if (!Array.isArray(items)) throw new Error("Tool discovery unavailable");
  const k = key.toLowerCase();
  // Child discovery may publish exact legacy aliases; always dispatch the canonical
  // id, rejecting ambiguous aliases rather than letting them select a different run.
  const exact = items.filter(i => i.id === key || i.relativePath === key ||
    i.legacyId === key || i.legacyRelativePath === key || i.id.toLowerCase() === k);
  if (exact.length > 1) throw new Error("Ambiguous " + kind + " identifier");
  if (exact.length === 1) return exact[0];
  const byName = items.filter(i => (i.name ?? '').toLowerCase() === k);
  if (byName.length === 1) return byName[0];
  const contains = items.filter(i => i.id.toLowerCase().includes(k) || (i.relativePath ?? '').toLowerCase().includes(k));
  if (contains.length === 1) return contains[0];
  if (contains.length > 1) throw new Error(`"${key}" khớp ${contains.length} ${kind}: ${contains.slice(0, 5).map(c => c.id).join(', ')} — ghi rõ id`);
  throw new Error(`Không tìm thấy ${kind} "${key}"`);
}

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function deepMerge(base: unknown, patch: unknown): unknown {
  if (Array.isArray(base) && isObj(patch)) return base.map(b => deepMerge(b, patch));
  if (isObj(base) && isObj(patch)) {
    const out: Record<string, unknown> = { ...base };
    for (const [k, v] of Object.entries(patch)) out[k] = k in out ? deepMerge(out[k], v) : v;
    return out;
  }
  return patch;
}

/**
 * Chạy 1 sub-run trên sub-runner: POST /api/run → đọc SSE (data: "line", event: done)
 * → GET status. Hủy được qua ctx.cancel.
 */
async function runOnSubRunner(
  tool: ServerToolId, body: Record<string, unknown>, ctx: ToolExecContext,
): Promise<{ runId: string; status: Record<string, unknown>; lines: string[] }> {
  const base = toolBaseUrl(tool);
  const start = await httpJson<{ runId?: string; id?: string; error?: string }>('POST', `${base}/api/run`, body, 15000);
  if (start.status >= 300) throw new Error(`${tool} runner trả ${start.status}: ${start.data?.error ?? start.text.slice(0, 200)}`);
  const runId = start.data.runId ?? start.data.id;
  if (!runId || !/^[A-Za-z0-9_-]{1,100}$/.test(runId)) throw new Error(`${tool} runner không trả runId: ${start.text.slice(0, 200)}`);
  ctx.log(`[master] sub-run ${tool}#${runId} bắt đầu`);

  ctx.cancel.onCancel(() => {
    httpJson('DELETE', `${base}/api/run/${runId}`, undefined, 3000).catch(() => { /* ignore */ });
  });

  const lines: string[] = [];
  await new Promise<void>((resolve) => {
    const req = http.get(`${base}/api/run/${runId}/stream`, res => {
      let buf = '';
      res.on('data', (chunk: Buffer) => {
        buf += chunk.toString();
        if(buf.length>1024*1024){req.destroy();resolve();return;}
        const blocks = buf.split('\n\n');
        buf = blocks.pop() ?? '';
        for (const block of blocks) {
          let event = 'message';
          let data = '';
          for (const l of block.split('\n')) {
            if (l.startsWith('event: ')) event = l.slice(7).trim();
            else if (l.startsWith('data: ')) data += l.slice(6);
          }
          if (event !== 'message') continue; // done / frame
          let line: unknown = data;
          try { line = JSON.parse(data); } catch { /* raw */ }
          const text = typeof line === 'string' ? line : (line as { line?: string })?.line ?? JSON.stringify(line);
          if(lines.length>=10000){req.destroy();resolve();return;}
          lines.push(text.slice(0,8192));
          ctx.log(text);
        }
      });
      res.on('end', () => resolve());
      res.on('error', () => resolve());
    });
    req.on('error', (e) => { ctx.log(`[master] lỗi stream: ${e.message}`); resolve(); });
    ctx.cancel.onCancel(() => { req.destroy(); resolve(); });
  });

  // Đợi status rời 'running' (API tạo report sau khi bru thoát)
  let status: Record<string, unknown> = {};
  for (let i = 0; i < 120; i++) {
    const r = await httpJson<Record<string, unknown>>('GET', `${base}/api/run/${runId}/status`, undefined, 5000);
    status = r.data;
    if (!['running','queued'].includes(String(status.status)) || ctx.cancel.cancelled) break;
    await new Promise(res => setTimeout(res, 500));
  }
  return { runId, status, lines };
}

// ── API (Bruno) ───────────────────────────────────────────────────────────────

const apiAdapter: Adapter = async (ctx) => {
  const w = ctx.with;
  const key = str(w.collection ?? w.collectionId);
  if (!key) throw new Error('api: thiếu with.collection');
  const base = toolBaseUrl('api');
  const cols = (await httpJson<Array<DiscoveryItem & { environments?: string[] }>>('GET', `${base}/api/collections`)).data;
  const col = matchItem(cols, key, 'collection');
  const envName = str(w.env ?? w.environment, col.environments?.[0] ?? '');
  if (col.environments?.length && !col.environments.includes(envName)) {
    throw new Error(`api: collection ${col.id} không có env "${envName}" (có: ${col.environments.join(', ')})`);
  }

  const envVars: Record<string, string> = {};
  for (const [k, v] of Object.entries(isObj(w.envVars) ? w.envVars : {})) envVars[k] = typeof v === 'object' ? JSON.stringify(v) : str(v);

  const body: Record<string, unknown> = {
    collectionId: col.id,
    environment: envName,
    taskFilter: w.folder ?? w.taskFilter,
    dataFilePath: w.dataFile,
    iterationCount: w.iterations,
    parallel: w.parallel,
    envVars,
  };
  if (Object.keys(envVars).length) ctx.log(`[master] environment variable overrides: ${Object.keys(envVars).length}`);
  const { runId, status, lines } = await runOnSubRunner('api', body, ctx);

  let apiResults: ApiRequestResult[] = [];
  try {
    const results=await httpJson<any>('GET',`${base}/api/run/${runId}/results`);
    if(results.status>=200&&results.status<300&&Array.isArray(results.data?.groups)) {
      apiResults=results.data.groups.flatMap((g:any)=>Array.isArray(g.requests)?g.requests.map((r:any)=>({name:str(r.name),path:str(g.name),status:str(r.status).toLowerCase(),request:{method:r.method},response:{status:r.httpStatus}})):[]);
    }
  } catch {ctx.log('[master] API result summary unavailable');}
  const passed = apiResults.filter(r => r.status === 'pass').length;
  const exitCode = Number(status.exitCode ?? (status.status === 'done' ? 0 : 1));
  return {
    // bru thoát 1 khi có request/assert fail; status 'error' chỉ khi lỗi tạo report
    pass: exitCode === 0 && apiResults.length > 0 && apiResults.every(r => r.status !== 'fail' && r.status !== 'error'),
    summary: apiResults.length ? `${passed}/${apiResults.length} request pass · ${col.id}` : `exit ${exitCode} · ${col.id}`,
    reportUrl: status.reportHtmlPath ? `${base}${status.reportHtmlPath}` : undefined,
    subRunId: runId,
    resolvedRequest: body,
    artifacts: { lines, apiResults },
  };
};

// ── Web (synora-test) ─────────────────────────────────────────────────────────

// Mobile status remains queued/running until Appium teardown is complete.
// Poll independently of SSE so a dropped or idle stream cannot hide terminal state.
// Accept only the fixed event grammar; never persist arbitrary text from a mobile stream.
function isMobileEvent(line: string): boolean {
  return /^(?:\[\d+\.\d+\] )?(?:STEP \d+(?:\.\d+)* (?:launchApp|stopApp|back|hideKeyboard|tapOn|inputText|clearText|swipe|scrollUntilVisible|assertVisible|assertNotVisible|assertText|waitFor|runScript|takeScreenshot)|(?:PASS|FAILED|ERROR|CANCELLED) \d+(?:\.\d+)*|FAILED|ERROR|CANCELLED|Evidence suppressed by policy|Failure evidence unavailable|Suite preflight failed|Run failed during configuration or infrastructure lifecycle)$/.test(line);
}
export async function runMobileSubRunner(base: string, body: Record<string, unknown>, ctx: ToolExecContext,
  options = { pollMs: 500, runTimeoutMs: 30 * 60_000, cancelTimeoutMs: 60_000 }): Promise<{runId: string; status: Record<string, unknown>; lines: string[]; cancelRequested: boolean}> {
  if (ctx.cancel.cancelled) throw new Error('Mobile run cancelled before dispatch');
  const start = await httpJson<{runId?: string}>('POST', base + '/api/run', body, 15000);
  const runId = start.data?.runId;
  if (start.status >= 300 || typeof runId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(runId)) throw new Error('Mobile runner did not accept run');
  const url = base + '/api/run/' + runId;
  const lines: string[] = [];
  let cancellation: Promise<void> | undefined;
  let cancelDeadline = 0;
  let settled = false;
  const cancel = () => {
    if (settled) return;
    if (!cancellation) {
      cancelDeadline = Date.now() + options.cancelTimeoutMs;
      cancellation = httpJson('DELETE', url, undefined, 3000).then(r => {
        if (r.status >= 300) throw new Error('Mobile cancellation request rejected');
      }).catch(() => { ctx.log('[master] Mobile cancellation delivery unconfirmed'); });
    }
    return cancellation;
  };
  ctx.cancel.onCancel(() => { void cancel(); });
  if (ctx.cancel.cancelled) void cancel();
  let buffer = '';
  const stream = http.get(url + '/stream', res => {
    res.on('data', (chunk: Buffer) => {
      buffer += chunk.toString();
      if (buffer.length > 1024 * 1024) { stream.destroy(); return; }
      const blocks = buffer.split('\n\n'); buffer = blocks.pop() ?? '';
      for (const block of blocks) {
        if (block.startsWith('event:')) continue;
        for (const line of block.split('\n')) if (line.startsWith('data: ')) {
          try { const parsed = JSON.parse(line.slice(6)); if (typeof parsed === 'string' && parsed.length <= 256 && isMobileEvent(parsed)) { if (lines.length >= 4096) { stream.destroy(); return; } lines.push(parsed); ctx.log(parsed); } } catch { /* ignore malformed events */ }
        }
      }
    });
    res.on('error', () => { /* status polling remains authoritative */ });
  });
  stream.on('error', () => { /* status polling remains authoritative */ });
  const deadline = Date.now() + options.runTimeoutMs;
  try {
    while (true) {
      if (ctx.cancel.cancelled || Date.now() >= deadline) void cancel();
      if (cancelDeadline && Date.now() >= cancelDeadline) throw new Error('Mobile terminal state/teardown unconfirmed after cancellation');
      try {
        const remaining = Math.max(1, (cancelDeadline || deadline) - Date.now());
        const r = await httpJson<Record<string, unknown>>('GET', url + '/status', undefined, Math.min(5000, remaining), 2 * 1024 * 1024);
        if (r.status < 300 && r.data?.runId === runId && ['passed','failed','error','cancelled'].includes(String(r.data?.status))) {
          return {runId, status:r.data, lines, cancelRequested:Boolean(cancellation)};
        }
      } catch { /* retry within bounded deadline */ }
      await new Promise(resolve => setTimeout(resolve, Math.min(options.pollMs, Math.max(1, (cancelDeadline || deadline) - Date.now()))));
    }
  } finally {
    settled = true;
    stream.destroy();
  }
}

export const createMobileAdapter = (base = toolBaseUrl('mobile')): Adapter => async (ctx) => {
  const w = ctx.with;
  const isSuite = Boolean(w.suite);
  const key = isSuite ? str(w.suite).replace(/^flows\/suites\//,'suites/') : str(w.flow);
  if (!key || (w.suite && w.flow)) throw new Error('mobile: specify with.flow or with.suite');
  if (!isSuite && !w.device) throw new Error('mobile: missing with.device');
  const kind = isSuite ? 'suite' : 'flow';
  const discovery = await httpJson<Array<{ id: string; name: string; relativePath: string; active?:boolean; env?:string[]; datasets?:string[] }>>('GET', `${base}/api/${kind}s`);
  if(discovery.status>=300||!Array.isArray(discovery.data))throw new Error('Mobile discovery unavailable');
  const item = matchItem(discovery.data, key, kind);
  if(isSuite&&item.active!==true)throw new Error('Mobile suite is inactive');
  const body: Record<string, unknown> = { [kind]: item.id, device: w.device, env: w.env ?? w.environment };
  if(isSuite&&item.env?.length===1&&body.env!==undefined&&body.env!==item.env[0])throw new Error('Mobile suite environment mismatch');
  // Dataset selection forwards an identifier only. The local mobile service resolves values
  // and independently checks the bound environment, suite allowlist and protected keys.
  if(w.dataset!==undefined){
    if(typeof w.dataset!=='string'||!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(w.dataset)||w.masterData!==undefined||
      (isSuite&&item.datasets&&!item.datasets.includes(w.dataset)))throw new Error('Mobile dataset selection denied');
    body.dataset=w.dataset;
  }
  // Secrets must be resolved by the mobile runner's configured environment.
  // Only a reviewed synthetic fixture token may cross this boundary.
  // The mobile server independently checks the flow opt-in and environment.
  if (w.masterData !== undefined) {
    const d = w.masterData;
    if (isSuite || body.env !== 'synthetic' || !isObj(d) || Object.keys(d).length !== 1 ||
      !Object.hasOwn(d, 'SYNTHETIC_FIXTURE_ID') || typeof d.SYNTHETIC_FIXTURE_ID !== 'string' ||
      !/^fixture-[A-Za-z0-9]{1,32}$/.test(d.SYNTHETIC_FIXTURE_ID)) throw new Error('Mobile master fixture mapping denied');
    body.masterData = { SYNTHETIC_FIXTURE_ID: d.SYNTHETIC_FIXTURE_ID };
  }
  const { runId, status, lines, cancelRequested } = await runMobileSubRunner(base, body, ctx);
  const report = str(status.reportHtmlPath);
  return { pass: status.status === 'passed' && !cancelRequested, summary: 'Mobile ' + str(status.status) + (cancelRequested && status.status === 'passed' ? ' after cancellation request' : ''),
    subRunId: runId, reportUrl: report === '/reports/' + runId + '/report.html' ? base + report : undefined,
    artifacts: { lines } };
};

const webAdapter: Adapter = async (ctx) => {
  const w = ctx.with;
  const key = str(w.suite ?? w.suiteId ?? w.flow);
  if (!key) throw new Error('web: thiếu with.suite');
  const base = toolBaseUrl('web');
  const suites = (await httpJson<Array<{ id: string; name: string; path: string; relativePath: string; type: string }>>('GET', `${base}/api/suites`)).data;
  const flows = (await httpJson<Array<{ id: string; name: string; path: string; relativePath: string; type: string }>>('GET', `${base}/api/flows`)).data;
  const item = matchItem([...suites, ...(Array.isArray(flows) ? flows : [])], key, 'suite/flow');

  // Override data file: with.data = { "<path|basename|index>": { key: value } }
  let dataFiles: Array<{ path: string; content?: string }> | undefined;
  if (isObj(w.data) && item.type === 'suite') {
    const detail = (await httpJson<{ data: string[] }>('GET', `${base}/api/suite/${encodeURIComponent(item.id)}`)).data;
    const used = new Set<string>();
    dataFiles = await Promise.all((detail.data ?? []).map(async (p, idx) => {
      const patchKey = Object.keys(w.data as object).find(k => k === p || k === path.basename(p) || k === String(idx));
      if (!patchKey) return { path: p };
      used.add(patchKey);
      const source = await httpJson<{content:string}>('GET',`${base}/api/data-file?suiteId=${encodeURIComponent(item.id)}&path=${encodeURIComponent(p)}`);
      if(source.status!==200||typeof source.data?.content!=='string')throw new Error('Web dataset unavailable');
      const original=JSON.parse(source.data.content);
      const merged = deepMerge(original, (w.data as Record<string, unknown>)[patchKey]);
      ctx.log('[master] Web data override');
      return { path: p, content: JSON.stringify(merged, null, 2) };
    }));
    const unused = Object.keys(w.data as object).filter(k => !used.has(k));
    if (unused.length) throw new Error(`web: data key không khớp file nào của suite: ${unused.join(', ')} (data của suite: ${(detail.data ?? []).join(', ') || 'trống'})`);
  }

  const body: Record<string, unknown> = {
    suiteId: item.id,
    headed: w.headed ?? false,
    browser: w.browser,
    baseUrl: w.baseUrl,
    timeout: w.timeout,
    trace: w.trace,
    screenshot: w.screenshot,
    dataFiles,
  };
  const { runId, status, lines } = await runOnSubRunner('web', body, ctx);
  const exitCode = Number(status.exitCode ?? 1);
  const report = str(status.reportHtmlPath);
  const reportRel = report && /^\/reports\/[A-Za-z0-9_./-]+$/.test(report) && !report.includes('..') ? report : '';
  return {
    pass: exitCode === 0,
    summary: `${exitCode === 0 ? 'PASS' : `FAIL (exit ${exitCode})`} · ${item.id}`,
    reportUrl: reportRel ? `${base}${reportRel}` : undefined,
    subRunId: runId,
    resolvedRequest: { ...body, dataFiles: dataFiles?.map(d => ({ path: d.path, overridden: d.content !== undefined })) },
    artifacts: { lines },
  };
};

// ── Database (Jest) ───────────────────────────────────────────────────────────

const dbAdapter: Adapter = async (ctx) => {
  const w = ctx.with;
  const key = str(w.suite ?? w.suiteId);
  if (!key) throw new Error('database: thiếu with.suite');
  const base = toolBaseUrl('database');
  const suites = (await httpJson<Array<{ id: string; name: string; relativePath: string }>>('GET', `${base}/api/suites`)).data;
  const suite = matchItem(suites, key, 'DB suite');
  const detail = (await httpJson<{ scripts: Array<{ jestId: string; path: string; label?: string }> }>('GET', `${base}/api/suite/${encodeURIComponent(suite.id)}`)).data;
  const all = detail.scripts ?? [];
  if (!all.length) throw new Error(`database: suite ${suite.id} không có script`);

  // Lọc script — luôn gửi scriptIds tường minh để runner KHÔNG chạy toàn bộ scripts/
  let selected = all;
  if (Array.isArray(w.scripts) && w.scripts.length) {
    const filters = w.scripts.map(s => str(s).toLowerCase());
    selected = all.filter(s => filters.some(f => s.jestId.toLowerCase().includes(f) || (s.label ?? '').toLowerCase().includes(f)));
    if (!selected.length) throw new Error(`database: with.scripts không khớp script nào trong ${suite.id}`);
  }

  // Biến cho {{key}} trong SQL: toàn bộ vars scalar + with.vars
  const vars: Record<string, string> = {};
  // Standalone DB uses project-declared fixtures. Do not automatically forward scenario context.
  if (isObj(w.vars)) for (const [k, v] of Object.entries(w.vars)) vars[k] = typeof v === 'object' ? JSON.stringify(v) : str(v);

  const body = { suiteId: suite.id, scriptIds: selected.map(s => s.jestId), vars };
  ctx.log(`[master] ${selected.length}/${all.length} script: ${selected.map(s => s.jestId).join(', ')}`);
  const { runId, lines } = await runOnSubRunner('database', body, ctx);

  // Report HTML được tạo bất đồng bộ sau khi jest thoát — chờ ngắn
  let status: Record<string, unknown> = {};
  for (let i = 0; i < 10; i++) {
    status = (await httpJson<Record<string, unknown>>('GET', `${base}/api/run/${runId}/status`)).data;
    if (status.reportHtmlFile || ctx.cancel.cancelled) break;
    await new Promise(r => setTimeout(r, 500));
  }
  const scripts = (status.scriptResults ?? []) as DbScriptOut[];
  const passed = scripts.filter(s => s.status === 'PASS').length;
  const exitCode = Number(status.exitCode ?? 1);
  return {
    pass: exitCode === 0 && scripts.length > 0,
    summary: `${passed}/${scripts.length} script pass · ${suite.id}`,
    reportUrl: status.reportHtmlFile ? `${base}/reports/${status.reportHtmlFile}` : undefined,
    subRunId: runId,
    resolvedRequest: body,
    artifacts: { lines, dbScripts: scripts },
  };
};

// ── Shell ─────────────────────────────────────────────────────────────────────

const shellAdapter: Adapter = async () => { throw new Error('Shell execution is unsupported. Use an explicitly configured tool adapter.'); };

// ── HTTP ──────────────────────────────────────────────────────────────────────

const httpAdapter: Adapter = async (ctx) => {
  const w = ctx.with;
  const url = validateHttpUrl(str(w.url));
  if (!url) throw new Error('http: thiếu with.url');
  const method = str(w.method, w.body !== undefined ? 'POST' : 'GET').toUpperCase();
  const headers: Record<string, string> = {};
  if (isObj(w.headers)) for (const [k, v] of Object.entries(w.headers)) headers[k] = str(v);
  let body: string | undefined;
  if (w.body !== undefined) {
    body = typeof w.body === 'string' ? w.body : JSON.stringify(w.body);
    if (!Object.keys(headers).some(h => h.toLowerCase() === 'content-type')) headers['Content-Type'] = 'application/json';
  }
  const ac = new AbortController();
  ctx.cancel.onCancel(() => ac.abort());
  const timer = setTimeout(() => ac.abort(), Number(w.timeoutSec ?? 60) * 1000);

  ctx.log(`→ ${method} ${url}`);
  
  const t0 = Date.now();
  let res: Response;
  let text: string;
  try {
    res = await fetch(url, { method, headers, body, signal: ac.signal, redirect: 'error' });
    const reader = res.body?.getReader(); const chunks: Uint8Array[] = []; let length = 0; if (reader) { for (;;) {const chunk = await reader.read(); if (chunk.done) break; length += chunk.value.length; if (length > 8*1024*1024) {await reader.cancel(); throw new Error('HTTP response exceeds limit');} chunks.push(chunk.value);} } text = Buffer.concat(chunks).toString('utf8');
  } finally { clearTimeout(timer); }
  let parsed: unknown = text;
  try { parsed = JSON.parse(text); } catch { /* text */ }
  const resHeaders: Record<string, string> = {};
  res.headers.forEach((v, k) => { resHeaders[k] = v; });
  ctx.log(`← ${res.status} ${res.statusText} (${Date.now() - t0}ms)`);
  

  const expect = w.expectStatus;
  const pass = expect === undefined
    ? res.status >= 200 && res.status < 300
    : (Array.isArray(expect) ? expect.map(Number) : [Number(expect)]).includes(res.status);
  return {
    pass,
    summary: `${method} ${res.status} · ${Date.now() - t0}ms`,
    resolvedRequest: { method, url, headers, body: w.body },
    artifacts: { lines: [], http: { status: res.status, headers: resHeaders, body: parsed } },
  };
};

// ── Wait / Set ────────────────────────────────────────────────────────────────

const waitAdapter: Adapter = async (ctx) => {
  const sec = Number(ctx.with.seconds ?? ctx.with.sec ?? 1);
  ctx.log(`⏳ chờ ${sec}s`);
  await new Promise<void>(resolve => {
    const t = setTimeout(resolve, sec * 1000);
    ctx.cancel.onCancel(() => { clearTimeout(t); resolve(); });
  });
  return { pass: !ctx.cancel.cancelled, summary: `đã chờ ${sec}s`, artifacts: { lines: [] } };
};

const setAdapter: Adapter = async (ctx) => {
  const values = isObj(ctx.with.vars) ? ctx.with.vars : ctx.with;
  for (const [k, v] of Object.entries(values)) ctx.log(`${k} = ${typeof v === 'object' ? JSON.stringify(v) : v}`);
  return { pass: true, summary: `${Object.keys(values).length} biến`, artifacts: { lines: [], values } };
};

export const ADAPTERS: Record<ToolId, Adapter> = {
  api: apiAdapter, web: webAdapter, database: dbAdapter, mobile: ctx => createMobileAdapter(toolBaseUrl('mobile'))(ctx),
  shell: shellAdapter, http: httpAdapter, wait: waitAdapter, set: setAdapter,
};

export function toolLabel(id: ToolId): string { return TOOL_META[id]?.label ?? id; }
