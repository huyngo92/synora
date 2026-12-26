/**
 * synora-runs.js — hàng đợi + lịch sử run dùng chung cho các tool Synora (DB / Web …)
 *
 *   const { RunStore } = require('<repo>/shared/runner/synora-runs.js');
 *   const store = new RunStore({
 *     dir: REPORTS_DIR,                       // nơi lưu history.json + run_<id>.log
 *     maxParallel: 5,
 *     publicStatus: (s) => ({ ...s }),        // status → JSON trả client (đổi path → URL…)
 *     filesOf: (s) => [absPath, …],           // file/thư mục cần xoá khi xoá run khỏi lịch sử
 *     launch: (entry) => { … },               // chạy thật; gọi store.finish(entry) khi xong
 *     onCancelQueued: (entry) => { … },       // (tuỳ chọn) dọn dẹp khi huỷ run đang chờ
 *   });
 *   store.load();
 *   const entry = store.enqueue(status, extra);   // status: { id, …, startedAt }
 *   store.installRoutes(app);                      // /api/history, /api/history/:id, /api/history/delete, /api/run/:id/log
 *   app.get('/api/run/:id/stream', (req, res) => store.stream(req, res, entry, { onTick }))
 *
 * Status chung: 'queued' | 'running' | 'done' | 'error', + queuedAt, endedAt, cancelled.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const {randomUUID}=require('node:crypto');
const validId=id=>typeof id==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(id);
const validStatus=s=>s&&validId(s.id)&&['queued','running','done','error'].includes(s.status)&&typeof s.startedAt==='string'&&(s.queuedAt===undefined||typeof s.queuedAt==='string');

const isActive = (s) => !!s && (s.status === 'running' || s.status === 'queued');

class RunStore {
  constructor(opts) {
    this.dir = path.resolve(opts.dir);
    this.maxParallel = opts.maxParallel || 5;
    this.publicStatus = opts.publicStatus || ((s) => ({ ...s }));
    this.filesOf = opts.filesOf || (() => []);
    this.launch = opts.launch;
    this.onCancelQueued = opts.onCancelQueued;
    this.historyFile = path.join(this.dir, 'history.json');
    this.entries = new Map();
    this.queue = [];
    fs.mkdirSync(this.dir, { recursive: true,mode:0o700 });
    if(fs.realpathSync(this.dir)!==this.dir||!fs.lstatSync(this.dir).isDirectory())throw new Error('Report directory must be canonical');
  }

  safePath(file,allowMissing=false){
    const abs=path.resolve(file),rel=path.relative(this.dir,abs);
    if(fs.realpathSync(this.dir)!==this.dir||!rel||rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel))return false;
    try{const st=fs.lstatSync(abs);return !st.isSymbolicLink()&&fs.realpathSync(abs)===abs&&(st.isDirectory()||st.isFile()&&st.nlink===1);}
    catch(e){return allowMissing&&e.code==='ENOENT'&&fs.realpathSync(path.dirname(abs))===path.dirname(abs);}
  }
  readFile(file,limit=64*1024*1024){
    if(!this.safePath(file)||!fs.lstatSync(file).isFile()||fs.statSync(file).size>limit)throw new Error('Invalid history/log file');
    return fs.readFileSync(file,'utf8');
  }
  atomicWrite(file,data){
    if(!this.safePath(file,true)||fs.existsSync(file)&&!fs.lstatSync(file).isFile())throw new Error('Invalid history/log destination');
    const temp=path.join(this.dir,'.tmp-'+randomUUID());
    try{fs.writeFileSync(temp,data,{encoding:'utf8',mode:0o600,flag:'wx'});
      if(!this.safePath(file,true)||!this.safePath(temp))throw new Error('Report path changed');
      fs.renameSync(temp,file);
    }finally{fs.rmSync(temp,{force:true});}
  }
  // ── persistence ─────────────────────────────────────────────────────────────
  load(migrate) {
    if (fs.existsSync(this.historyFile)) {
      try {
        const list = JSON.parse(this.readFile(this.historyFile));
        if(!Array.isArray(list))throw new Error('Invalid history');
        for (const s of list) {
          if(!validStatus(s))continue;
          if (isActive(s)) { s.status = 'error'; s.endedAt = s.endedAt || s.startedAt; s.interrupted = true; }
          this.entries.set(s.id, { status: s, outputLines: [] });
        }
      } catch (err) {
        console.error('[runs] cannot read history.json:', err.message);
      }
      return;
    }
    if (typeof migrate === 'function') {
      try { for (const s of migrate() || []) if(validStatus(s))this.entries.set(s.id, { status: s, outputLines: [] }); }
      catch (err) { console.error('[runs] migrate failed:', err.message); }
    }
    this.persist();
  }

  persist() {
    const all = this.list().map((e) => e.status);
    try {
      this.atomicWrite(this.historyFile,JSON.stringify(all,null,2));
    } catch (err) {
      console.error('[runs] persist failed:', err.message);
    }
  }

  list() {
    return Array.from(this.entries.values())
      .sort((a, b) => (b.status.queuedAt || b.status.startedAt).localeCompare(a.status.queuedAt || a.status.startedAt));
  }

  get(id) { return this.entries.get(id); }
  logFile(id) { if(!validId(id))throw new Error('Invalid run ID');return path.join(this.dir, `run_${id}.log`); }

  // ── output ──────────────────────────────────────────────────────────────────
  append(entry, line) {
    entry.outputLines.push(line);
    if (entry.outputLines.length > 5000) entry.outputLines.shift();
  }

  lines(entry) {
    if (entry.outputLines.length) return entry.outputLines;
    const f = this.logFile(entry.status.id);
    try{if(fs.existsSync(f))return this.readFile(f).split('\n');}catch{/* refuse unsafe persisted log */}
    return entry.outputLines;
  }

  // ── queue ───────────────────────────────────────────────────────────────────
  runningCount() {
    let n = 0;
    for (const e of this.entries.values()) if (e.status.status === 'running') n++;
    return n;
  }

  enqueue(status, extra) {
    if(!status||!validId(status.id)||this.entries.has(status.id))throw new Error('Invalid run ID');
    const now = new Date().toISOString();
    status.status = 'queued';
    status.queuedAt = status.queuedAt || now;
    status.startedAt = status.startedAt || now;
    const entry = Object.assign({ status, outputLines: [] }, extra || {});
    this.entries.set(status.id, entry);
    this.queue.push(status.id);
    if (this.runningCount() >= this.maxParallel) {
      this.append(entry, `[Synora] Queued — ${this.maxParallel} runs already in progress (position ${this.queue.length}).`);
    }
    this.persist();
    this.pump();
    return entry;
  }

  pump() {
    while (this.runningCount() < this.maxParallel && this.queue.length) {
      const id = this.queue.shift();
      const entry = this.entries.get(id);
      if (!entry || entry.status.status !== 'queued') continue;
      entry.status.status = 'running';
      entry.status.startedAt = new Date().toISOString();
      this.persist();
      try {
        this.launch(entry);
      } catch (err) {
        this.append(entry, `[ERROR] ${err && err.message ? err.message : err}`);
        entry.status.status = 'error';
        this.finish(entry);
      }
    }
  }

  /** Gọi khi run kết thúc (đã set status done/error). Ghi log ra file, lưu lịch sử, chạy run kế tiếp. */
  finish(entry) {
    if (entry._finished) return;
    entry._finished = true;
    entry.status.endedAt = entry.status.endedAt || new Date().toISOString();
    if (isActive(entry.status)) entry.status.status = 'error';
    try {
      this.atomicWrite(this.logFile(entry.status.id),entry.outputLines.join('\n'));
      setTimeout(() => { if (!isActive(entry.status)) entry.outputLines = []; }, 5 * 60000).unref();
    } catch { /* ignore */ }
    entry.process = undefined;
    this.persist();
    this.pump();
  }

  /** Cập nhật status sau khi đã finish (VD report tạo bất đồng bộ). */
  update() { this.persist(); }

  /** Huỷ run đang chờ. Trả true nếu đã huỷ. Run đang chạy: tool tự kill process rồi gọi finish. */
  cancelQueued(entry) {
    if (entry.status.status !== 'queued') return false;
    const i = this.queue.indexOf(entry.status.id);
    if (i >= 0) this.queue.splice(i, 1);
    entry.status.status = 'error';
    entry.status.cancelled = true;
    this.append(entry, '[Synora] Run cancelled by user (while queued).');
    if (this.onCancelQueued) try { this.onCancelQueued(entry); } catch { /* ignore */ }
    this.finish(entry);
    return true;
  }

  delete(id) {
    const entry = this.entries.get(id);
    if (!entry) return 'missing';
    if (isActive(entry.status)) return 'active';
    if(!validId(id))return 'unsafe';
    const targets = [...(this.filesOf(entry.status) || []), this.logFile(id)];
    for (const f of targets) {
      if (!f) continue;
      const abs = path.resolve(f);
      try {
        if(!fs.existsSync(abs))continue;
        if(!this.safePath(abs))return 'unsafe';
        if (fs.lstatSync(abs).isDirectory()) fs.rmSync(abs, { recursive: true, force: true });
        else fs.unlinkSync(abs);
      } catch { /* ignore */ }
    }
    this.entries.delete(id);
    return 'deleted';
  }

  pub(entry) {
    const out = this.publicStatus(entry.status);
    if (entry.status.status === 'queued') out.queuePosition = this.queue.indexOf(entry.status.id) + 1;
    return out;
  }

  // ── SSE ─────────────────────────────────────────────────────────────────────
  //   data: "<line>"          từng dòng output
  //   event: status data:{…}  khi trạng thái đổi
  //   event: done   data:{…}  kết thúc
  //   onTick(res) — tool ghi thêm event riêng (VD live frame)
  stream(req, res, entry, opts) {
    const onTick = opts && opts.onTick;
    const doneDelayMs = (opts && opts.doneDelayMs) || 0;
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const initial = isActive(entry.status) ? null : this.lines(entry);
    let sent = 0;
    let lastStatus = '';
    let endAt = 0;
    const tick = () => {
      const lines = initial || entry.outputLines;
      if (sent > lines.length) sent = lines.length;
      while (sent < lines.length) res.write(`data: ${JSON.stringify(lines[sent++])}\n\n`);
      if (onTick) try { onTick(res); } catch { /* ignore */ }
      if (entry.status.status !== lastStatus) {
        lastStatus = entry.status.status;
        res.write(`event: status\ndata: ${JSON.stringify(this.pub(entry))}\n\n`);
      }
      if (!isActive(entry.status)) {
        // chờ ngắn để report tạo bất đồng bộ kịp gắn vào status
        if (!endAt) endAt = Date.now() + (initial ? 0 : doneDelayMs);
        if (Date.now() >= endAt) {
          res.write(`event: done\ndata: ${JSON.stringify(this.pub(entry))}\n\n`);
          clearInterval(timer);
          res.end();
        }
      }
    };
    const timer = setInterval(tick, 200);
    tick();
    req.on('close', () => clearInterval(timer));
  }

  // ── routes ──────────────────────────────────────────────────────────────────
  installRoutes(app) {
    app.get('/api/history', (_req, res) => {
      res.json({
        runs: this.list().map((e) => this.pub(e)),
        maxParallel: this.maxParallel,
        running: this.runningCount(),
        queued: this.queue.length,
      });
    });
    app.get('/api/run/:id/log', (req, res) => {
      const entry = this.entries.get(req.params.id);
      if (!entry) { res.status(404).json({ error: 'Run not found' }); return; }
      res.json({ status: this.pub(entry), lines: this.lines(entry) });
    });
    app.delete('/api/history/:id', (req, res) => {
      const r = this.delete(req.params.id);
      if (r === 'missing') { res.status(404).json({ error: 'Run not found' }); return; }
      if(r==='unsafe'){res.status(409).json({error:'Unsafe report path; not deleted'});return;}
      if (r === 'active') { res.status(409).json({ error: 'Run đang chạy / đang chờ — dừng trước khi xoá' }); return; }
      this.persist();
      res.json({ ok: true });
    });
    app.post('/api/history/delete', (req, res) => {
      const body = req.body || {};
      const ids = body.all
        ? this.list().filter((e) => !isActive(e.status)).map((e) => e.status.id)
        : Array.isArray(body.ids) ? body.ids.map(String) : [];
      const deleted = [];
      const skipped = [];
      for (const id of ids) (this.delete(id) === 'deleted' ? deleted : skipped).push(id);
      this.persist();
      res.json({ deleted, skipped });
    });
  }
}

module.exports = { RunStore, isActive };
