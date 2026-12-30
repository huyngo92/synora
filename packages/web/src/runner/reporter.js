'use strict';

const fs = require('fs');
const {mediaRecords}=require('./media');
const path = require('path');
const {readBranding,brandingLogo}=require('@synora-test/core/config');

// ---------------------------------------------------------------------------
// HTML report — khung chuẩn Synora (cùng giao diện với report của Synora API / DB
// Testing và Synora Runner): logo · nút sáng/tối · detail-head · stats · panel.
//
// Giao diện lấy từ ./brand (bản copy của shared brand assets:
// synora-report.css + synora-logo.svg + synora-theme.js) và nhúng thẳng vào file
// HTML → mở offline / gửi file đi vẫn đúng.
//
// Thông tin thêm cho phần meta (tuỳ chọn) — tham số `info` hoặc biến môi trường:
//   SYNORA_ENV         môi trường (vd "uat")
//   SYNORA_OWNER       người maintain suite (vd "qa.owner, qa.maintainer")
//   SYNORA_SUITE_FILE  đường dẫn suite hiển thị ở crumb (vd "suites/login.yaml")
// ---------------------------------------------------------------------------
const BRAND_DIR = require('@synora-test/studio').assetDir;
let _brandCache = null;
function _brand() {
  if (_brandCache) return _brandCache;
  const read = (f, enc) => { try { return fs.readFileSync(path.join(BRAND_DIR, f), enc); } catch { return null; } };
  const svg = read('synora-logo.svg');
  _brandCache = {
    logo: svg ? 'data:image/svg+xml;base64,' + svg.toString('base64') : '',
    theme: read('synora-theme.js', 'utf8') || '',
    css: (read('synora-report.css', 'utf8') || '') + '\n@font-face{font-family:SynoraReportInter;src:url(data:font/woff2;base64,'+fs.readFileSync(path.join(BRAND_DIR,'fonts','inter-variable.woff2')).toString('base64')+') format(\'woff2\');font-weight:100 900;font-display:swap}:root{--font-sans:SynoraReportInter,system-ui,sans-serif}',
  };
  return _brandCache;
}

// Phần riêng của Web report (khung chung nằm trong brand/synora-report.css)
const _WEB_CSS = `
  .flow-nm { font: 600 12.5px var(--font-mono); color: var(--ink); word-break: break-all; }
  .flow-err { font-size: 11.5px; color: var(--err); margin-top: 3px; word-break: break-word;
    display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .flow-steps { font: 500 11px var(--font-mono); color: var(--dim); margin-top: 2px; }
  tr.grp > td { background: var(--surface-2); padding: 9px 12px; border-bottom: 1px solid var(--border); }
  tr.grp + tr.res-row > td { border-top: 0; }
  .grp-in { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  .grp-nm { font-size: 13px; font-weight: 700; color: var(--ink); }
  .grp-meta { margin-left: auto; font: 500 11px var(--font-mono); color: var(--dim); white-space: nowrap; }
  tr.skip-row > td { color: var(--dim); font-size: 12px; font-style: italic; padding: 10px 12px 12px 52px; }
  .lnk { font: 600 11px var(--font-mono); white-space: nowrap; }

  tr.sub > td { background: var(--surface-2); padding: 12px 16px 14px 52px; }
  .sub-in { contain: inline-size; width: 100%; display: flex; flex-direction: column; gap: 10px; }
  .lbl { font: 700 10px var(--font-mono); letter-spacing: .1em; text-transform: uppercase; color: var(--dim); }
  .steps { border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); overflow: hidden; }
  .step { border-top: 1px solid var(--rule); }
  .step:first-child { border-top: 0; }
  .step-hd { display: flex; align-items: center; gap: 8px; padding: 6px 12px; min-width: 0; }
  .step.fail { background: var(--fail-row); }
  .step-i { font: 700 10px var(--font-mono); color: var(--dim); min-width: 18px; }
  .step-cmd { font: 600 11.5px var(--font-mono); color: var(--brand); white-space: nowrap; }
  .step-pv { font: 11.5px var(--font-mono); color: var(--ink-2); flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .step-dur { margin-left: auto; font: 500 11px var(--font-mono); color: var(--dim); white-space: nowrap; }
  .step-err { padding: 6px 12px 8px 38px; font: 11.5px var(--font-mono); color: var(--err); white-space: pre-wrap; word-break: break-word; }
  .err-block { margin: 0; padding: 10px 14px; border-left: 3px solid var(--err); border-radius: 0 var(--radius-sm) var(--radius-sm) 0;
    background: var(--err-soft); color: var(--err); font: 11.5px/1.55 var(--font-mono); white-space: pre-wrap; word-break: break-word; max-height: 320px; overflow: auto; }
  .shot { display: block; max-width: 100%; max-height: 340px; border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--surface); }
  .step .shot { margin: 0 12px 10px 38px; max-width: calc(100% - 50px); }

  @media (max-width: 720px) {
    tr.sub > td, tr.skip-row > td { padding-left: 12px; }
    th.c-trace, td.c-trace, th.c-idx, td.idx { display: none; }
    .flow-nm { min-width: 140px; word-break: normal; overflow-wrap: anywhere; }
    .grp-meta { margin-left: 0; }
  }
  @media print {
    tr.sub { display: table-row !important; }
    .sub-in { contain: none; }
  }
`;

const _ICON = {
  csv: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>',
  print: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 01-2-2v-5a2 2 0 012-2h16a2 2 0 012 2v5a2 2 0 01-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>',
  expand: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="7 13 12 18 17 13"/><polyline points="7 6 12 11 17 6"/></svg>',
  chev: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="9 6 15 12 9 18"/></svg>',
  user: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7"/></svg>',
};

// ---------------------------------------------------------------------------
// JS nhúng trong report: lọc / tìm / mở step / xuất CSV
// ---------------------------------------------------------------------------
const _JS = `
(function () {
  var tb = document.getElementById('tb');
  var q = document.getElementById('q');
  var f = 'all';
  function sub(k) { return document.getElementById('d-' + k); }
  function setOpen(btn, open) {
    var d = sub(btn.getAttribute('data-k'));
    if (!d) return;
    d.hidden = !open;
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  tb.addEventListener('click', function (e) {
    var b = e.target.closest('.tg');
    if (b) setOpen(b, b.getAttribute('aria-expanded') !== 'true');
  });
  function apply() {
    var s = (q.value || '').trim().toLowerCase();
    var n = 0;
    tb.querySelectorAll('tr.res-row').forEach(function (r) {
      var ok = (f === 'all' || r.getAttribute('data-st') === f) && (!s || r.getAttribute('data-q').indexOf(s) >= 0);
      r.hidden = !ok;
      if (ok) n++;
      var b = r.querySelector('.tg');
      if (!ok && b) setOpen(b, false);
    });
    // Ẩn dòng nhóm không còn flow nào hiện
    tb.querySelectorAll('tr.grp').forEach(function (g) {
      var id = g.getAttribute('data-g');
      var any = tb.querySelector('tr.res-row[data-g="' + id + '"]:not([hidden])');
      var skip = tb.querySelector('tr.skip-row[data-g="' + id + '"]');
      var show = !!any || (!!skip && f === 'all' && !s);
      g.hidden = !show;
      if (skip) skip.hidden = !(f === 'all' && !s);
    });
    var none = document.getElementById('none');
    none.hidden = n > 0 || !tb.querySelector('tr.res-row');
    var shown = document.getElementById('shown');
    shown.textContent = (f === 'all' && !s) ? shown.getAttribute('data-all') : n + '/' + shown.getAttribute('data-total') + ' flow';
  }
  q.addEventListener('input', apply);
  document.querySelectorAll('[data-f]').forEach(function (b) {
    b.addEventListener('click', function () {
      f = b.getAttribute('data-f');
      document.querySelectorAll('[data-f]').forEach(function (x) { x.classList.toggle('on', x === b); });
      apply();
    });
  });
  var xall = document.getElementById('xall');
  if (xall) xall.addEventListener('click', function () {
    var btns = tb.querySelectorAll('tr.res-row:not([hidden]) .tg');
    var open = Array.prototype.some.call(btns, function (b) { return b.getAttribute('aria-expanded') !== 'true'; });
    btns.forEach(function (b) { setOpen(b, open); });
    xall.querySelector('span').textContent = open ? 'Thu gọn' : 'Mở tất cả';
  });
  // Có fail → mở sẵn chi tiết các flow fail
  tb.querySelectorAll('tr.res-row.is-fail .tg').forEach(function (b) { setOpen(b, true); });

  var csv = document.getElementById('csv');
  if (csv) csv.addEventListener('click', function () {
    var data = JSON.parse(document.getElementById('__report_json__').textContent);
    var suite = data.suite || data.name || 'Suite';
    var rows = [['Suite', 'Nhóm', 'Flow', 'Kết quả', 'Thời gian (s)', 'Lỗi']];
    var push = function (g, r) {
      rows.push([suite, g, r.name, r.passed ? 'PASS' : 'FAIL', r.duration != null ? (r.duration / 1000).toFixed(2) : '', r.error || '']);
    };
    if (data.groups) data.groups.forEach(function (g) { (g.results || []).forEach(function (r) { push(g.name || '', r); }); });
    else (data.results || []).forEach(function (r) { push('', r); });
    var text = rows.map(function (r) { return r.map(function (c) { return '"' + String(c).replace(/"/g, '""') + '"'; }).join(','); }).join('\\r\\n');
    var url = URL.createObjectURL(new Blob(['\\uFEFF' + text], { type: 'text/csv;charset=utf-8;' }));
    var a = document.createElement('a');
    a.href = url; a.download = String(suite).replace(/[^a-z0-9]+/gi, '_') + '.csv';
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    URL.revokeObjectURL(url);
  });
})();
`;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function _fmtMs(ms) {
  if (ms == null || isNaN(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`;
}

function _fmtTime(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function _rel(outputPath, file) {
  return path.relative(path.dirname(outputPath), file).split(path.sep).join('/');
}

function _flowLabel(name) {
  return String(name || '').replace(/\.ya?ml$/i, '');
}

function _resolveInfo(info) {
  const owner = info.owner ?? process.env.SYNORA_OWNER ?? '';
  return {
    env: info.env ?? process.env.SYNORA_ENV ?? '',
    owner: Array.isArray(owner) ? owner.join(', ') : String(owner),
    suiteFile: info.suiteFile ?? process.env.SYNORA_SUITE_FILE ?? '',
    browser: info.browser || '',
    baseUrl: info.baseUrl || '',
    startedAt: info.startedAt ? new Date(info.startedAt) : null,
  };
}

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------
function _buildSteps(steps, outputPath) {
  return steps.map((s) => {
    const ok = s.status === 'pass';
    let shot = '';
    if (s.screenshot && fs.existsSync(s.screenshot)) {
      shot = `<img class="shot" loading="lazy" src="${escapeHtml(_rel(outputPath, s.screenshot))}" alt="Ảnh step ${escapeHtml(s.index)}">`;
    }
    return `<div class="step ${ok ? '' : 'fail'}">
      <div class="step-hd">
        <span class="step-i">${escapeHtml(s.index)}</span>
        <span class="pill sm ${ok ? 'pass' : 'fail'}">${ok ? 'Pass' : 'Fail'}</span>
        <span class="step-cmd">${escapeHtml(s.cmd)}</span>
        <span class="step-pv" title="${escapeHtml(s.preview || '')}">${escapeHtml(s.preview || '')}</span>
        <span class="step-dur">${_fmtMs(s.durationMs)}</span>
      </div>
      ${s.error ? `<div class="step-err">${escapeHtml(s.error)}</div>` : ''}${shot}
    </div>`;
  }).join('');
}

function _buildFlowRow(r, key, idx, gid, groupName, outputPath) {
  const fail = !r.passed;
  const steps = r.steps || [];
  const hasShot = !!(r.screenshot && fs.existsSync(r.screenshot));
  const hasVideo=!!(r.videoFile&&fs.existsSync(r.videoFile));
  const hasDetail = !!(r.error || hasShot || hasVideo || r.traceFile || steps.length);
  const nFailStep = steps.filter((s) => s.status !== 'pass').length;

  let trace = '<span class="dim">—</span>';
  if (r.traceFile && fs.existsSync(r.traceFile)) {
    trace = `<a class="lnk" href="${escapeHtml(_rel(outputPath, r.traceFile))}">Trace</a>`;
  }

  const firstErr = r.error ? String(r.error).split('\n')[0] : '';
  const search = [r.name, groupName, r.error].filter(Boolean).join(' ').toLowerCase();
  const toggle = hasDetail
    ? `<button class="tg" type="button" aria-expanded="false" aria-controls="d-${key}" data-k="${key}">${_ICON.chev} Step${steps.length ? ` <span class="n">${steps.length}</span>` : ''}</button>`
    : '';

  const main = `<tr class="res-row ${fail ? 'is-fail' : ''}" data-k="${key}" data-g="${gid}" data-st="${fail ? 'fail' : 'pass'}" data-q="${escapeHtml(search)}">
    <td class="idx">${idx}</td>
    <td>
      <div class="flow-nm">${escapeHtml(_flowLabel(r.name))}</div>
      ${steps.length ? `<div class="flow-steps">${steps.length} step${nFailStep ? ` · ${nFailStep} fail` : ''}</div>` : ''}
      ${firstErr ? `<div class="flow-err" title="${escapeHtml(firstErr)}">${escapeHtml(firstErr)}</div>` : ''}
    </td>
    <td><span class="pill ${fail ? 'fail' : 'pass'}">${fail ? 'Fail' : 'Pass'}</span></td>
    <td class="num">${_fmtMs(r.duration)}</td>
    <td class="c-trace">${trace}</td>
    <td style="text-align:right">${toggle}</td>
  </tr>`;
  if (!hasDetail) return main;

  // Step fail đã hiện lỗi + ảnh của nó → không lặp lại khối Lỗi / Ảnh chụp bên dưới
  const failStep = steps.find((s) => s.status !== 'pass');
  const stepShot = !!(failStep && failStep.screenshot && fs.existsSync(failStep.screenshot));
  let inner = '';
  if (steps.length) inner += `<div class="lbl">Step</div><div class="steps">${_buildSteps(steps, outputPath)}</div>`;
  if (r.error && !(failStep && failStep.error)) inner += `<div class="lbl">Lỗi</div><pre class="err-block">${escapeHtml(r.error)}</pre>`;
  if (hasShot && !stepShot) {
    inner += `<div class="lbl">Ảnh chụp</div><img class="shot" loading="lazy" src="${escapeHtml(_rel(outputPath, r.screenshot))}" alt="Ảnh chụp">`;
  }
  if(r.traceFile&&fs.existsSync(r.traceFile))inner+=`<div class="lbl"><a class="lnk" href="${escapeHtml(_rel(outputPath,r.traceFile))}" download>Trace (sensitive local evidence)</a></div>`;
  if(hasVideo)inner+=`<div class="lbl"><a class="lnk" href="${escapeHtml(_rel(outputPath,r.videoFile))}" download>Video (sensitive local evidence)</a></div>`;
  return main + `<tr class="sub" id="d-${key}" data-for="${key}" hidden><td colspan="6"><div class="sub-in">${inner}</div></td></tr>`;
}

function _buildGroupRows(g, gi, showHeader, counter, outputPath) {
  const results = g.results || [];
  const gPassed = results.filter((r) => r.passed).length;
  const gFailed = results.length - gPassed;
  const gDur = results.reduce((s, r) => s + (r.duration ?? 0), 0);
  const gid = `g${gi}`;
  const name = g.name ?? `Nhóm ${gi + 1}`;

  let html = '';
  if (showHeader) {
    const pill = g.skipped
      ? '<span class="pill sm skip">Bỏ qua</span>'
      : gFailed ? `<span class="pill sm fail">${gFailed} fail</span>` : '<span class="pill sm pass">Pass</span>';
    const meta = g.skipped ? 'dependsOn chưa pass' : `${gPassed}/${results.length} pass · ${_fmtMs(gDur)}`;
    html += `<tr class="grp" data-g="${gid}"><td colspan="6"><div class="grp-in">
      <span class="grp-nm">${escapeHtml(name)}</span>${pill}<span class="grp-meta">${meta}</span></div></td></tr>`;
  }
  if (g.skipped) {
    html += `<tr class="skip-row" data-g="${gid}"><td colspan="6">Nhóm bị bỏ qua vì nhóm phụ thuộc (dependsOn) chưa pass</td></tr>`;
    return html;
  }
  results.forEach((r) => {
    counter.n++;
    html += _buildFlowRow(r, `r${counter.n}`, counter.n, gid, name, outputPath);
  });
  return html;
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------
function _pageFrame({ suiteName, groups, grouped, outputPath, reportJson, info }) {
  const branding=readBranding();
  const customLogo=brandingLogo(branding);
  const { logo, theme, css } = _brand();
  const meta = _resolveInfo(info || {});
  const all = groups.flatMap((g) => g.results || []);
  const total = all.length;
  const passed = all.filter((r) => r.passed).length;
  const failed = total - passed;
  const duration = all.reduce((s, r) => s + (r.duration ?? 0), 0);
  const skippedGroups = groups.filter((g) => g.skipped).length;
  const allPass = failed === 0 && total > 0;
  const rate = total ? Math.round((passed / total) * 1000) / 10 : 0;
  const passPct = total ? (passed / total) * 100 : 0;
  const hasDetail = all.some((r) => r.error || (r.steps && r.steps.length) || r.screenshot || r.traceFile || r.videoFile);
  const now = new Date();
  const started = meta.startedAt || new Date(now.getTime() - duration);
  const jsonData = JSON.stringify(reportJson).replace(/</g, '\\u003c');

  const counter = { n: 0 };
  const rows = groups.map((g, gi) => _buildGroupRows(g, gi, grouped, counter, outputPath)).join('');

  const status = allPass ? 'pass' : total ? 'fail' : 'none';
  const statusText = allPass ? 'Pass' : total ? `${failed} fail` : 'Không có flow';
  const metaLine = [
    meta.env ? `<span>Env <b>${escapeHtml(meta.env)}</b></span>` : '',
    `<span class="m-own">${_ICON.user}Owner <b>${escapeHtml(meta.owner || 'chưa có')}</b></span>`,
    meta.browser ? `<span>Browser <b>${escapeHtml(meta.browser)}</b></span>` : '',
    meta.baseUrl ? `<span>Base URL <b class="mono">${escapeHtml(meta.baseUrl)}</b></span>` : '',
    `<span>Bắt đầu <b>${_fmtTime(started)}</b></span>`,
    `<span>Kết thúc <b>${_fmtTime(now)}</b></span>`,
    `<span>Thời lượng <b>${_fmtMs(duration)}</b></span>`,
    grouped ? `<span>Nhóm <b>${groups.length}${skippedGroups ? ` (${skippedGroups} bỏ qua)` : ''}</b></span>` : '',
  ].filter(Boolean).join('');
  const crumb = meta.suiteFile
    ? escapeHtml(meta.suiteFile).replace(/\//g, '<span class="sep">/</span>')
    : `${grouped ? 'suites' : 'flows'}<span class="sep">/</span>${escapeHtml(suiteName)}`;
  const allText = `${passed} pass · ${failed} fail`;

  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8"/>
  <meta name="viewport" content="width=device-width, initial-scale=1"/>
  <title>${escapeHtml(suiteName)} · Synora Web Report</title>
  ${logo ? `<link rel="icon" type="image/svg+xml" href="${logo}">` : ''}
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&subset=vietnamese&display=swap" rel="stylesheet">
  <link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600;700&display=swap" rel="stylesheet">
  ${theme ? `<script>${theme}</script>` : ''}
  <style>${css}\n${_WEB_CSS}\n${branding.customAccent?':root{--brand:'+branding.accent+'}':''}.detail-head,.detail-head.st-pass,.detail-head.st-fail,.detail-head.st-error,.detail-head.st-cancelled{border:1px solid var(--border)}@media print{tr.sub{display:table-row!important}}</style>
</head>
<body>
  <script id="__report_json__" type="application/json">${jsonData}</script>
  <div class="syn-accent"></div>
  <header class="syn-header">
    ${logo ? `<img class="syn-logo" src="${customLogo?'data:'+customLogo.type+';base64,'+customLogo.bytes.toString('base64'):logo}" alt="${escapeHtml(branding.productName)}" width="42" height="42">` : ''}
    <div class="syn-brand-text">
      <div class="syn-title">${escapeHtml(branding.productName)} <em>Web Studio</em></div>
      <div class="syn-sub">Run report<span class="sep">·</span>Playwright<span class="sep">·</span>${escapeHtml(branding.organizationName||'Web Studio')}</div>
    </div>
    <div class="syn-header-right">${theme ? '<button class="syn-theme-btn" data-syn-theme></button>' : ''}</div>
  </header>

  <main class="page">
    <div class="crumb">${crumb}</div>

    <section class="detail-head st-${allPass ? 'pass' : total ? 'fail' : 'cancelled'}">
      <div class="main">
        <h1>${escapeHtml(suiteName)} <span class="pill ${status}">${statusText}</span></h1>
        <div class="meta-line">${metaLine}</div>
      </div>
      <div class="detail-actions">
        <button class="btn ghost" type="button" id="csv">${_ICON.csv} CSV</button>
        <button class="btn ghost" type="button" onclick="window.print()">${_ICON.print} In / PDF</button>
      </div>
    </section>

    <section class="stats">
      <div class="stat"><div class="k">Flow</div><div class="v">${total}</div>
        <div class="s"><div class="rate-bar"><i class="p" style="width:${passPct.toFixed(1)}%"></i><i class="f" style="width:${(100 - passPct).toFixed(1)}%"></i></div></div></div>
      <div class="stat ok"><div class="k">Pass</div><div class="v">${passed}</div></div>
      <div class="stat ${failed ? 'bad' : ''}"><div class="k">Fail</div><div class="v">${failed}</div></div>
      <div class="stat ${rate >= 95 ? 'ok' : rate >= 80 ? 'warn' : 'bad'}"><div class="k">Pass rate</div><div class="v">${rate}%</div></div>
      <div class="stat"><div class="k">Thời lượng</div><div class="v">${_fmtMs(duration)}</div></div>
    </section>

    <section class="panel">
      <div class="panel-hd">
        <div class="panel-title">Kết quả theo flow<small id="shown" data-all="${allText}" data-total="${total}">${allText}</small></div>
        <div class="panel-tools">
          <div class="search">${_ICON.search}<input id="q" type="search" placeholder="Lọc flow / nhóm / lỗi…" aria-label="Lọc flow"></div>
          <div class="seg" role="group" aria-label="Lọc kết quả">
            <button type="button" data-f="all" class="on">Tất cả<span class="n">${total}</span></button>
            <button type="button" data-f="pass">Pass<span class="n">${passed}</span></button>
            <button type="button" data-f="fail">Fail<span class="n">${failed}</span></button>
          </div>
          ${hasDetail ? `<button class="btn ghost btn-sm" type="button" id="xall">${_ICON.expand} <span>Mở tất cả</span></button>` : ''}
        </div>
      </div>
      <div class="tbl-scroll">
        <table>
          <thead><tr>
            <th class="c-idx" style="text-align:center">#</th><th>Flow</th><th>Kết quả</th>
            <th style="text-align:right">Thời gian</th><th class="c-trace">Trace</th><th></th>
          </tr></thead>
          <tbody id="tb">${rows || '<tr class="empty-row"><td colspan="6">Không có flow nào</td></tr>'}
            <tr class="empty-row" id="none" hidden><td colspan="6">Không có flow khớp bộ lọc</td></tr>
          </tbody>
        </table>
      </div>
    </section>

    <div class="foot">${escapeHtml(branding.footer)} · ${_fmtTime(now)}</div>
  </main>
  <script>${_JS}</script>
</body>
</html>`;
}

// ---------------------------------------------------------------------------
// Flat HTML report (synora-test run)
// ---------------------------------------------------------------------------
function generateHtmlReport(results, outputPath, info = {}) {
  const total = results.length;
  const passed = results.filter(r => r.passed).length;
  const failed = total - passed;
  const duration = results.reduce((s, r) => s + (r.duration ?? 0), 0);
  const suiteName = info.name || 'Test Report';

  const reportJson = {
    suite: path.basename(outputPath, path.extname(outputPath)),
    summary: { total, passed, failed, duration, timestamp: new Date().toISOString() },
    results: results.map(r => ({
      name: r.name, passed: r.passed, duration: r.duration ?? null,
      ...(r.error ? { error: r.error } : {}),
    })),
  };

  const html = _pageFrame({
    suiteName,
    groups: [{ name: 'Flow', skipped: false, results }],
    grouped: false, outputPath, reportJson, info,
  });

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, html, 'utf8');
}

// Structured step metadata is the stable consumer contract; HTML remains the
// detailed local evidence. Never export preview/locator/input/error/screenshot
// fields in a step (these may contain credentials or application data).
const REPORT_COMMANDS = new Set([
  'openLink', 'tapOn', 'doubleTapOn', 'inputText', 'pressKey', 'clearText',
  'scroll', 'waitForVisible', 'waitForHidden', 'assertVisible', 'assertNotVisible',
  'assertText', 'assertTitle', 'assertUrl', 'assertScreenshot', 'selectOption',
  'check', 'uncheck', 'hover', 'setInputFiles', 'wait', 'waitForLoadState',
  'runIf', 'loop', 'api', 'call', 'capture'
]);
function reportSteps(steps) {
  if (!Array.isArray(steps)) return undefined;
  return steps.slice(0, 1000).map((raw, position) => {
    const step = raw && typeof raw === 'object' ? raw : {};
    return {
      index: Number.isSafeInteger(step.index) && step.index > 0 ? step.index : position + 1,
      ...(REPORT_COMMANDS.has(step.cmd) ? {cmd: step.cmd} : {}),
      status: ['pass', 'fail', 'skip'].includes(step.status) ? step.status : 'unknown',
      ...(typeof step.durationMs === 'number' && Number.isFinite(step.durationMs) && step.durationMs >= 0 ? {durationMs: step.durationMs} : {})
    };
  });
}

function generateJsonReport(results, outputPath) {
  const total = results.length;
  const passed = results.filter(r => r.passed).length;
  const report = {
    summary: {
      total, passed, failed: total - passed,
      duration: results.reduce((s, r) => s + (r.duration ?? 0), 0),
      timestamp: new Date().toISOString(),
    },
    results: results.map(r => {
      const out = { name: r.name, passed: r.passed, duration: r.duration ?? null };
      if (Array.isArray(r.steps)) out.steps = reportSteps(r.steps);
      if (r.error) out.error = r.error;
      if (r.screenshot) out.screenshot = path.relative(path.dirname(outputPath), r.screenshot);
      if (r.traceFile) out.traceFile = path.relative(path.dirname(outputPath), r.traceFile);
      if(r.videoFile)out.videoFile=path.relative(path.dirname(outputPath),r.videoFile);
      if(mediaRecords(r.media).length)out.media=mediaRecords(r.media);
      return out;
    }),
  };
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, JSON.stringify(report, null, 2), 'utf8');
}

// ---------------------------------------------------------------------------
// Grouped HTML report (synora-test suite)
// ---------------------------------------------------------------------------
function generateGroupedHtmlReport(suiteName, groups, outputPath, info = {}) {
  const allResults = groups.flatMap(g => g.results || []);
  const total = allResults.length;
  const passed = allResults.filter(r => r.passed).length;
  const failed = total - passed;
  const duration = allResults.reduce((s, r) => s + (r.duration ?? 0), 0);

  const reportJson = {
    suite: suiteName,
    summary: { total, passed, failed, duration, timestamp: new Date().toISOString() },
    groups: groups.map(g => ({
      name: g.name, skipped: g.skipped ?? false,
      summary: {
        total: (g.results || []).length,
        passed: (g.results || []).filter(r => r.passed).length,
        failed: (g.results || []).filter(r => !r.passed).length,
        duration: (g.results || []).reduce((s, r) => s + (r.duration ?? 0), 0),
      },
      results: (g.results || []).map(r => ({
        name: r.name, passed: r.passed, duration: r.duration ?? null,
        ...(r.error ? { error: r.error } : {}),
      })),
    })),
  };

  const html = _pageFrame({ suiteName, groups, grouped: true, outputPath, reportJson, info });

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, html, 'utf8');
}

function generateGroupedJsonReport(suiteName, groups, outputPath) {
  const allResults = groups.flatMap(g => g.results || []);
  const total = allResults.length;
  const passed = allResults.filter(r => r.passed).length;

  const report = {
    suite: suiteName,
    summary: {
      total, passed, failed: total - passed,
      duration: allResults.reduce((s, r) => s + (r.duration ?? 0), 0),
      timestamp: new Date().toISOString(),
    },
    groups: groups.map(g => ({
      name: g.name,
      skipped: g.skipped ?? false,
      summary: {
        total: (g.results || []).length,
        passed: (g.results || []).filter(r => r.passed).length,
        failed: (g.results || []).filter(r => !r.passed).length,
        duration: (g.results || []).reduce((s, r) => s + (r.duration ?? 0), 0),
      },
      results: (g.results || []).map(r => {
        const out = { name: r.name, passed: r.passed, duration: r.duration ?? null };
      if (Array.isArray(r.steps)) out.steps = reportSteps(r.steps);
        if (r.error) out.error = r.error;
        if (r.screenshot) out.screenshot = path.relative(path.dirname(outputPath), r.screenshot);
        if (r.traceFile) out.traceFile = path.relative(path.dirname(outputPath), r.traceFile);
      if(r.videoFile)out.videoFile=path.relative(path.dirname(outputPath),r.videoFile);
      if(mediaRecords(r.media).length)out.media=mediaRecords(r.media);
        return out;
      }),
    })),
  };

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, JSON.stringify(report, null, 2), 'utf8');
}


module.exports = { generateHtmlReport, generateJsonReport, generateGroupedHtmlReport, generateGroupedJsonReport };
