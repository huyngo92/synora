/* =============================================================================
   Synora Runner UI — engine giao diện chung (API · DB · Web · Synora Runner)

   Màn hình (hash route):
     #/            Suites — lưới suite theo nhóm, số liệu tổng quan
     #/suite/<id>  Run    — cấu hình (phần riêng của tool) + Run
     #/run/<id>    Chi tiết run — số liệu, phần riêng của tool, log
     #/history     Lịch sử — lọc, xoá 1 / nhiều / tất cả
     #/p/<page>    Trang thêm của tool (VD Codegen, Lịch chạy)
   Hàng đợi góc phải trên: run đang chạy / chờ / xong (tự ẩn sau 15s, hover để giữ).

   Dùng:  SynoraRunner.init({ ...config })   — xem CONFIG bên dưới.
   ============================================================================= */
(function () {
  'use strict';

  const AUTO_HIDE_MS = 15000;

  /* ── CONFIG mặc định (tool ghi đè) ─────────────────────────────────────── */
  const DEF = {
    noun: { suite: 'Suite', suites: 'Suites', unit: 'request', units: 'request' },
    subtitle: 'Chọn 1 suite để cấu hình và chạy',
    loadSuites: async () => [],            // → [{ id, name, group, path, tags:[{t, cls}], search }]
    norm: (r) => r,                        // raw status → run chuẩn (xem normDefault)
    endpoints: {
      history: '/api/history',
      start: '/api/run',
      stop: (id) => '/api/run/' + encodeURIComponent(id),
      status: (id) => '/api/run/' + encodeURIComponent(id) + '/status',
      log: (id) => '/api/run/' + encodeURIComponent(id) + '/log',
      stream: (id) => '/api/run/' + encodeURIComponent(id) + '/stream',
      bulkDelete: '/api/history/delete',
    },
    runIdOf: (res) => res.runId || res.id,
    attach: null,                          // (id, h:{line,status,done,event,error}) → close()
    streamEvents: [],                      // tên event SSE thêm (VD 'frame') → hooks.onEvent
    runScreen: null,                       // async (suite, el, ctx) → { getBody, hint?, buttons?, onShow? }
    suiteFacts: null,                      // async (suite, ctx) → [{k, v}]
    renderDetail: null,                    // (run, el, ctx) → { update?(run), dispose?() }
    detailTerminal: true,
    onEvent: null,                         // (runId, name, data, ctx)
    classifyLine: null,
    skipLine: null,
    countLine: null,                       // (c, line) — c = {req, pass, fail}
    progressTotal: null,                   // (run) → số (0 = không biết)
    rerunBody: null,                       // (run) → body | null
    pages: [],                             // [{ id, label, icon, render(el, ctx) }]
    suitesTop: null,                       // (el, ctx) — khối thêm phía trên lưới suite
    suitesActions: null,                   // (el, ctx) — nút thêm trên toolbar màn Suites
    historyHint: '',
    historyWorkbench: false,                   // opt-in Mobile history scope & contextual case diagnostics
    queueWorkbench: false,                     // opt-in on-demand queue; keeps workspace full width
    historyDiagnostics: null,                 // async (selected parent run, ctx)
    pollMs: 5000,
    // Thẻ môi trường / owner lưu vào file suite; active/inactive chỉ ĐỌC từ cờ `active: false` trong file:
    //   { editEnv: bool, editOwner: bool, save: async (suite, { env } | { owner }, ctx) → suite (đã chuẩn hoá) }
    // Suite có thể mang owners: string[] (owner suite) + ownerExtra: string[] (owner riêng của unit bên trong) → chip lọc Owner
    suiteMeta: null,
    groupSuites: true,
    hiddenLabel: 'mục ẩn',                 // nhãn cho suite có hidden: true (VD Web: 'flow lẻ')
  };

  let C = null;
  const S = {
    suites: [], runs: new Map(), lines: new Map(), counters: new Map(), streams: new Map(),
    queueIds: [], hide: new Map(), maxParallel: 5,
    route: { name: 'suites' },
    suiteFilter: { q: '', group: 'all', env: 'all', owner: 'all', state: 'active', showHidden: false },
    histFilter: { q: '', status: 'all', env: 'all' },
    histSel: new Set(), histLimit: 50,
    detailFilter: { q: '', errOnly: false },
    screen: null, detail: null, raw: new Map(),
  };

  const ICON = {
    play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 4l14 8-14 8V4z"/></svg>',
    stop: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="1.5"/></svg>',
    ext: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 13v6a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>',
    dl: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 011-1h4a1 1 0 011 1v2"/></svg>',
    x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
    back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" width="12" height="12"><polyline points="15 18 9 12 15 6"/></svg>',
    arrow: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>',
    search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>',
    user: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" width="10" height="10"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7"/></svg>',
    refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12a9 9 0 11-3-6.7L21 8"/><path d="M21 3v5h-5"/></svg>',
    term: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>',
    rerun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 4v6h6"/><path d="M3.5 15a9 9 0 102.1-9.4L1 10"/></svg>',
    grid: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>',
    history: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 6L9 17l-5-5"/></svg>',
    chevUp: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="18 15 12 9 6 15"/></svg>',
    edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>',
    bug: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 4l10 8-10 8V4z"/><path d="M19 5v14"/></svg>',
    next: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M5 4l10 8-10 8V4zm12 0h2v16h-2z"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>',
    save: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M19 21H5a2 2 0 01-2-2V5a2 2 0 012-2h11l5 5v11a2 2 0 01-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>',
  };

  /* ── helpers ─────────────────────────────────────────────────────────── */
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } };

  async function api(method, url, body) {
    const res = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let data = null; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    if (!res.ok) throw new Error((data && data.error) || (typeof data === 'string' && data.slice(0, 200)) || ('HTTP ' + res.status));
    return data;
  }

  function toast(msg, kind) {
    const box = $('sr-toasts');
    while (box.children.length >= 3) box.firstElementChild.remove();
    const el = document.createElement('div');
    el.className = 'toast' + (kind === 'err' ? ' err' : '');
    el.setAttribute('role', kind === 'err' ? 'alert' : 'status');
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(() => el.remove(), kind === 'err' ? 6000 : 3500);
  }

  /** Modal chung. html = phần thân; buttons = [{label, cls, value}] — trả Promise(value | null) */
  function modal({ title, sub, html, buttons, wide, onMount, beforeClose }) {
    return new Promise((resolve) => {
      const bg = document.createElement('div');
      bg.className = 'modal-bg';
      bg.innerHTML = `<div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">
        <div class="bd">${title ? `<h3>${esc(title)}</h3>` : ''}${sub ? `<div class="sub">${esc(sub)}</div>` : ''}${html || ''}</div>
        <div class="ft"><span class="err" data-err></span>${(buttons || []).map((b, i) => `<button class="btn ${b.cls || 'ghost'}" data-i="${i}">${b.label}</button>`).join('')}</div></div>`;
      const box = bg.querySelector('.modal');
      const setErr = (m) => { bg.querySelector('[data-err]').textContent = m || ''; };
      const close = (v) => { bg.remove(); document.removeEventListener('keydown', onKey); resolve(v); };
      const pick = async (b) => {
        if (b && beforeClose) {
          try { const ok = await beforeClose(b.value, box, setErr); if (ok === false) return; }
          catch (e) { setErr(e.message); return; }
        }
        close(b ? b.value : null);
      };
      const onKey = (e) => { if (e.key === 'Escape') close(null); };
      bg.addEventListener('click', (e) => {
        if (e.target === bg) close(null);
        const b = e.target.closest('[data-i]');
        if (b) pick(buttons[+b.dataset.i]);
      });
      document.addEventListener('keydown', onKey);
      document.body.appendChild(bg);
      if (onMount) onMount(box, setErr);
      const prim = bg.querySelector('.ft .primary, .ft .danger');
      if (prim && !html) prim.focus();
    });
  }
  const confirmBox = (title, text, okLabel = 'Xoá', danger = true) =>
    modal({ title, html: `<p>${text}</p>`, buttons: [{ label: 'Huỷ', value: false }, { label: esc(okLabel), cls: danger ? 'danger' : 'primary', value: true }] }).then((v) => !!v);

  const isActive = (r) => !!r && (r.status === 'running' || r.status === 'queued');
  function viewStatus(r) {
    if (!r) return 'none';
    if (r.status === 'queued' || r.status === 'running') return r.status;
    if (r.cancelled) return 'cancelled';
    if (r.status === 'error') return 'error';
    const s = r.summary;
    if (s && ((s.fail || 0) + (s.error || 0)) > 0) return 'fail';
    if (r.failed) return 'fail';
    return 'pass';
  }
  const STATUS_LABEL = { queued: 'Đang chờ', running: 'Đang chạy', pass: 'Pass', fail: 'Có fail', error: 'Lỗi', cancelled: 'Đã huỷ', none: 'Chưa chạy' };
  const pill = (r) => { const v = viewStatus(r); return `<span class="pill ${v}">${STATUS_LABEL[v]}</span>`; };

  function fmtDur(ms) {
    if (ms == null || isNaN(ms) || ms < 0) return '—';
    const s = Math.round(ms / 1000);
    if (s < 60) return s + 's';
    const m = Math.floor(s / 60), r = s % 60;
    if (m < 60) return m + 'm ' + String(r).padStart(2, '0') + 's';
    return Math.floor(m / 60) + 'h ' + String(m % 60).padStart(2, '0') + 'm';
  }
  const fmtMs = (ms) => ms == null ? '—' : ms < 1000 ? ms + 'ms' : ms < 60000 ? (ms / 1000).toFixed(1) + 's' : fmtDur(ms);
  function wallMs(r) {
    if (!r || r.status === 'queued') return null;
    const st = Date.parse(r.startedAt);
    const en = r.endedAt ? Date.parse(r.endedAt) : Date.now();
    return en - st;
  }
  function fmtTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso), p = (n) => String(n).padStart(2, '0');
    return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  function fmtAgo(iso) {
    if (!iso) return '';
    const s = (Date.now() - Date.parse(iso)) / 1000;
    if (s < 60) return 'vừa xong';
    if (s < 3600) return Math.floor(s / 60) + ' phút trước';
    if (s < 86400) return Math.floor(s / 3600) + ' giờ trước';
    if (s < 86400 * 30) return Math.floor(s / 86400) + ' ngày trước';
    return fmtTime(iso).slice(0, 10);
  }
  const resultText = (r) => { const s = r.summary; return s && s.total ? `${s.pass}/${s.total} pass · ${s.rate}%` : ''; };
  function rateBar(s) {
    if (!s || !s.total) return '<div class="rate-bar"></div>';
    const t = s.total;
    return `<div class="rate-bar"><i class="p" style="width:${s.pass / t * 100}%"></i><i class="f" style="width:${(s.fail || 0) / t * 100}%"></i><i class="e" style="width:${(s.error || 0) / t * 100}%"></i></div>`;
  }
  const runsSorted = () => Array.from(S.runs.values()).sort((a, b) => (b.queuedAt || b.startedAt || '').localeCompare(a.queuedAt || a.startedAt || ''));
  const runsOfSuite = (s) => runsSorted().filter((r) => r.suiteId ? r.suiteId === s.id : r.suiteName === s.name);
  const activeRuns = () => runsSorted().filter(isActive);
  const suiteById = (id) => S.suites.find((s) => s.id === id);

  function normOne(raw) {
    const r = C.norm(raw) || {};
    r.raw = raw;
    if (r.summary && r.summary.total && r.summary.rate == null) r.summary.rate = Math.round(r.summary.pass / r.summary.total * 1000) / 10;
    r.links = r.links || [];
    return r;
  }
  function setRaw(raw) {
    const r = normOne(raw);
    S.runs.set(r.id, r);
    return r;
  }

  function classifyLine(line) {
    if (C.classifyLine) { const c = C.classifyLine(line); if (c !== undefined) return c; }
    const lower = line.toLowerCase();
    if (lower.startsWith('[err') || lower.includes('[error]')) return 'line-err';
    if (/[✓✔✅]/.test(line) || /\bpass(ed)?\b/.test(lower)) return 'line-pass';
    if (/[✗✕✖❌]/.test(line) || /\bfail(ed)?\b/.test(lower)) return 'line-fail';
    if (lower.includes('warn') || line.includes('⚠')) return 'line-warn';
    if (line.includes('═') || line.includes('───')) return 'line-sep';
    if (/^\[(Synora|synora|db|web|master)/i.test(line)) return 'line-info';
    return '';
  }
  function countLine(id, line) {
    let c = S.counters.get(id);
    if (!c) { c = { req: 0, pass: 0, fail: 0, lines: 0 }; S.counters.set(id, c); }
    c.lines++;
    if (C.countLine) C.countLine(c, line);
  }

  /* ── data + streams ──────────────────────────────────────────────────── */
  async function loadSuites() {
    try { S.suites = await C.loadSuites(ctx); }
    catch (e) { toast('Không tải được danh sách: ' + e.message, 'err'); }
  }

  async function loadHistory() {
    try {
      const h = await api('GET', C.endpoints.history);
      const list = Array.isArray(h) ? h : h.runs;
      if (h.maxParallel) S.maxParallel = h.maxParallel;
      const seen = new Set();
      for (const raw of list) { const r = setRaw(raw); seen.add(r.id); }
      for (const id of Array.from(S.runs.keys())) if (!seen.has(id) && !isActive(S.runs.get(id))) S.runs.delete(id);
      for (const r of runsSorted()) if (isActive(r)) { addToQueue(r.id); attachStream(r.id); }
      return true;
    } catch (e) { toast('Không tải được lịch sử: ' + e.message, 'err'); return false; }
    finally { updateChrome(); }
  }

  function defaultAttach(id, h) {
    const es = new EventSource(C.endpoints.stream(id));
    es.onmessage = (e) => { let line; try { line = JSON.parse(e.data); } catch { line = e.data; } h.line(String(line)); };
    es.addEventListener('status', (e) => h.status(JSON.parse(e.data)));
    es.addEventListener('done', (e) => { es.close(); h.done(JSON.parse(e.data)); });
    for (const name of C.streamEvents || []) es.addEventListener(name, (e) => h.event(name, e.data));
    es.onerror = () => { es.close(); h.error(); };
    return () => es.close();
  }

  function attachStream(id) {
    if (S.streams.has(id)) return;
    S.lines.set(id, []);
    S.counters.set(id, { req: 0, pass: 0, fail: 0, lines: 0 });
    let closed = false;
    const h = {
      line: (line) => {
        if (C.skipLine && C.skipLine(line)) return;
        S.lines.get(id).push(line);
        countLine(id, line);
        if (S.route.name === 'run' && S.route.id === id) appendTermLine(line);
      },
      status: (raw) => {
        const prev = S.runs.get(id);
        const r = setRaw(raw);
        if (!prev || prev.status !== r.status) onRunChanged(id);
        else if (S.route.name === 'run' && S.route.id === id && S.detail && S.detail.update) S.detail.update(r);
      },
      done: (raw) => {
        if (closed) return; closed = true;
        S.streams.delete(id);
        setRaw(raw);
        onRunFinished(id);
      },
      event: (name, data) => { if (C.onEvent) C.onEvent(id, name, data, ctx); },
      error: () => {
        if (closed) return; closed = true;
        S.streams.delete(id);
        setTimeout(async () => {
          try {
            const raw = await api('GET', C.endpoints.status(id));
            const r = setRaw(raw);
            if (isActive(r)) attachStream(id); else onRunFinished(id);
          } catch {
            const r = S.runs.get(id);
            if (r && isActive(r)) { r.status = 'error'; r.endedAt = new Date().toISOString(); onRunFinished(id); }
          }
        }, 1500);
      },
    };
    const close = (C.attach || defaultAttach)(id, h, ctx);
    S.streams.set(id, close);
  }

  function onRunChanged(id) {
    updateChrome();
    syncQueueBox();
    renderQueueItem(id);
    rerenderPassive(id);
  }

  function onRunFinished(id) {
    const r = S.runs.get(id);
    if (S.queueIds.includes(id)) S.hide.set(id, { remaining: AUTO_HIDE_MS, last: Date.now(), paused: false });
    onRunChanged(id);
    if (!r) return;
    const v = viewStatus(r);
    const tag = `${r.suiteName}${r.env ? ' [' + r.env + ']' : ''}`;
    if (v === 'pass') toast(`✓ ${tag}${resultText(r) ? ' — ' + resultText(r) : ' — xong'}`);
    else if (v === 'fail') toast(`${tag} — ${resultText(r) || 'có fail'}`, 'err');
    else if (v === 'error') toast(`${tag} — lỗi, xem chi tiết`, 'err');
  }

  function rerenderPassive(id) {
    const n = S.route.name;
    if (n === 'suites') renderSuites();
    else if (n === 'history') renderHistory();
    else if (n === 'suite') { renderSuiteRuns(); renderRunHint(); }
    else if (n === 'run' && S.route.id === id) { renderDetailHead(); if (S.detail && S.detail.update) S.detail.update(S.runs.get(id)); }
  }

  /* ── header chrome ───────────────────────────────────────────────────── */
  function updateChrome() {
    const act = activeRuns();
    const running = act.filter((r) => r.status === 'running').length;
    const queued = act.length - running;
    $('sr-slot-dots').innerHTML = Array.from({ length: S.maxParallel }, (_, i) => `<i class="${i < running ? 'on' : ''}"></i>`).join('');
    $('sr-slot-text').textContent = `${running}/${S.maxParallel} đang chạy` + (queued ? ` · ${queued} chờ` : '');
    $('sr-slot').classList.toggle('busy', running > 0);
    if (C.queueWorkbench) $('sr-slot').setAttribute('aria-label', 'Hàng đợi: ' + $('sr-slot-text').textContent);
    $('sr-hist-count').textContent = S.runs.size;
    const n = S.route.name;
    const cur = n === 'history' || (n === 'run' && S.route.from === 'history') ? 'history' : n === 'page' ? 'p:' + S.route.id : 'suites';
    document.querySelectorAll('[data-sr-nav]').forEach((a) => a.classList.toggle('active', a.dataset.srNav === cur));
  }

  /* ── queue panel ─────────────────────────────────────────────────────── */
  function addToQueue(id) {
    if (!S.queueIds.includes(id)) S.queueIds.unshift(id);
    S.hide.delete(id);
    renderQueue();
  }
  function queueEl(id) { return document.querySelector(`.rq-item[data-id="${CSS.escape(id)}"]`); }
  function removeFromQueue(id) {
    const el = queueEl(id);
    S.queueIds = S.queueIds.filter((x) => x !== id);
    S.hide.delete(id);
    if (el) { el.classList.add('leaving'); setTimeout(() => { el.remove(); syncQueueBox(); }, 250); }
    else syncQueueBox();
  }
  function dismissFinished() { S.queueIds.filter((id) => !isActive(S.runs.get(id))).forEach(removeFromQueue); }
  function toggleQueue(forceOpen) {
    const rq = $('rq');
    const min = forceOpen ? false : !rq.classList.contains('min');
    rq.classList.toggle('min', min);
    document.body.classList.toggle('rq-min', min);
    if (C.queueWorkbench) $('sr-slot').setAttribute('aria-expanded', String(!min && !rq.hidden));
    else lsSet('rq-min', min);
  }
  function syncQueueBox() {
    const rq = $('rq');
    rq.hidden = S.queueIds.length === 0;
    document.body.classList.toggle('has-rq', !rq.hidden);
    const act = S.queueIds.filter((id) => isActive(S.runs.get(id))).length;
    $('rq-count').textContent = S.queueIds.length ? `${act} đang chạy · ${S.queueIds.length - act} xong` : '';
    if (C.queueWorkbench) {
      if (rq.hidden && !rq.classList.contains('min')) toggleQueue();
      $('sr-slot').setAttribute('aria-expanded', String(!rq.hidden && !rq.classList.contains('min')));
    }
  }
  function renderQueue() {
    const list = $('rq-list');
    S.queueIds.forEach((id, idx) => {
      let el = queueEl(id);
      if (!el) {
        el = document.createElement('div');
        el.className = 'rq-item';
        el.dataset.id = id;
        el.addEventListener('mouseenter', () => { const h = S.hide.get(id); if (h) h.paused = true; });
        el.addEventListener('mouseleave', () => { const h = S.hide.get(id); if (h) { h.paused = false; h.last = Date.now(); } });
        el.addEventListener('click', (e) => {
          const act = e.target.closest('[data-act]');
          if (act) {
            e.stopPropagation();
            if (act.dataset.act === 'stop') stopRun(id);
            if (act.dataset.act === 'close') removeFromQueue(id);
            if (act.dataset.act === 'report' && !isActive(S.runs.get(id))) removeFromQueue(id);
            return;
          }
          if (!isActive(S.runs.get(id))) removeFromQueue(id);
          location.hash = '#/run/' + encodeURIComponent(id);
        });
      }
      if (list.children[idx] !== el) list.insertBefore(el, list.children[idx] || null);
      renderQueueItem(id, el);
    });
    syncQueueBox();
  }
  function renderQueueItem(id, el) {
    el = el || queueEl(id);
    const r = S.runs.get(id);
    if (!el || !r) return;
    const v = viewStatus(r);
    const fin = !isActive(r);
    const report = r.links.find((l) => l.primary) || r.links[0];
    const key = v + '|' + (report ? report.href : '') + '|' + (r.queuePosition || '') + (C.historyWorkbench ? '|' + (r.waitReason || '') : '');
    if (el.dataset.key !== key) {
      el.dataset.key = key;
      el.className = 'rq-item ' + (fin ? 'fin-' + v : 'st-' + v);
      let l3;
      if (r.status === 'queued') {
        l3 = `<div class="l3"><span class="info">${C.historyWorkbench ? esc(r.waitReason || 'Đang chờ phân bổ · Chưa có lý do cụ thể') : 'Chờ slot trống'}${r.queuePosition ? ' · #' + r.queuePosition : ''}</span>
          <button class="btn ghost btn-sm" data-act="stop">Huỷ</button></div>`;
      } else if (r.status === 'running') {
        l3 = `<div class="l3"><span class="info" data-f="cnt"></span>
          <button class="btn danger btn-sm" data-act="stop">${ICON.stop} Stop</button></div>
          <div class="prog" data-f="prog"><i></i></div>`;
      } else {
        const s = r.summary;
        const info = s && s.total ? `<span class="${(s.fail || 0) + (s.error || 0) ? 'bad' : 'ok'}">${s.pass}/${s.total} ${esc(C.noun.unit)} pass</span> · ${s.rate}%`
          : (v === 'cancelled' ? 'Đã huỷ' : v === 'error' ? '<span class="bad">Lỗi</span>' : 'Xong');
        l3 = `<div class="l3"><span class="info">${info}</span>
          ${report && !report.download ? `<a class="btn ghost btn-sm" data-act="report" href="${esc(report.href)}" target="_blank" rel="noopener">${ICON.ext} Report</a>` : ''}
          <button class="btn primary btn-sm">Chi tiết</button></div>
          <div class="cd" data-f="cd"></div>`;
      }
      el.innerHTML = `
        ${fin ? `<button class="icon-btn rq-x" data-act="close" title="Ẩn">${ICON.x}</button>` : ''}
        <div class="l1"><span class="dot ${v}"></span><span class="nm" title="${esc(r.suiteName)}">${esc(r.suiteName)}</span>
          <span class="el" data-f="el" ${fin ? 'style="margin-right:22px"' : ''}></span></div>
        <div class="l2">${envTagsOf(r)}<span class="sc" title="${esc(r.scope || '')}">${esc(r.scope || '')}</span></div>
        ${l3}`;
    }
    tickQueueItem(id, el, r);
  }
  function tickQueueItem(id, el, r) {
    const elT = el.querySelector('[data-f="el"]');
    if (elT) elT.textContent = r.status === 'queued' ? '' : fmtDur(wallMs(r));
    if (r.status === 'running') {
      const c = S.counters.get(id) || { req: 0, pass: 0, fail: 0, lines: 0 };
      const total = C.progressTotal ? C.progressTotal(r, ctx) || 0 : 0;
      const cnt = el.querySelector('[data-f="cnt"]');
      if (cnt) {
        cnt.innerHTML = C.countLine
          ? `${c.req}${total ? '/' + total : ''} ${esc(C.noun.units)} · <span class="ok">✓${c.pass}</span> <span class="bad">✕${c.fail}</span>`
          : `${c.lines} dòng log`;
      }
      const prog = el.querySelector('[data-f="prog"]');
      if (prog) {
        if (total) { prog.classList.remove('ind'); prog.firstElementChild.style.width = Math.min(99, c.req / total * 100) + '%'; }
        else prog.classList.add('ind');
      }
    }
    const h = S.hide.get(id);
    const cd = el.querySelector('[data-f="cd"]');
    if (h && cd) cd.style.width = (h.remaining / AUTO_HIDE_MS * 100) + '%';
  }
  setInterval(() => {
    if (!C) return;
    const now = Date.now();
    for (const id of [...S.queueIds]) {
      const h = S.hide.get(id);
      if (h && !h.paused) {
        h.remaining -= now - h.last; h.last = now;
        if (h.remaining <= 0) { removeFromQueue(id); continue; }
      } else if (h) h.last = now;
      const el = queueEl(id), r = S.runs.get(id);
      if (el && r) tickQueueItem(id, el, r);
    }
    if (S.route.name === 'run') tickDetail();
  }, 250);

  /* ── actions ─────────────────────────────────────────────────────────── */
  async function startRun(body, meta) {
    const res = await api('POST', C.endpoints.start, body);
    const id = C.runIdOf(res);
    if (!id) throw new Error('Server không trả run id');
    const now = new Date().toISOString();
    const st = res.status && typeof res.status === 'string' ? res.status : 'queued';
    if (!S.runs.has(id)) {
      const r = Object.assign({ id, status: st, queuedAt: now, startedAt: now, links: [], raw: {} }, meta || {});
      S.runs.set(id, r);
    }
    addToQueue(id);
    attachStream(id);
    updateChrome();
    return id;
  }

  async function stopRun(id) {
    const r = S.runs.get(id);
    if (!r || !isActive(r)) return;
    const queued = r.status === 'queued';
    if (!queued && !(await confirmBox('Dừng run?', `Dừng <b>${esc(r.suiteName)}</b>${r.env ? ' [' + esc(r.env) + ']' : ''} đang chạy.`, 'Dừng'))) return;
    try { await api('DELETE', C.endpoints.stop(id)); toast(queued ? 'Đã huỷ run trong hàng đợi' : 'Đang dừng…'); }
    catch (e) { toast(e.message, 'err'); }
  }

  async function rerun(id) {
    const r = S.runs.get(id);
    const body = r && C.rerunBody ? C.rerunBody(r) : null;
    if (!body) return;
    try { await startRun(body, { suiteId: r.suiteId, suiteName: r.suiteName, suitePath: r.suitePath, env: r.env, scope: r.scope }); toast('Đã thêm vào hàng đợi: ' + r.suiteName); }
    catch (e) { toast(e.message, 'err'); }
  }

  async function deleteRuns(ids, opts = {}) {
    ids = ids.filter((id) => !isActive(S.runs.get(id)));
    if (!ids.length) { toast('Không có run nào xoá được (run đang chạy phải dừng trước)', 'err'); return false; }
    const one = ids.length === 1 && !opts.all ? S.runs.get(ids[0]) : null;
    const msg = opts.all
      ? `Xoá <b>toàn bộ ${ids.length}</b> run đã kết thúc cùng file report / log. Không hoàn tác được.`
      : one ? `Xoá run <b>${esc(one.suiteName)}</b>${one.env ? ' [' + esc(one.env) + ']' : ''} lúc ${fmtTime(one.startedAt)} cùng file report / log. Không hoàn tác được.`
        : `Xoá <b>${ids.length}</b> run đã chọn cùng file report / log. Không hoàn tác được.`;
    if (!(await confirmBox(opts.all ? 'Xoá toàn bộ lịch sử?' : 'Xoá lịch sử run?', msg))) return false;
    try {
      const res = await api('POST', C.endpoints.bulkDelete, opts.all ? { all: true } : { ids });
      for (const id of res.deleted) { S.runs.delete(id); S.lines.delete(id); S.histSel.delete(id); if (S.queueIds.includes(id)) removeFromQueue(id); }
      toast(`Đã xoá ${res.deleted.length} run` + (res.skipped.length ? ` · bỏ qua ${res.skipped.length}` : ''));
      updateChrome();
      return true;
    } catch (e) { toast(e.message, 'err'); return false; }
  }

  /* ── router ──────────────────────────────────────────────────────────── */
  function parseRoute() {
    const h = decodeURIComponent(location.hash.replace(/^#\/?/, ''));
    const prevFrom = S.route.name === 'history' ? 'history' : S.route.name === 'suite' ? 'suite' : S.route.from;
    if (h === 'history') return { name: 'history' };
    if (h.startsWith('suite/')) return { name: 'suite', id: h.slice(6) };
    if (h.startsWith('run/')) return { name: 'run', id: h.slice(4), from: prevFrom };
    if (h.startsWith('p/')) return { name: 'page', id: h.slice(2) };
    return { name: 'suites' };
  }
  function route() {
    if (S.detail && S.detail.dispose) try { S.detail.dispose(); } catch { /* ignore */ }
    if (S.screen && S.screen.dispose) try { S.screen.dispose(); } catch { /* ignore */ }
    S.detail = null; S.screen = null;
    S.route = parseRoute();
    updateChrome();
    $('sr-main').scrollTop = 0;
    const n = S.route.name;
    if (n === 'suites') renderSuites();
    else if (n === 'suite') renderSuite();
    else if (n === 'history') renderHistory();
    else if (n === 'run') renderDetail();
    else if (n === 'page') renderPage();
  }

  /* ── view: suites ────────────────────────────────────────────────────── */
  function groupsOf(list) {
    const g = {};
    for (const s of list) (g[s.group || '—'] ||= []).push(s);
    return g;
  }
  const isOn = (s) => s.active !== false;
  const ownersOf = (s) => [...(s.owners || []), ...(s.ownerExtra || [])];
  const hasOwner = (s, o) => ownersOf(s).some((x) => x.toLowerCase() === String(o).toLowerCase());
  /** Lọc theo các tiêu chí, bỏ qua tiêu chí `skip` (để đếm số cho từng chip) */
  function filterSuites(skip) {
    const f = S.suiteFilter, q = f.q.trim().toLowerCase();
    return S.suites.filter((s) =>
      (f.showHidden || !s.hidden) &&
      (skip === 'state' || !C.suiteMeta || f.state === 'all' || (f.state === 'active' ? isOn(s) : !isOn(s))) &&
      (skip === 'env' || f.env === 'all' || (s.envs || []).includes(f.env) || (f.env === '__none' && !(s.envs || []).length)) &&
      (skip === 'owner' || f.owner === 'all' || (f.owner === '__none' ? !ownersOf(s).length : hasOwner(s, f.owner))) &&
      (C.groupSuites === false || skip === 'group' || f.group === 'all' || (s.group || '—') === f.group) &&
      (!q || ((s.name || '') + ' ' + (s.path || '') + ' ' + (s.search || '') + ' ' + (s.envs || []).join(' ') + ' ' + ownersOf(s).join(' ')).toLowerCase().includes(q)));
  }
  // nhớ env / nhóm / flow lẻ; trạng thái luôn về "Đang dùng" khi mở lại
  const saveSuiteFilter = () => { const { q, state, ...rest } = S.suiteFilter; lsSet('sr-suite-filter', rest); };
  function filterBar() {
    const f = S.suiteFilter;
    const cnt = (skip, pred) => filterSuites(skip).filter(pred).length;
    const parts = [];
    if (C.suiteMeta) {
      parts.push(`<div class="seg" role="group" aria-label="Trạng thái suite">${[['active', 'Đang dùng', isOn], ['inactive', 'Tạm tắt', (s) => !isOn(s)], ['all', 'Tất cả', () => true]]
        .map(([k, l, pr]) => `<button data-fstate="${k}" class="${f.state === k ? 'on' : ''}">${l} <span class="n">${cnt('state', pr)}</span></button>`).join('')}</div>`);
    }
    const envs = [...new Set(S.suites.filter((s) => f.showHidden || !s.hidden).flatMap((s) => s.envs || []))].sort();
    if (envs.length) {
      const none = cnt('env', (s) => !(s.envs || []).length);
      parts.push(`<div class="chips"><span class="fl">Môi trường</span>
        <span class="chip ${f.env === 'all' ? 'on' : ''}" data-fenv="all">Tất cả</span>
        ${envs.map((e) => `<span class="chip ${f.env === e ? 'on' : ''}" data-fenv="${esc(e)}">${esc(e)} <span class="n">${cnt('env', (s) => (s.envs || []).includes(e))}</span></span>`).join('')}
        ${none ? `<span class="chip ${f.env === '__none' ? 'on' : ''}" data-fenv="__none">chưa gắn <span class="n">${none}</span></span>` : ''}</div>`);
    }
    const owners = [...new Map(S.suites.filter((s) => f.showHidden || !s.hidden).flatMap(ownersOf).map((o) => [o.toLowerCase(), o])).values()].sort((a, b) => a.localeCompare(b));
    if (owners.length || C.suiteMeta?.editOwner) {
      const none = cnt('owner', (s) => !ownersOf(s).length);
      parts.push(`<div class="chips"><span class="fl">Owner</span>
        <span class="chip ${f.owner === 'all' ? 'on' : ''}" data-fowner="all">Tất cả</span>
        ${owners.map((o) => `<span class="chip ${f.owner === o ? 'on' : ''}" data-fowner="${esc(o)}">${esc(o)} <span class="n">${cnt('owner', (s) => hasOwner(s, o))}</span></span>`).join('')}
        ${none ? `<span class="chip ${f.owner === '__none' ? 'on' : ''}" data-fowner="__none">chưa có owner <span class="n">${none}</span></span>` : ''}</div>`);
    }
    const groups = [...new Set(filterSuites('group').map((s) => s.group || '—'))];
    if (C.groupSuites !== false && (groups.length > 1 || f.group !== 'all')) {
      parts.push(`<div class="chips"><span class="fl">Nhóm</span>
        <span class="chip ${f.group === 'all' ? 'on' : ''}" data-group="all">Tất cả</span>
        ${groups.map((g) => `<span class="chip ${f.group === g ? 'on' : ''}" data-group="${esc(g)}">${esc(g)} <span class="n">${filterSuites('group').filter((s) => (s.group || '—') === g).length}</span></span>`).join('')}</div>`);
    }
    const hid = S.suites.filter((s) => s.hidden).length;
    if (hid) parts.push(`<label class="check fl-hidden"><input type="checkbox" data-fhidden ${f.showHidden ? 'checked' : ''}> Hiện ${hid} ${esc(C.hiddenLabel)}</label>`);
    return parts.length ? `<div class="filter-bar">${parts.join('')}</div>` : '';
  }
  function renderSuites() {
    const view = $('sr-view');
    const f = S.suiteFilter;
    const shown = S.suites.filter((s) => !s.hidden);
    const groupNames = Object.keys(groupsOf(shown));
    if (f.group !== 'all' && !S.suites.some((s) => (s.group || '—') === f.group)) f.group = 'all';
    if (f.env !== 'all' && f.env !== '__none' && !S.suites.some((s) => (s.envs || []).includes(f.env))) f.env = 'all';
    if (!f.owner || (f.owner !== 'all' && f.owner !== '__none' && !S.suites.some((s) => hasOwner(s, f.owner)))) f.owner = 'all';
    const inactiveN = shown.filter((s) => !isOn(s)).length;

    const today = new Date().toDateString();
    const all = runsSorted();
    const todayRuns = all.filter((r) => new Date(r.queuedAt || r.startedAt).toDateString() === today);
    const todayFail = todayRuns.filter((r) => ['fail', 'error'].includes(viewStatus(r))).length;
    const act = activeRuns();
    const running = act.filter((r) => r.status === 'running').length;
    const queued = act.length - running;
    const last20 = all.filter((r) => r.summary && r.summary.total).slice(0, 20);
    const totU = last20.reduce((a, r) => a + r.summary.total, 0);
    const avgRate = totU ? last20.reduce((a, r) => a + r.summary.pass, 0) / totU * 100 : null;

    const focus = document.activeElement && document.activeElement.id === 'sr-suite-q';
    view.innerHTML = `
      <div class="page-head">
        <div><div class="page-title">${esc(C.noun.suites)}</div><div class="page-sub">${esc(C.subtitle)} · tối đa ${S.maxParallel} run song song</div></div>
        <div class="toolbar">
          <div class="search">${ICON.search}<input id="sr-suite-q" placeholder="Tìm ${esc(C.noun.suite.toLowerCase())}…" value="${esc(f.q)}" aria-label="Tìm"></div>
          <span id="sr-suite-actions" style="display:contents"></span>
          <button class="btn ghost" id="sr-reload" title="Quét lại">${ICON.refresh} Làm mới</button>
        </div>
      </div>
      <div id="sr-suites-top"></div>
      <div class="stats">
        <div class="stat brand"><div class="k">${esc(C.noun.suites)}</div><div class="v">${shown.length}</div><div class="s">${C.groupSuites === false ? (shown.length-inactiveN)+' đang dùng · '+inactiveN+' tạm tắt' : groupNames.length+' nhóm'+(C.suiteMeta?' · '+inactiveN+' tạm tắt':'')}</div></div>
        <div class="stat ${running ? 'warn' : ''}"><div class="k">Đang chạy</div><div class="v">${running}<span style="font-size:14px;color:var(--dim)">/${S.maxParallel}</span></div><div class="s">${queued ? queued + ' đang chờ slot' : 'không có run chờ'}</div></div>
        <div class="stat"><div class="k">Lượt chạy hôm nay</div><div class="v">${todayRuns.length}</div><div class="s">${S.runs.size} lượt trong lịch sử</div></div>
        <div class="stat ${todayFail ? 'bad' : 'ok'}"><div class="k">Fail / lỗi hôm nay</div><div class="v">${todayFail}</div><div class="s">${todayRuns.length - todayFail} lượt còn lại</div></div>
        <div class="stat ${avgRate == null ? '' : avgRate >= 95 ? 'ok' : avgRate >= 80 ? 'warn' : 'bad'}"><div class="k">Pass rate 20 run gần nhất</div><div class="v">${avgRate == null ? '—' : avgRate.toFixed(1) + '%'}</div><div class="s">theo số ${esc(C.noun.unit)}</div></div>
      </div>
      <div id="sr-filter-bar">${filterBar()}</div>
      <div id="sr-suite-groups">${renderSuiteGroups(filterSuites())}</div>`;

    if (C.suitesTop) C.suitesTop($('sr-suites-top'), ctx);
    if (C.suitesActions) C.suitesActions($('sr-suite-actions'), ctx);
    const qi = $('sr-suite-q');
    qi.addEventListener('input', () => { f.q = qi.value; $('sr-filter-bar').innerHTML = filterBar(); $('sr-suite-groups').innerHTML = renderSuiteGroups(filterSuites()); });
    if (focus) { qi.focus(); qi.setSelectionRange(qi.value.length, qi.value.length); }
    $('sr-reload').onclick = async () => { await loadSuites(); renderSuites(); toast('Đã quét lại'); };
    $('sr-filter-bar').addEventListener('click', (e) => {
      const g = e.target.closest('[data-group]'), en = e.target.closest('[data-fenv]'), st = e.target.closest('[data-fstate]'), ow = e.target.closest('[data-fowner]');
      if (g) f.group = g.dataset.group; else if (en) f.env = en.dataset.fenv; else if (st) f.state = st.dataset.fstate; else if (ow) f.owner = ow.dataset.fowner; else return;
      saveSuiteFilter(); renderSuites();
    });
    $('sr-filter-bar').addEventListener('change', (e) => { if (e.target.matches('[data-fhidden]')) { f.showHidden = e.target.checked; saveSuiteFilter(); renderSuites(); } });
    $('sr-suite-groups').addEventListener('click', onCardClick);
    $('sr-suite-groups').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('.suite-card')) location.hash = '#/suite/' + encodeURIComponent(e.target.dataset.id); });
  }
  function renderSuiteGroups(list) {
    if (!S.suites.length) return `<div class="empty"><b>Chưa có ${esc(C.noun.suite.toLowerCase())}</b>Không tìm thấy ${esc(C.noun.suite.toLowerCase())} nào</div>`;
    if (!list.length) return `<div class="empty"><b>Không khớp</b>Không có ${esc(C.noun.suite.toLowerCase())} nào khớp bộ lọc${C.suiteMeta && S.suiteFilter.state !== 'all' ? ' — thử chọn “Tất cả” ở trạng thái' : ''}</div>`;
    if (C.groupSuites === false) return `<div class="suite-grid">${list.map(suiteCard).join('')}</div>`;
    return Object.entries(groupsOf(list)).map(([g, items]) => `
      <section class="group">
        <div class="group-hd">${esc(g)} <span class="n">${items.length}</span></div>
        <div class="suite-grid">${items.map(suiteCard).join('')}</div>
      </section>`).join('');
  }
  const canEditOwner = (s) => Boolean(C.suiteMeta?.editOwner && (!C.suiteMeta.canEditOwner || C.suiteMeta.canEditOwner(s)));
  function suiteCard(s) {
    const runs = runsOfSuite(s);
    const act = runs.filter(isActive);
    const last = runs.find((r) => !isActive(r));
    let lastHtml;
    if (act.length) {
      const nRun = act.filter((r) => r.status === 'running').length, nQ = act.length - nRun;
      lastHtml = `<span class="dot running"></span><span>${nRun ? nRun + ' đang chạy' : ''}${nRun && nQ ? ' · ' : ''}${nQ ? nQ + ' đang chờ' : ''}</span>
        <span class="r">${esc(act.map((r) => r.env).filter(Boolean).join(', '))}</span>`;
    } else if (last) {
      const v = viewStatus(last), sm = last.summary;
      lastHtml = `<span class="dot ${v}"></span><span>${STATUS_LABEL[v]} · ${fmtAgo(last.endedAt || last.startedAt)}</span>
        <span class="r ${v === 'pass' ? 'ok' : 'bad'}">${sm && sm.total ? sm.pass + '/' + sm.total : ''}</span>`;
    } else lastHtml = `<span class="dot none"></span><span>Chưa chạy lần nào</span>`;
    if (!isOn(s) && !act.length) lastHtml = `<span class="dot none"></span><span title="active: false trong file suite">Tạm tắt${last ? ' · chạy lần cuối ' + fmtAgo(last.endedAt || last.startedAt) : ''}</span>`;
    const envTags = (s.envs || []).map((e) => `<span class="tag env ${s.envInferred ? 'inferred' : ''}" ${s.envInferred ? 'title="Đoán từ tên — gắn thẻ ở màn Run để lưu vào suite"' : ''}>${esc(e)}</span>`).join('');
    const tags = envTags + (s.tags || []).map((t) => `<span class="tag ${esc(t.cls || '')}">${esc(t.t)}</span>`).join('');
    const extra = s.ownerExtra || [];
    const ownerHtml = (s.owners || []).length || extra.length
      ? `<div class="suite-owner" title="Owner (người maintain)${extra.length ? ' · owner riêng của script: ' + esc(extra.join(', ')) : ''}">${ICON.user}<span>${esc((s.owners || []).join(', ') || '—')}</span>${extra.length ? `<span class="more">+${extra.length} owner script</span>` : ''}</div>`
      : (canEditOwner(s) ? `<div class="suite-owner none">${ICON.user}<span>chưa có owner</span></div>` : '');
    return `<div class="suite-card ${act.length ? 'is-running' : ''} ${isOn(s) ? '' : 'inactive'}" role="link" tabindex="0" data-id="${esc(s.id)}">
      <span class="suite-go">${ICON.arrow}</span>
      <div class="suite-head"><div class="suite-name">${esc(s.name)}</div><div class="suite-path">${esc(s.path || s.id)}</div>${ownerHtml}</div>
      <div class="suite-envs">${tags || '<span class="tag">chưa gắn env</span>'}${runs.length ? `<span class="tag" title="Số lượt trong lịch sử">${runs.length} lượt</span>` : ''}</div>
      <div class="suite-last">${lastHtml}</div>
    </div>`;
  }
  function onCardClick(e) {
    const card = e.target.closest('.suite-card');
    if (card) location.hash = '#/suite/' + encodeURIComponent(card.dataset.id);
  }
  /** Lưu env/active vào file suite qua tool, cập nhật danh sách */
  async function setSuiteMeta(id, patch) {
    const s = suiteById(id);
    if (!s || !C.suiteMeta) return null;
    try {
      const upd = await C.suiteMeta.save(s, patch, ctx);
      if (upd) Object.assign(s, upd);
      toast(patch.owner !== undefined ? 'Đã lưu owner vào suite' : 'Đã lưu thẻ môi trường vào suite');
    } catch (e) { toast('Không lưu được: ' + e.message, 'err'); }
    if (S.route.name === 'suites') renderSuites();
    if (S.route.name === 'suite' && S.route.id === id) { renderSuiteMeta(); renderRunHint(); }
    return s;
  }
  /* thanh meta ở màn Run: công tắc active + thẻ môi trường */
  function renderSuiteMeta() {
    const box = $('sr-run-tools'), s = suiteById(S.route.id);
    if (!box || !s || !C.suiteMeta) return;
    const edit = C.suiteMeta.editEnv, editOwner = canEditOwner(s);
    box.innerHTML = `<div class="meta-bar">
        <span class="fl">Môi trường</span>
        <span class="env-edit">${(s.envs || []).map((e) => `<span class="tag env ${s.envInferred ? 'inferred' : ''}">${esc(e)}${edit ? `<button class="x" data-rmenv="${esc(e)}" title="Bỏ thẻ ${esc(e)}">×</button>` : ''}</span>`).join('') || '<span class="sr-note">chưa gắn</span>'}
          ${edit ? `<input id="sr-env-add" placeholder="+ env" list="sr-env-list" aria-label="Thêm thẻ môi trường"><datalist id="sr-env-list">${[...new Set(S.suites.flatMap((x) => x.envs || []))].map((e) => `<option value="${esc(e)}">`).join('')}</datalist>` : ''}
          ${s.envInferred && (s.envs || []).length && edit ? `<button class="btn ghost btn-sm" id="sr-env-pin" title="Ghi các thẻ đoán từ tên vào file suite">Lưu vào suite</button>` : ''}
          ${!edit ? '<span class="sr-note" title="Theo các file trong environments/">theo environments/</span>' : ''}
        </span>
        ${editOwner || (s.owners || []).length ? `<span class="fl">Owner</span>
        <span class="env-edit">${(s.owners || []).map((o) => `<span class="tag owner">${ICON.user}${esc(o)}${editOwner ? `<button class="x" data-rmowner="${esc(o)}" title="Bỏ owner ${esc(o)}">×</button>` : ''}</span>`).join('') || '<span class="sr-note">chưa có</span>'}
          ${editOwner ? `<input id="sr-owner-add" placeholder="+ owner" list="sr-owner-list" aria-label="Thêm owner" style="width:120px"><datalist id="sr-owner-list">${[...new Set(S.suites.flatMap(ownersOf))].map((o) => `<option value="${esc(o)}">`).join('')}</datalist>` : ''}
        </span>` : ''}
        ${isOn(s) ? '' : '<span class="pill cancelled" title="active: false trong file suite">Tạm tắt</span>'}
      </div>`;
    if (editOwner) {
      const curO = () => s.owners || [];
      box.querySelectorAll('[data-rmowner]').forEach((b) => b.onclick = () => setSuiteMeta(s.id, { owner: curO().filter((x) => x !== b.dataset.rmowner) }));
      const addO = $('sr-owner-add');
      const addOwner = (v) => { const xs = v.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean); if (xs.length) setSuiteMeta(s.id, { owner: [...curO(), ...xs] }); };
      addO.addEventListener('keydown', (e) => { if (e.key !== 'Enter' && e.key !== ',') return; e.preventDefault(); addOwner(addO.value); });
      addO.addEventListener('change', () => { const v = addO.value.trim(); if (v && S.suites.some((x) => hasOwner(x, v))) addOwner(v); });
    }
    if (!edit) return;
    const cur = () => s.envInferred ? [] : (s.envs || []);
    box.querySelectorAll('[data-rmenv]').forEach((b) => b.onclick = () => setSuiteMeta(s.id, { env: (s.envs || []).filter((x) => x !== b.dataset.rmenv) }));
    const add = $('sr-env-add');
    add.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ',') return;
      e.preventDefault();
      const v = add.value.trim().toLowerCase();
      if (v) setSuiteMeta(s.id, { env: [...cur(), ...v.split(/[,\s]+/).filter(Boolean)] });
    });
    add.addEventListener('change', () => { const v = add.value.trim().toLowerCase(); if (v && (S.suites.some((x) => (x.envs || []).includes(v)))) setSuiteMeta(s.id, { env: [...cur(), v] }); });
    if ($('sr-env-pin')) $('sr-env-pin').onclick = () => setSuiteMeta(s.id, { env: s.envs });
  }

  /* ── view: run screen ────────────────────────────────────────────────── */
  async function renderSuite() {
    const view = $('sr-view');
    const s = suiteById(S.route.id);
    if (!s) {
      view.innerHTML = `<div class="crumb"><a href="#/">${ICON.back} ${esc(C.noun.suites)}</a></div><div class="empty"><b>Không tìm thấy</b>${esc(S.route.id)}</div>`;
      return;
    }
    view.innerHTML = `
      <div class="crumb"><a href="#/">${ICON.back} ${esc(C.noun.suites)}</a><span class="sep">/</span><span>${esc(s.group || '—')}</span><span class="sep">/</span><span>${esc(s.name)}</span></div>
      <div class="page-head">
        <div><div class="page-title">${esc(s.name)}</div><div class="page-sub">${esc(s.path || s.id)}</div></div>
        <div class="toolbar" id="sr-run-tools"></div>
      </div>
      <div class="run-layout">
        <div id="sr-run-main">
          <div class="panel">
            <div class="panel-hd"><div class="panel-title">Cấu hình run<small id="sr-cfg-sub"></small></div><div class="toolbar" id="sr-cfg-tools"></div></div>
            <div class="panel-bd" id="sr-cfg"><span class="page-sub">Đang tải…</span></div>
            <div class="run-cta">
              <span class="hint" id="sr-run-hint"></span>
              <span id="sr-run-extra" style="display:contents"></span>
              <button class="btn primary btn-lg" id="sr-btn-run">${ICON.play} Run</button>
            </div>
          </div>
          <div id="sr-run-below"></div>
        </div>
        <div>
          <div class="panel" id="sr-facts-panel" hidden><div class="facts" id="sr-facts"></div></div>
          <div class="panel">
            <div class="panel-hd"><div class="panel-title">Lần chạy gần đây</div><a class="btn ghost btn-sm" href="#/history" id="sr-see-all">Xem tất cả</a></div>
            <ul class="mini-runs" id="sr-suite-runs"></ul>
          </div>
        </div>
      </div>`;
    $('sr-see-all').onclick = () => { S.histFilter.q = s.name; };
    renderSuiteMeta();
    renderSuiteRuns();
    const mine = {};
    S.screen = mine;
    try {
      const scr = C.runScreen ? await C.runScreen(s, $('sr-cfg'), ctx) : null;
      if (S.screen !== mine) return;
      Object.assign(mine, scr || {});
    } catch (e) {
      $('sr-cfg').innerHTML = `<div class="hint-warn">Không tải được cấu hình: ${esc(e.message)}</div>`;
    }
    const extra = $('sr-run-extra');
    (mine.buttons || []).forEach((b) => {
      const el = document.createElement('button');
      el.className = 'btn ' + (b.cls || 'ghost') + ' btn-lg';
      el.innerHTML = (b.icon ? ICON[b.icon] || b.icon : '') + ' ' + esc(b.label);
      el.onclick = () => runFromScreen(b);
      extra.appendChild(el);
    });
    if (mine.runLabel) $('sr-btn-run').innerHTML = ICON.play + ' ' + esc(mine.runLabel);
    $('sr-btn-run').onclick = () => runFromScreen(null);
    renderRunHint();
    if (C.suiteFacts) {
      try {
        const facts = await C.suiteFacts(s, ctx);
        if (S.screen === mine && facts && facts.length) {
          $('sr-facts').innerHTML = facts.map((f) => `<div class="fact"><div class="k">${esc(f.k)}</div><div class="v">${esc(f.v)}</div></div>`).join('');
          $('sr-facts-panel').hidden = false;
        }
      } catch { /* ignore */ }
    }
  }
  function renderRunHint() {
    const el = $('sr-run-hint');
    if (!el || !S.screen) return;
    const scr = S.screen;
    const act = activeRuns();
    const running = act.filter((r) => r.status === 'running').length;
    const queued = act.length - running;
    let what = '', blocker = null, slotHint = '';
    const cur = suiteById(S.route.id);
    if (cur && !isOn(cur)) blocker = `${esc(C.noun.suite)} đang tạm tắt — kiểm tra điều kiện nghiệm thu, cấu hình và lý do bị chặn trước khi sử dụng. Suite chưa được phép chạy.`;
    else if (scr.hint) { const h = scr.hint(); if (h && typeof h === 'object') { what = h.html || ''; blocker = h.block || null; slotHint = typeof h.slotHint === 'string' ? h.slotHint : ''; } else what = h || ''; }
    $('sr-btn-run').disabled = !!blocker || !scr.getBody;
    $('sr-run-extra').querySelectorAll('button').forEach((b) => { b.disabled = !!blocker; });
    if (blocker) { el.innerHTML = `<span class="hint-warn">${blocker}</span>`; return; }
    el.innerHTML = (what ? what + '<br>' : '') + (running >= S.maxParallel
      ? `<span class="hint-warn">Đủ ${S.maxParallel} run song song — run này sẽ vào hàng đợi${queued ? ' (sau ' + queued + ' run)' : ''}</span>`
      : slotHint ? esc(slotHint) : `Slot: ${running}/${S.maxParallel} đang dùng — chạy ngay, theo dõi ở hàng đợi góc phải`);
  }
  async function runFromScreen(btn) {
    const scr = S.screen;
    if (!scr || !scr.getBody) return;
    const s = suiteById(S.route.id);
    const buttons = [$('sr-btn-run'), ...$('sr-run-extra').querySelectorAll('button')];
    buttons.forEach((b) => { b.disabled = true; });
    try {
      const body = await scr.getBody(btn ? btn.value : undefined);
      if (!body) return;
      const meta = Object.assign({ suiteId: s.id, suiteName: s.name, suitePath: s.path }, scr.meta ? scr.meta(body) : {});
      const id = await startRun(body, meta);
      toast('Đã thêm vào hàng đợi');
      if (btn ? btn.openDetail : scr.openDetail) location.hash = '#/run/' + encodeURIComponent(id);
    } catch (e) { toast('Không chạy được: ' + e.message, 'err'); }
    finally { buttons.forEach((b) => { b.disabled = false; }); renderSuiteRuns(); renderRunHint(); }
  }
  function renderSuiteRuns() {
    const ul = $('sr-suite-runs');
    const s = suiteById(S.route.id);
    if (!ul || !s) return;
    const runs = runsOfSuite(s).slice(0, 12);
    ul.innerHTML = runs.length ? runs.map((r) => {
      const v = viewStatus(r), sm = r.summary;
      return `<li class="mini-run" onclick="location.hash='#/run/${encodeURIComponent(r.id)}'">
        <span class="dot ${v}"></span>
        <div class="t"><div class="a">${STATUS_LABEL[v]} ${envTagsOf(r)}</div>
          <div class="b">${fmtTime(r.queuedAt || r.startedAt)}${r.scope ? ' · ' + esc(r.scope) : ''} · ${fmtDur(wallMs(r))}</div></div>
        <span class="r" style="color:${v === 'pass' ? 'var(--ok)' : v === 'fail' || v === 'error' ? 'var(--err)' : 'var(--dim)'}">${sm && sm.total ? sm.pass + '/' + sm.total : ''}</span>
      </li>`;
    }).join('') : '<li class="empty-mini">Chưa có lần chạy nào</li>';
  }

  /* ── view: detail ────────────────────────────────────────────────────── */
  async function renderDetail() {
    const view = $('sr-view');
    const id = S.route.id;
    let r = S.runs.get(id);
    if (!r) {
      try { r = setRaw(await api('GET', C.endpoints.status(id))); }
      catch { view.innerHTML = `<div class="crumb"><a href="#/history">${ICON.back} Lịch sử</a></div><div class="empty"><b>Không tìm thấy run</b>Run có thể đã bị xoá khỏi lịch sử</div>`; return; }
    }
    const s = suiteById(r.suiteId);
    const back = S.route.from === 'history' || !s ? `<a href="#/history">${ICON.back} Lịch sử</a>` : `<a href="#/suite/${encodeURIComponent(s.id)}">${ICON.back} ${esc(s.name)}</a>`;
    view.innerHTML = `
      <div class="crumb">${back}<span class="sep">/</span><span>Run ${esc(id)}</span></div>
      <div id="sr-detail-head"></div>
      <div class="stats" id="sr-detail-stats"></div>
      <div id="sr-detail-extra"></div>
      ${C.detailTerminal ? `<div class="term-wrap">
        <div class="term-hd">${ICON.term}<span>Output</span><span class="grow"></span>
          <label><input type="checkbox" id="sr-t-err" ${S.detailFilter.errOnly ? 'checked' : ''}> Chỉ lỗi / fail</label>
          <input id="sr-t-q" placeholder="Lọc dòng…" value="${esc(S.detailFilter.q)}" aria-label="Lọc dòng log">
        </div>
        <div class="terminal" id="sr-terminal"><span class="ph">Đang tải log…</span></div>
      </div>` : ''}`;
    renderDetailHead();
    const mine = {};
    S.detail = mine;
    if (C.renderDetail) {
      try { Object.assign(mine, C.renderDetail(r, $('sr-detail-extra'), ctx) || {}); }
      catch (e) { $('sr-detail-extra').innerHTML = `<div class="hint-warn">${esc(e.message)}</div>`; }
    }
    if (isActive(r) && !S.streams.has(id)) attachStream(id);
    if (!C.detailTerminal) return;
    $('sr-t-q').addEventListener('input', (e) => { S.detailFilter.q = e.target.value; paintTerminal(); });
    $('sr-t-err').addEventListener('change', (e) => { S.detailFilter.errOnly = e.target.checked; paintTerminal(); });
    if (isActive(r) || (S.lines.has(id) && S.lines.get(id).length)) paintTerminal();
    else {
      try {
        const log = await api('GET', C.endpoints.log(id));
        if (S.route.name !== 'run' || S.route.id !== id) return;
        const lines = (log.lines || []).filter((l) => !(C.skipLine && C.skipLine(l)));
        S.lines.set(id, lines);
        paintTerminal();
      } catch (e) { const t = $('sr-terminal'); if (t) t.innerHTML = `<span class="ph">Không tải được log: ${esc(e.message)}</span>`; }
    }
  }
  function renderDetailHead() {
    const r = S.runs.get(S.route.id);
    if (!r || !$('sr-detail-head')) return;
    const v = viewStatus(r), sm = r.summary, active = isActive(r);
    const links = r.links.map((l) => l.download
      ? `<a class="btn ghost" href="${esc(l.href)}" download>${ICON.dl} ${esc(l.label)}</a>`
      : `<a class="btn ${l.primary ? 'primary' : 'ghost'}" href="${esc(l.href)}" target="_blank" rel="noopener">${ICON.ext} ${esc(l.label)}</a>`).join('');
    const canRerun = !active && C.rerunBody && C.rerunBody(r);
    $('sr-detail-head').innerHTML = `
      <div class="detail-head st-${v}">
        <div class="main">
          <h2>${esc(r.suiteName)} ${pill(r)}</h2>
          <div class="meta-line">
            ${r.env ? `<span>Env <b>${esc(r.env)}</b></span>` : ''}
            ${r.scope ? `<span>Scope <b>${esc(r.scope)}</b></span>` : ''}
            ${(r.meta || []).map((m) => `<span>${esc(m.k)} <b>${esc(m.v)}</b></span>`).join('')}
            <span>Bắt đầu <b>${r.status === 'queued' ? 'đang chờ' + (r.queuePosition ? ' #' + r.queuePosition : '') : fmtTime(r.startedAt)}</b></span>
            <span>Thời lượng <b id="sr-d-el">${fmtDur(wallMs(r))}</b></span>
            ${r.exitCode != null ? `<span>Exit <b>${esc(r.exitCode)}</b></span>` : ''}
            ${r.suitePath ? `<span class="mono" style="color:var(--dim)">${esc(r.suitePath)}</span>` : ''}
          </div>
        </div>
        <div class="detail-actions">
          ${active ? `<button class="btn danger" data-d="stop">${ICON.stop} ${r.status === 'queued' ? 'Huỷ' : 'Stop'}</button>` : ''}
          ${links}
          ${canRerun ? `<button class="btn ghost" data-d="rerun">${ICON.rerun} Chạy lại</button>` : ''}
          ${!active ? `<button class="btn danger" data-d="del">${ICON.trash} Xoá</button>` : ''}
        </div>
      </div>`;
    $('sr-detail-head').querySelectorAll('[data-d]').forEach((b) => b.addEventListener('click', async () => {
      const a = b.dataset.d;
      if (a === 'stop') stopRun(r.id);
      if (a === 'rerun') rerun(r.id);
      if (a === 'del') {
        const sid = r.suiteId;
        if (await deleteRuns([r.id])) location.hash = S.route.from === 'history' || !suiteById(sid) ? '#/history' : '#/suite/' + encodeURIComponent(sid);
      }
    }));
    const st = $('sr-detail-stats');
    const U = C.noun.units;
    if (sm && sm.total) {
      st.innerHTML = `
        <div class="stat"><div class="k">${esc(U)}</div><div class="v">${sm.total}</div><div class="s">${rateBar(sm)}</div></div>
        <div class="stat ok"><div class="k">Pass</div><div class="v">${sm.pass}</div></div>
        <div class="stat ${sm.fail ? 'bad' : ''}"><div class="k">Fail</div><div class="v">${sm.fail || 0}</div></div>
        ${sm.error != null ? `<div class="stat ${sm.error ? 'warn' : ''}"><div class="k">${esc(sm.errorLabel || 'Error')}</div><div class="v">${sm.error}</div></div>` : ''}
        <div class="stat ${sm.rate >= 95 ? 'ok' : sm.rate >= 80 ? 'warn' : 'bad'}"><div class="k">Pass rate</div><div class="v">${sm.rate}%</div></div>
        ${sm.extra ? sm.extra.map((x) => `<div class="stat"><div class="k">${esc(x.k)}</div><div class="v">${esc(x.v)}</div></div>`).join('') : ''}`;
    } else if (active && C.countLine) {
      st.innerHTML = `<div class="stat warn"><div class="k">${esc(U)} đã chạy</div><div class="v" id="sr-d-req">0</div><div class="s" id="sr-d-req-s"></div></div>
        <div class="stat ok"><div class="k">Pass</div><div class="v" id="sr-d-pass">0</div></div>
        <div class="stat bad"><div class="k">Fail</div><div class="v" id="sr-d-fail">0</div></div>`;
      tickDetail();
    } else st.innerHTML = '';
  }
  function tickDetail() {
    const r = S.runs.get(S.route.id);
    if (!r || !isActive(r)) return;
    const e = $('sr-d-el'); if (e) e.textContent = fmtDur(wallMs(r));
    const c = S.counters.get(r.id); if (!c || !$('sr-d-req')) return;
    const total = C.progressTotal ? C.progressTotal(r, ctx) || 0 : 0;
    $('sr-d-req').textContent = c.req;
    $('sr-d-req-s').textContent = total ? `/ ${total}` : '';
    $('sr-d-pass').textContent = c.pass;
    $('sr-d-fail').textContent = c.fail;
  }
  function lineVisible(line, cls) {
    const f = S.detailFilter;
    if (f.errOnly && !['line-fail', 'line-err', 'line-warn'].includes(cls)) return false;
    if (f.q && !line.toLowerCase().includes(f.q.toLowerCase())) return false;
    return true;
  }
  function paintTerminal() {
    const term = $('sr-terminal'); if (!term) return;
    const lines = S.lines.get(S.route.id) || [];
    const frag = document.createDocumentFragment();
    let n = 0;
    for (const line of lines) {
      const cls = classifyLine(line);
      if (!lineVisible(line, cls)) continue;
      const d = document.createElement('div'); if (cls) d.className = cls; d.textContent = line; frag.appendChild(d); n++;
    }
    term.innerHTML = '';
    if (!n) term.innerHTML = `<span class="ph">${lines.length ? 'Không có dòng nào khớp bộ lọc' : (isActive(S.runs.get(S.route.id)) ? 'Đang chờ output…' : 'Không có log')}</span>`;
    else term.appendChild(frag);
    term.scrollTop = term.scrollHeight;
  }
  function appendTermLine(line) {
    const term = $('sr-terminal'); if (!term) return;
    const cls = classifyLine(line);
    if (!lineVisible(line, cls)) return;
    const ph = term.querySelector('.ph'); if (ph) ph.remove();
    const stick = term.scrollHeight - term.scrollTop - term.clientHeight < 40;
    const d = document.createElement('div'); if (cls) d.className = cls; d.textContent = line; term.appendChild(d);
    if (stick) term.scrollTop = term.scrollHeight;
  }

  /* ── view: history ───────────────────────────────────────────────────── */
  // env của run có thể là nhiều thẻ ("uat, uat2" — DB/Web lấy theo thẻ suite) → lọc theo từng thẻ
  const runEnvs = (r) => String(r.env || '').split(',').map((x) => x.trim()).filter(Boolean);
  const envTagsOf = (r) => runEnvs(r).map((e) => `<span class="tag env">${esc(e)}</span>`).join('');
  const HISTORY_UNKNOWN = '__unknown__';
  const historyDimensions = [['core','Core'],['role','Role'],['dataset','Dataset'],['device','Device']];
  function scopeValues(r,key) {
    if (key === 'device') return r.historyScope?.devices || [];
    const value=key==='dataset'?r.dataset:r.historyScope?.[key];
    return value?[value]:[];
  }
  function historyDate(r) {
    const instant=new Date(r.queuedAt||r.startedAt||'');
    if(!Number.isFinite(instant.getTime()))return '';
    const p=n=>String(n).padStart(2,'0');
    return instant.getFullYear()+'-'+p(instant.getMonth()+1)+'-'+p(instant.getDate());
  }
  function historyDimensionSelect(all,key,label,f) {
    const vals=[...new Set(all.flatMap(r=>scopeValues(r,key)))].sort();
    if(all.some(r=>!scopeValues(r,key).length))vals.push(HISTORY_UNKNOWN);
    const selected=f[key]||'all';
    if(selected!=='all'&&!vals.includes(selected))vals.push(selected);
    return `<label>${esc(label)}<select id="sr-hist-${key}"><option value="all">Tất cả</option>${vals.map(v=>`<option value="${esc(v)}" ${selected===v?'selected':''}>${esc(v===HISTORY_UNKNOWN?'Không ghi nhận (legacy)':v)}</option>`).join('')}</select></label>`;
  }
  function historyScopePanel(r) {
    if(!r)return '';
    const field=(name,value)=>`<div><dt>${esc(name)}</dt><dd>${esc(value||'Không ghi nhận')}</dd></div>`;
    const links=r.links.map(l=>`<a class="btn ghost btn-sm" href="${esc(l.href)}" ${l.download?'download':'target="_blank" rel="noopener"'}>${esc(l.label)}</a>`).join('');
    return `<section class="history-scope-panel" aria-label="Chi tiết lượt chạy đã chọn">
      <div class="history-scope-head"><div><span class="history-overline">Lượt chạy đã chọn</span><strong>${esc(r.suiteName)}</strong></div>${pill(r)}
        <div class="history-scope-actions"><a class="btn ghost btn-sm" href="#/run/${encodeURIComponent(r.id)}">Mở chi tiết run</a>${links}${r.historyKind==='suite'&&C.historyDiagnostics?'<button id="mobile-case-history" class="btn ghost btn-sm">Case diagnostics</button>':''}</div></div>
      <dl class="history-scope-dl">${field('Environment',r.env)}${field('Core',r.historyScope?.core)}${field('Role',r.historyScope?.role)}${field('Dataset',r.dataset)}${field('Devices',scopeValues(r,'device').join(', '))}${field('User ref',r.historyScope?.selectedUser)}</dl>
      ${r.status==='queued'?'<p class="history-wait-reason">'+esc(r.waitReason||'Đang chờ phân bổ · Chưa có lý do cụ thể')+'</p>':''}
    </section>`;
  }
  function filteredHistory() {
    const f = S.histFilter, q = f.q.trim().toLowerCase();
    return runsSorted().filter((r) => {
      if (f.status !== 'all') { if (f.status === 'active' ? !isActive(r) : viewStatus(r) !== f.status) return false; }
      if (f.env !== 'all' && !(C.historyWorkbench&&f.env===HISTORY_UNKNOWN?!runEnvs(r).length:runEnvs(r).includes(f.env))) return false;
      if(C.historyWorkbench){
        for(const [key] of historyDimensions){
          const value=f[key]||'all', vals=scopeValues(r,key);
          if(value!=='all'&&(value===HISTORY_UNKNOWN?vals.length>0:!vals.includes(value)))return false;
        }
        const date=historyDate(r);
        if((f.from||f.to)&&(!date||(f.from&&date<f.from)||(f.to&&date>f.to)))return false;
      }
      if (q && !((r.suiteName || '') + ' ' + (r.suitePath || '') + ' ' + (r.scope || '') + ' ' + r.id).toLowerCase().includes(q)) return false;
      return true;
    });
  }
  function renderHistory() {
    const view = $('sr-view');
    const f = S.histFilter;
    const all = runsSorted();
    const envs = [...new Set(all.flatMap(runEnvs))].sort();
    if(C.historyWorkbench&&all.some(r=>!runEnvs(r).length))envs.push(HISTORY_UNKNOWN);
    if(C.historyWorkbench&&f.env!=='all'&&!envs.includes(f.env))envs.push(f.env);
    S.histHasEnv = envs.length > 0;
    const rows = filteredHistory();
    const selected=C.historyWorkbench?(rows.find(r=>r.id===S.histSelectedRun)||rows[0]):null;
    if(C.historyWorkbench)S.histSelectedRun=selected?.id;
    for (const id of [...S.histSel]) if (!S.runs.has(id)) S.histSel.delete(id);
    const deletable = rows.filter((r) => !isActive(r));
    const allSel = deletable.length > 0 && deletable.every((r) => S.histSel.has(r.id));
    const someSel = deletable.some((r) => S.histSel.has(r.id));
    const done = all.filter((r) => r.summary && r.summary.total);
    const tot = done.reduce((a, r) => a + r.summary.total, 0);
    const pas = done.reduce((a, r) => a + r.summary.pass, 0);
    const bad = all.filter((r) => ['fail', 'error'].includes(viewStatus(r))).length;
    const focusQ = document.activeElement && document.activeElement.id === 'sr-hist-q';
    const statusOpts = [['all', 'Mọi trạng thái'], ['active', 'Đang chạy / chờ'], ['pass', 'Pass'], ['fail', 'Có fail'], ['error', 'Lỗi'], ['cancelled', 'Đã huỷ']];
    view.innerHTML = `
      ${C.historyWorkbench?'<div class="mobile-history-workbench">':''}
      <div class="page-head">
        <div><div class="page-title">Lịch sử run</div><div class="page-sub">${all.length} lượt${C.historyHint ? ' · ' + esc(C.historyHint) : ''}</div></div>
        <div class="toolbar">
          <div class="search">${ICON.search}<input id="sr-hist-q" placeholder="Tìm ${esc(C.noun.suite.toLowerCase())}, scope, run id…" value="${esc(f.q)}" aria-label="Tìm trong lịch sử"></div>
          <select id="sr-hist-st" style="width:auto">${statusOpts.map(([k, l]) => `<option value="${k}" ${f.status === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
          ${envs.length ? `<select id="sr-hist-env" aria-label="Environment" style="width:auto"><option value="all">Mọi env</option>${envs.map((e) => `<option value="${esc(e)}" ${f.env === e ? 'selected' : ''}>${esc(e===HISTORY_UNKNOWN?'Không ghi nhận (legacy)':e)}</option>`).join('')}</select>` : ''}
          <button class="btn ghost" id="sr-hist-reload" title="Tải lại">${ICON.refresh}</button>
          <button class="btn danger" id="sr-hist-delall" ${all.some((r) => !isActive(r)) ? '' : 'disabled'}>${ICON.trash} Xoá tất cả</button>
        </div>
      </div>
      ${C.historyWorkbench?`<div class="history-filterbar">${historyDimensions.map(([k,l])=>historyDimensionSelect(all,k,l,f)).join('')}<label>Từ ngày<input id="sr-hist-from" type="date" value="${esc(f.from||'')}"></label><label>Đến ngày<input id="sr-hist-to" type="date" value="${esc(f.to||'')}"></label><button id="sr-hist-clear" class="btn ghost">Xóa bộ lọc</button></div>`:''}
      <div class="stats">
        <div class="stat brand"><div class="k">Tổng lượt</div><div class="v">${all.length}</div><div class="s">${rows.length} khớp bộ lọc</div></div>
        <div class="stat ${tot && pas / tot >= .95 ? 'ok' : tot ? 'warn' : ''}"><div class="k">Pass rate tổng</div><div class="v">${tot ? (pas / tot * 100).toFixed(1) + '%' : '—'}</div><div class="s">${pas}/${tot} ${esc(C.noun.unit)}</div></div>
        <div class="stat ${bad ? 'bad' : 'ok'}"><div class="k">Lượt fail / lỗi</div><div class="v">${bad}</div></div>
        <div class="stat"><div class="k">${esc(C.noun.suites)} đã chạy</div><div class="v">${new Set(all.map((r) => r.suiteId || r.suiteName)).size}</div><div class="s">trên ${S.suites.length}</div></div>
      </div>
      ${C.historyWorkbench?historyScopePanel(selected):''}
      ${S.histSel.size ? `<div class="bulkbar"><span>Đã chọn <b>${S.histSel.size}</b> run</span><span style="flex:1"></span>
        <button class="btn ghost btn-sm" id="sr-sel-clear">Bỏ chọn</button>
        <button class="btn danger btn-sm" id="sr-sel-del">${ICON.trash} Xoá đã chọn</button></div>` : ''}
      ${rows.length ? `<div class="tbl-wrap"><table>
        <thead><tr>
          <th style="width:34px"><input type="checkbox" id="sr-sel-all" ${allSel ? 'checked' : ''} aria-label="Chọn tất cả"></th>
          <th>Thời gian</th><th>${esc(C.noun.suite)}</th>${envs.length ? '<th>Env</th>' : ''}<th>Scope</th><th>Kết quả</th><th>Thời lượng</th><th>Trạng thái</th><th></th>
        </tr></thead>
        <tbody>${rows.slice(0, S.histLimit).map(histRow).join('')}</tbody>
      </table>
      ${rows.length > S.histLimit ? `<div class="more"><button class="btn ghost btn-sm" id="sr-more">Xem thêm (${rows.length - S.histLimit})</button></div>` : ''}
      </div>` : `<div class="empty"><b>${all.length ? 'Không khớp' : 'Chưa có lịch sử'}</b>${all.length ? 'Không có run nào khớp bộ lọc' : 'Chạy 1 ' + esc(C.noun.suite.toLowerCase()) + ' để bắt đầu'}</div>`}
      ${C.historyWorkbench?'</div>':''}`;

    const sa = $('sr-sel-all');
    if (sa) {
      sa.indeterminate = !allSel && someSel;
      sa.addEventListener('change', () => { deletable.forEach((r) => sa.checked ? S.histSel.add(r.id) : S.histSel.delete(r.id)); renderHistory(); });
    }
    const qi = $('sr-hist-q');
    qi.addEventListener('input', () => { f.q = qi.value; S.histLimit = 50; renderHistory(); });
    if (focusQ) { qi.focus(); qi.setSelectionRange(qi.value.length, qi.value.length); }
    $('sr-hist-st').addEventListener('change', (e) => { f.status = e.target.value; renderHistory(); });
    if ($('sr-hist-env')) $('sr-hist-env').addEventListener('change', (e) => { f.env = e.target.value; renderHistory(); });
    if(C.historyWorkbench){
      for(const key of [...historyDimensions.map(([k])=>k),'from','to']){
        const input=$('sr-hist-'+key);if(input)input.onchange=()=>{f[key]=input.value;S.histLimit=50;renderHistory();$('sr-hist-'+key)?.focus();};
      }
      $('sr-hist-clear').onclick=()=>{S.histFilter={q:'',status:'all',env:'all'};S.histLimit=50;renderHistory();$('sr-hist-q')?.focus();};
      const diag=$('mobile-case-history');if(diag)diag.onclick=()=>C.historyDiagnostics(selected,ctx);
    }
    $('sr-hist-reload').onclick = async () => { await loadHistory(); renderHistory(); };
    $('sr-hist-delall').onclick = async () => { const ids = runsSorted().filter((r) => !isActive(r)).map((r) => r.id); if (await deleteRuns(ids, { all: true })) renderHistory(); };
    if ($('sr-sel-clear')) $('sr-sel-clear').onclick = () => { S.histSel.clear(); renderHistory(); };
    if ($('sr-sel-del')) $('sr-sel-del').onclick = async () => { if (await deleteRuns([...S.histSel])) renderHistory(); };
    if ($('sr-more')) $('sr-more').onclick = () => { S.histLimit += 50; renderHistory(); };
    view.querySelectorAll('tbody tr').forEach((tr) => tr.addEventListener('click', (e) => {
      const id = tr.dataset.id;
      if (e.target.closest('a')) return;
      if(C.historyWorkbench&&e.target.closest('[data-inspect]')){e.stopPropagation();S.histSelectedRun=id;renderHistory();view.querySelector('.history-scope-panel')?.scrollIntoView({block:'nearest'});return;}
      if (e.target.closest('[data-del]')) { e.stopPropagation(); deleteRuns([id]).then((ok) => ok && renderHistory()); return; }
      if (e.target.closest('.selcell')) {
        e.stopPropagation();
        if (isActive(S.runs.get(id))) return;
        S.histSel.has(id) ? S.histSel.delete(id) : S.histSel.add(id);
        renderHistory();
        return;
      }
      location.hash = '#/run/' + encodeURIComponent(id);
    }));
  }
  function histRow(r) {
    const v = viewStatus(r), sm = r.summary, act = isActive(r), sel = S.histSel.has(r.id);
    const t = fmtTime(r.queuedAt || r.startedAt);
    return `<tr data-id="${esc(r.id)}" class="${sel ? 'sel' : ''}${C.historyWorkbench&&S.histSelectedRun===r.id?' scope-selected':''}">
      <td class="selcell"><input type="checkbox" ${sel ? 'checked' : ''} ${act ? 'disabled title="Đang chạy"' : ''} aria-label="Chọn run" tabindex="-1" style="pointer-events:none"></td>
      <td class="num"><div class="a" style="font-family:var(--font-mono);font-weight:600">${t.slice(11)}</div><div class="b">${t.slice(0, 10)}</div></td>
      <td><div class="a">${esc(r.suiteName)}</div><div class="b">${esc(r.suitePath || r.id)}</div></td>
      ${S.histHasEnv ? `<td>${envTagsOf(r) || '<span class="b">—</span>'}</td>` : ''}
      <td><div class="b" style="font-size:11.5px;color:var(--muted)">${C.historyWorkbench?esc([r.historyScope?.core,r.historyScope?.role, r.dataset,scopeValues(r,'device').join(', ')].filter(Boolean).join(' · ')||'Không ghi nhận'):esc(r.scope || '')}</div></td>
      <td class="res">${sm && sm.total ? `<div class="top"><span>${sm.pass}/${sm.total}</span><span style="color:${v === 'pass' ? 'var(--ok)' : 'var(--err)'}">${sm.rate}%</span></div>${rateBar(sm)}` : '<span class="b">—</span>'}</td>
      <td class="num">${fmtDur(wallMs(r))}</td>
      <td>${pill(r)}</td>
      <td><div class="row-actions">
        ${C.historyWorkbench?`<button class="btn ghost btn-sm" data-inspect aria-pressed="${S.histSelectedRun===r.id}">Scope</button>`:''}
        ${r.links.map((l) => l.download
          ? `<a class="icon-btn" href="${esc(l.href)}" download title="${esc(l.label)}">${ICON.dl}</a>`
          : `<a class="icon-btn" href="${esc(l.href)}" target="_blank" rel="noopener" title="${esc(l.label)}">${ICON.ext}</a>`).join('')}
        ${act ? '' : `<button class="icon-btn del" data-del title="Xoá run này">${ICON.trash}</button>`}
      </div></td>
    </tr>`;
  }

  /* ── view: extra page ────────────────────────────────────────────────── */
  function renderPage() {
    const p = (C.pages || []).find((x) => x.id === S.route.id);
    const view = $('sr-view');
    if (!p) { view.innerHTML = '<div class="empty"><b>Không có trang này</b></div>'; return; }
    const mine = {};
    S.screen = mine;
    Object.assign(mine, p.render(view, ctx) || {});
  }

  /* ── layout ──────────────────────────────────────────────────────────── */
  function mountLayout() {
    const header = document.querySelector('.syn-header');
    const brand = header.querySelector('.syn-brand-text');
    const nav = document.createElement('nav');
    nav.className = 'nav';
    nav.setAttribute('aria-label', 'Điều hướng');
    nav.innerHTML = `<a href="#/" data-sr-nav="suites">${ICON.grid} ${esc(C.noun.suites)}</a>
      <a href="#/history" data-sr-nav="history">${ICON.history} Lịch sử <span class="count" id="sr-hist-count">0</span></a>
      ${(C.pages || []).map((p) => `<a href="#/p/${esc(p.id)}" data-sr-nav="p:${esc(p.id)}">${p.icon ? ICON[p.icon] || p.icon : ''} ${esc(p.label)}</a>`).join('')}`;
    brand.after(nav);
    const right = header.querySelector('.syn-header-right');
    const chip = document.createElement(C.queueWorkbench ? 'button' : 'span');
    chip.className = 'slot-chip'; chip.id = 'sr-slot'; chip.title = 'Số run đang chạy / tối đa song song';
    chip.innerHTML = '<span class="slots" id="sr-slot-dots"></span><span id="sr-slot-text">0/5 đang chạy</span>';
    if (C.queueWorkbench) {
      chip.type = 'button'; chip.setAttribute('aria-controls', 'rq'); chip.setAttribute('aria-expanded', 'false');
      chip.setAttribute('aria-label', 'Hàng đợi: chưa có run');
      chip.onclick = () => { if ($('rq').hidden) { toast('Hàng đợi trống'); return; } toggleQueue(); };
    } else chip.onclick = () => toggleQueue(true);
    right.prepend(chip);

    const main = document.createElement('main');
    main.className = 'app-main'; main.id = 'sr-main';
    main.innerHTML = '<div class="page" id="sr-view"></div>';
    header.after(main);

    const rq = document.createElement('aside');
    rq.className = 'rq'; rq.id = 'rq'; rq.hidden = true; rq.setAttribute('aria-label', 'Hàng đợi run');
    rq.innerHTML = `<div class="rq-hd"><span>Hàng đợi</span><span class="cnt" id="rq-count"></span><span class="grow"></span>
        <button class="icon-btn" title="Ẩn các run đã xong" data-rq="dismiss">${ICON.check}</button>
        ${C.queueWorkbench ? `<button type="button" class="icon-btn" aria-label="Đóng hàng đợi" title="Đóng hàng đợi" data-rq="close">${ICON.x}</button>` : `<span class="icon-btn chev" aria-hidden="true">${ICON.chevUp}</span>`}</div>
      <div class="rq-list" id="rq-list"></div>`;
    rq.querySelector('.rq-hd').addEventListener('click', (e) => {
      if (e.target.closest('[data-rq="dismiss"]')) { e.stopPropagation(); dismissFinished(); return; }
      toggleQueue();
      if (C.queueWorkbench && e.target.closest('[data-rq="close"]')) $('sr-slot').focus();
    });
    if (C.queueWorkbench) {
      rq.addEventListener('keydown', e => { if (e.key === 'Escape' && !rq.classList.contains('min')) { e.preventDefault(); toggleQueue(); chip.focus(); } });
      matchMedia('(max-width: 1099px)').addEventListener('change', e => { if (e.matches && !rq.classList.contains('min')) toggleQueue(); });
    }
    document.body.appendChild(rq);
    const toasts = document.createElement('div');
    toasts.className = 'toasts'; toasts.id = 'sr-toasts';
    document.body.appendChild(toasts);
    if (C.queueWorkbench || lsGet('rq-min', false)) { rq.classList.add('min'); document.body.classList.add('rq-min'); }
  }

  /* ── ctx cho tool ────────────────────────────────────────────────────── */
  const ctx = {
    S, ICON, api, esc, toast, modal, confirmBox, lsGet, lsSet,
    fmtDur, fmtMs, fmtTime, fmtAgo, wallMs, isActive, viewStatus, pill, rateBar, STATUS_LABEL,
    startRun, stopRun, rerun, deleteRuns, loadHistory, loadSuites,
    refreshHint: () => renderRunHint(),
    rerender: () => route(),
    suite: suiteById,
    setSuiteMeta,
    run: (id) => S.runs.get(id),
    lines: (id) => S.lines.get(id) || [],
    setRaw,
    go: (h) => { location.hash = h; },
  };

  /* ── init ────────────────────────────────────────────────────────────── */
  async function init(cfg) {
    C = Object.assign({}, DEF, cfg);
    C.noun = Object.assign({}, DEF.noun, cfg.noun || {});
    C.endpoints = Object.assign({}, DEF.endpoints, cfg.endpoints || {});
    Object.assign(S.suiteFilter, lsGet('sr-suite-filter', {}));
    if (C.groupSuites === false) { S.suiteFilter.group = 'all'; S.suiteFilter.state = 'active'; }
    mountLayout();
    await Promise.all([loadSuites(), loadHistory()]);
    window.addEventListener('hashchange', route);
    route();
    // Đồng bộ run khởi chạy từ nơi khác (master-runner, tab khác)
    setInterval(async () => {
      try {
        const h = await api('GET', C.endpoints.history);
        const list = Array.isArray(h) ? h : h.runs;
        let changed = false;
        for (const raw of list) {
          const prev = S.runs.get(raw.id);
          if (!prev) {
            const r = setRaw(raw); changed = true;
            if (isActive(r)) { addToQueue(r.id); attachStream(r.id); }
          } else if (isActive(prev) && !S.streams.has(raw.id)) {
            const r = setRaw(raw);
            if (isActive(r)) attachStream(r.id); else onRunFinished(r.id);
          } else if (prev.status === 'queued' && (raw.queuePosition !== prev.queuePosition || (C.historyWorkbench && raw.waitReason !== prev.waitReason))) {
            setRaw(raw); renderQueueItem(raw.id); if(C.historyWorkbench)changed=true;
          }
        }
        const ids = new Set(list.map((r) => r.id));
        for (const id of [...S.runs.keys()]) if (!ids.has(id) && !isActive(S.runs.get(id))) { S.runs.delete(id); changed = true; }
        if (changed) { updateChrome(); if (S.route.name === 'suites' || S.route.name === 'history') rerenderPassive(); }
      } catch { /* server tạm không phản hồi */ }
    }, C.pollMs);
  }

  window.SynoraRunner = { init, ctx, ICON };
})();
