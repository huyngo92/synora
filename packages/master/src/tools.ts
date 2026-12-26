// ─────────────────────────────────────────────────────────────────────────────
// Tool registry — bật/tắt tool, quản lý sub-runner server, adapter chạy step
// ─────────────────────────────────────────────────────────────────────────────

import * as fs   from 'fs';
import * as path from 'path';
import * as http from 'http';

import {
  ToolId, ServerToolId, ToolSettings, ToolInfo, ALL_TOOLS, SERVER_TOOLS,
} from './types';

export const PROJECT_ROOT = fs.realpathSync(process.env.SYNORA_PROJECT_ROOT || process.cwd());
export const MASTER_DIR = PROJECT_ROOT;
const CONFIG_DIR = path.join(MASTER_DIR, 'config');
const TOOLS_FILE = path.join(CONFIG_DIR, 'tools.json');
function manifest(): any {
  const f = path.join(PROJECT_ROOT, 'synora.master.json');
  if (!fs.existsSync(f)) return {};
  const st = fs.lstatSync(f);
  if (!st.isFile() || st.nlink !== 1 || st.size > 1024*1024) throw new Error('Invalid project manifest');
  return JSON.parse(fs.readFileSync(f, 'utf8'));
}
export function schedulesAllowed(): boolean { return manifest().allowSchedules === true; }
function endpoint(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Configure a local tool endpoint in synora.master.json');
  const u = new URL(value);
  if (u.protocol !== 'http:' || !['127.0.0.1','localhost'].includes(u.hostname) || !u.port || u.username || u.password || u.pathname !== '/' || u.search || u.hash) throw new Error('Tool endpoint must be a local HTTP origin with an explicit port');
  return 'http://127.0.0.1:' + u.port;
}
export function readToolJson(id:ServerToolId,file:string): any {
  const root=manifest().tools?.[id]?.project; if(typeof root!=='string') throw new Error('Configure the tool project path for local JSON evidence access');
  const base=fs.realpathSync(path.resolve(PROJECT_ROOT,root)), f=path.resolve(base,file), st=fs.lstatSync(f), rel=path.relative(base,f);
  if(!rel||rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel)||fs.realpathSync(f)!==f||!st.isFile()||st.nlink!==1||st.size>8*1024*1024||!f.endsWith('.json'))throw new Error('Unsafe tool JSON evidence path');
  return JSON.parse(fs.readFileSync(f,'utf8'));
}
export function validateHttpUrl(value: string): string {
  const u = new URL(value);
  if (u.username || u.password || u.hash || !['http:','https:'].includes(u.protocol) || !Array.isArray(manifest().httpOrigins) || !manifest().httpOrigins.includes(u.origin)) throw new Error('HTTP origin not explicitly allowed by synora.master.json');
  return u.href;
}
export const TOOL_META: Record<ToolId, { label: string; kind: 'server' | 'builtin'; port?: number; desc: string }> = {
  api: { label: 'Synora API Studio', kind: 'server', desc: 'API collections' },
  web: { label: 'Synora Web Studio', kind: 'server', desc: 'Browser suites' },
  database: { label: 'Synora DB Studio', kind: 'server', desc: 'SQL suites' },
  mobile: { label: 'Synora Mobile Studio', kind: 'server', desc: 'Device suites' },
  shell: { label: 'Shell (disabled)', kind: 'builtin', desc: 'Not supported' },
  http: { label: 'HTTP', kind: 'builtin', desc: 'Explicitly allowed HTTP origins' },
  wait: { label: 'Wait', kind: 'builtin', desc: 'Delay' },
  set: { label: 'Set vars', kind: 'builtin', desc: 'Assign context' },
};
// ── Settings (persisted) ──────────────────────────────────────────────────────

function defaultSettings(): ToolSettings {
  const s = {} as ToolSettings;
  for (const id of ALL_TOOLS) s[id] = { enabled: id !== 'shell', ...(TOOL_META[id].kind === 'server' ? { autoStart: false } : {}) };
  return s;
}

export function loadToolSettings(): ToolSettings {
  const base = defaultSettings();
  try {
    const raw = JSON.parse(fs.readFileSync(TOOLS_FILE, 'utf8')) as Partial<ToolSettings>;
    for (const id of ALL_TOOLS) if (raw[id]) base[id] = { ...base[id], ...raw[id] };
  } catch { /* file chưa có */ }
  for (const id of ALL_TOOLS) { if (isServerTool(id)) base[id].autoStart = false; } base.shell.enabled = false; return base;
}

export function saveToolSettings(patch: Partial<ToolSettings>): ToolSettings {
  const cur = loadToolSettings();
  for (const id of ALL_TOOLS) if (patch[id]) cur[id] = { ...cur[id], ...patch[id] };
  for (const id of ALL_TOOLS) { if (isServerTool(id)) cur[id].autoStart = false; } cur.shell.enabled = false;
  fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(TOOLS_FILE, JSON.stringify(cur, null, 2), {encoding:'utf8',mode:0o600});
  return cur;
}

// ── HTTP helpers ──────────────────────────────────────────────────────────────

export function httpJson<T = unknown>(
  method: string, url: string, body?: unknown, timeoutMs = 10000, maxResponseBytes = 8 * 1024 * 1024,
): Promise<{ status: number; data: T; text: string }> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    if (u.protocol !== 'http:' || !['127.0.0.1','localhost'].includes(u.hostname) || u.username || u.password || u.hash) return reject(new Error('Expected local HTTP endpoint'));
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request({
      hostname: u.hostname, port: u.port, path: u.pathname + u.search, method,
      headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {},
      timeout: timeoutMs,
    }, res => {
      let text = '', bytes = 0;
      res.on('error', reject);
      res.on('data', (d: Buffer) => {
        bytes += d.length;
        if (maxResponseBytes !== undefined && bytes > maxResponseBytes) {
          req.destroy(new Error('Sub-runner response exceeded limit')); return;
        }
        text += d.toString();
      });
      res.on('end', () => {
        let data: unknown = text;
        try { data = JSON.parse(text); } catch { /* text */ }
        resolve({ status: res.statusCode ?? 0, data: data as T, text });
      });
    });
    const deadline = maxResponseBytes === undefined ? undefined : setTimeout(() => req.destroy(new Error('Sub-runner response deadline exceeded')), timeoutMs);
    req.on('close', () => { if (deadline !== undefined) clearTimeout(deadline); });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(new Error(`timeout ${timeoutMs}ms: ${method} ${url}`)); });
    if (payload) req.write(payload);
    req.end();
  });
}

export function toolBaseUrl(id: ServerToolId): string {
  return endpoint(manifest().tools?.[id]?.endpoint);
}

export async function checkAlive(id: ServerToolId): Promise<boolean> {
  try {
    const r = await httpJson('GET', `${toolBaseUrl(id)}/api/${id==='api'?'collections':'suites'}`, undefined, 1500);
    return r.status >= 200 && r.status < 300;
  } catch { return false; }
}

// ── Sub-runner process management ─────────────────────────────────────────────

export function serverLogs(id: ServerToolId): string[] {return [];}
export async function startServer(id: ServerToolId): Promise<{ ok: boolean; message: string }> {
  return await checkAlive(id) ? {ok:true,message:'Configured endpoint is available'} : {ok:false,message:'Start the configured studio explicitly in its own terminal'};
}
export async function waitAlive(id: ServerToolId): Promise<boolean> {return checkAlive(id);}
export function stopServer(id: ServerToolId): {ok:boolean;message:string} {return {ok:false,message:'Studio lifecycle is managed externally'};}
export function stopAllManaged(): void {}
export async function listTools(): Promise<ToolInfo[]> {
 const settings = loadToolSettings();
 return Promise.all(ALL_TOOLS.map(async id => {
   const meta = TOOL_META[id];
   const info: ToolInfo = {id,label:meta.label,kind:meta.kind,...settings[id]};
   if (isServerTool(id)) {try {info.port = Number(new URL(toolBaseUrl(id)).port);} catch {} info.alive=await checkAlive(id);info.managed=false;info.pid=null;}
   return info;
 }));
}
export function isServerTool(id: ToolId): id is ServerToolId {
  return (SERVER_TOOLS as string[]).includes(id);
}
