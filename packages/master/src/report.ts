// HTML report (tĩnh, tự chứa) + webhook Teams/Slack cho 1 master run
//
// Giao diện chung của report Synora (shared/brand/synora/synora-report.css) — cùng khung với
// report của Synora DB / API Testing: header logo + theme, detail-head, stats, panel, dark mode.
// Logo + CSS + synora-theme.js đọc lúc sinh report rồi nhúng thẳng vào file.

import * as fs from 'fs';
import * as path from 'path';
import { RunRecord, StepResult, WebhookConfig } from './types';
import { httpJson } from './tools';

const esc = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const fmtVal = (v: unknown) => (typeof v === 'object' ? JSON.stringify(v) : String(v ?? ''));

export function fmtDuration(ms?: number): string {
  if (ms === undefined || isNaN(ms)) return '–';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}
const fmtMs = (ms?: number) => ms == null || isNaN(ms) ? '—' : ms < 1000 ? `${ms}ms` : ms < 60000 ? `${(ms / 1000).toFixed(1)}s` : fmtDuration(ms);
const fmtTime = (iso?: string) => {
  if (!iso) return '—';
  const d = new Date(iso), p = (n: number) => String(n).padStart(2, '0');
  return isNaN(d.getTime()) ? '—' : `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

const BRAND_DIR = require('@synora-test/studio').assetDir;
let brandCache: { logo: string; theme: string; css: string } | null = null;
function brand() {
  if (brandCache) return brandCache;
  const read = (f: string, enc?: BufferEncoding) => { try { return fs.readFileSync(path.join(BRAND_DIR, f), enc as BufferEncoding); } catch { return ''; } };
  const svg = read('synora-logo.svg');
  brandCache = {
    logo: svg ? 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64') : '',
    theme: String(read('synora-theme.js', 'utf8') || ''),
    css: String(read('synora-report.css', 'utf8') || ''),
  };
  return brandCache;
}

const ST_LABEL: Record<string, string> = { pass: 'Pass', fail: 'Fail', running: 'Đang chạy', skip: 'Bỏ qua', cancelled: 'Đã huỷ', pending: 'Chờ', queued: 'Đang chờ', disabled: 'Tắt' };
const ST_PILL: Record<string, string> = { pass: 'pass', fail: 'fail', running: 'warn', skip: 'skip', cancelled: 'cancelled', pending: 'skip', queued: 'skip', disabled: 'none' };
const stPill = (st: string, sm = false) => `<span class="pill ${ST_PILL[st] || 'skip'}${sm ? ' sm' : ''}">${esc(ST_LABEL[st] || st)}</span>`;
const KIND_TAG: Record<string, string> = { init: 'purple', set: 'ok', use: 'env', miss: 'bad' };
const KIND_LABEL: Record<string, string> = { init: 'init', set: 'ghi', use: 'đọc', miss: 'thiếu' };
const TOOL_SHORT: Record<string, string> = { api: 'API', web: 'WEB', database: 'DB', mobile: 'MOBILE', shell: 'SHELL', http: 'HTTP', wait: 'WAIT', set: 'SET' };

const ICON = {
  print: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 01-2-2v-5a2 2 0 012-2h16a2 2 0 012 2v5a2 2 0 01-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>',
  ext: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 13v6a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>',
};

function stepRow(s: StepResult, i: number): string {
  const outs = Object.entries(s.outputs || {}).map(([k, v]) => `<div class="mono" style="font-size:11px">${esc(k)} = ${esc(fmtVal(v).slice(0, 200))}</div>`).join('');
  return `<tr class="res-row ${s.status === 'fail' ? 'is-fail' : ''}">
    <td class="idx">${i + 1}</td>
    <td><div style="font-weight:600">${esc(s.name)}</div><div class="mono dim" style="font-size:11px">${esc(s.id)}</div></td>
    <td><span class="tag">${esc(TOOL_SHORT[s.tool] || s.tool)}</span></td>
    <td>${stPill(s.status)}${s.attempt > 1 ? ` <span class="dim" style="font-size:11px">lần ${s.attempt}</span>` : ''}</td>
    <td class="num">${fmtMs(s.durationMs)}</td>
    <td>${esc(s.summary ?? '')}${s.reason ? `<div style="font-size:11.5px;color:${s.status === 'fail' ? 'var(--err)' : 'var(--warn)'}">${esc(s.reason)}</div>` : ''}</td>
    <td class="hide-sm">${outs || '<span class="dim">—</span>'}</td>
    <td>${s.reportUrl ? `<a class="btn ghost btn-sm" href="${esc(s.reportUrl)}" target="_blank" rel="noopener">${ICON.ext} Report</a>` : ''}</td>
  </tr>`;
}

export function renderReport(run: RunRecord): string {
  const base=brand();
  const {readBranding,brandingLogo}=require('@synora-test/core/config');
  const b=readBranding(); const custom=brandingLogo(b);const logo=custom?'data:'+custom.type+';base64,'+custom.bytes.toString('base64'):base.logo;
  const {theme}=base;
  const fontCss=fs.readFileSync(path.join(BRAND_DIR,'synora-studio-fonts.css'),'utf8').replace(/url\('\.\/fonts\/([a-z0-9-]+\.woff2)'\)/gi,(_:string,name:string)=>"url('data:font/woff2;base64,"+fs.readFileSync(path.join(BRAND_DIR,'fonts',name)).toString('base64')+"')");
  const css=fontCss+base.css+'\n:root{--font-sans:Studio Plex,Arial,sans-serif;--font-mono:Studio Mono,monospace;'+(b.customAccent?'--brand:'+b.accent+';':'')+'}';
  const durMs = run.endedAt ? Date.parse(run.endedAt) - Date.parse(run.startedAt) : undefined;
  const count = (st: string) => run.steps.filter(s => s.status === st).length;
  const pass = count('pass'), fail = count('fail'), skip = count('skip') + count('disabled') + count('cancelled');
  const ran = pass + fail;
  const rate = ran ? Math.round(pass / ran * 1000) / 10 : 0;
  const total = run.steps.length;
  const st = run.state === 'pass' ? 'pass' : run.state === 'cancelled' ? 'cancelled' : run.state === 'fail' ? 'fail' : 'skip';
  const vars = run.options?.vars ? Object.entries(run.options.vars).map(([k, v]) => `${k}=${fmtVal(v)}`).join(', ') : '';
  const ov = run.options?.toolOverrides ? Object.entries(run.options.toolOverrides).map(([k, v]) => `${TOOL_SHORT[k] || k} ${v ? 'on' : 'off'}`).join(', ') : '';
  const env = typeof run.options?.vars?.env === 'string' ? String(run.options.vars.env) : (typeof run.context?.vars?.env === 'string' ? String(run.context.vars.env) : '');

  const meta = [
    env ? `<span>Env <b>${esc(env)}</b></span>` : '',
    `<span>Trigger <b>${esc(run.trigger)}</b></span>`,
    run.provenance ? `<span>Engine <b>${esc(run.provenance.engine)}${run.provenance.reviewed?' · reviewed':''}</b></span><span title="SHA-256">Scenario digest <b class="mono">${esc(run.provenance.scenarioSha256)}</b></span>` : '',
    `<span>Bắt đầu <b>${esc(fmtTime(run.startedAt))}</b></span>`,
    run.endedAt ? `<span>Kết thúc <b>${esc(fmtTime(run.endedAt))}</b></span>` : '',
    `<span>Thời lượng <b>${fmtDuration(durMs)}</b></span>`,
    vars ? `<span>Vars <b class="mono">${esc(vars)}</b></span>` : '',
    ov ? `<span>Tool <b>${esc(ov)}</b></span>` : '',
    `<span>Run <b class="mono">${esc(run.id)}</b></span>`,
  ].filter(Boolean).join('');

  const tools = (run.plan?.tools || []).filter(t => t.used)
    .map(t => `<span class="tag ${t.enabled ? 'ok' : ''}">${esc(TOOL_SHORT[t.id] || t.id)} ${t.enabled ? 'ON' : 'OFF'} · ${esc(t.source)}</span>`).join(' ');
  const pathHtml = run.steps.map(s => `${stPill(s.status, true)} <span class="mono" style="font-size:11.5px">${esc(TOOL_SHORT[s.tool] || s.tool)} · ${esc(s.id)}</span>`)
    .join('<span class="dim" style="margin:0 8px">→</span>');

  const dataRows = run.data.map(d => `<tr><td class="num" style="text-align:left">${esc(new Date(d.ts).toLocaleTimeString('vi-VN'))}</td><td class="mono">${esc(d.stepId ?? '—')}</td>
    <td><span class="tag ${KIND_TAG[d.kind] || ''}">${esc(KIND_LABEL[d.kind] || d.kind)}</span></td><td class="mono">${esc(d.key)}</td><td class="mono" style="word-break:break-all">${esc(fmtVal(d.value).slice(0, 300))}</td><td class="dim">${esc(d.note ?? '')}</td></tr>`).join('');

  const logs = [
    run.log.length ? `<details class="log"><summary><b>Run</b> <span class="dim">${run.log.length} dòng</span></summary><pre class="console">${esc(run.log.join('\n'))}</pre></details>` : '',
    ...run.steps.filter(s => s.lines.length).map(s => `<details class="log" ${s.status === 'fail' ? 'open' : ''}><summary>${stPill(s.status, true)} <b class="mono">${esc(s.id)}</b> — ${esc(s.name)} <span class="dim">${s.lines.length} dòng</span></summary><pre class="console">${esc(s.lines.join('\n'))}</pre></details>`),
  ].filter(Boolean).join('');

  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${esc(run.scenarioName)} · ${esc(b.productName)} Master Report</title>
  ${logo ? `<link rel="icon" type="image/svg+xml" href="${logo}">` : ''}
  ${theme ? `<script>${theme}</script>` : ''}
  <style>${css}</style>
</head>
<body>
  <div class="syn-accent"></div>
  <header class="syn-header">
    ${logo ? `<img class="syn-logo" src="${logo}" alt="${esc(b.productName)}" width="42" height="42">` : ''}
    <div class="syn-brand-text">
      <div class="syn-title">${esc(b.productName)} <em>Master Suite</em></div>
      <div class="syn-sub">Run report<span class="sep">·</span>Kịch bản YAML<span class="sep">·</span>${esc(b.organizationName||"Cross-tool orchestration")}</div>
    </div>
    <div class="syn-header-right">${theme ? '<button class="syn-theme-btn" data-syn-theme></button>' : ''}</div>
  </header>

  <main class="page">
    <div class="crumb">scenarios<span class="sep">/</span>${esc(run.scenarioFile ?? '—')}</div>

    <section class="detail-head st-${st}">
      <div class="main">
        <h1>${esc(run.scenarioName)} ${stPill(run.state)}</h1>
        <div class="meta-line">${meta}</div>
      </div>
      <div class="detail-actions">
        <button class="btn ghost" type="button" onclick="window.print()">${ICON.print} In / PDF</button>
      </div>
    </section>

    <section class="stats">
      <div class="stat"><div class="k">Step</div><div class="v">${total}</div>
        <div class="s"><div class="rate-bar"><i class="p" style="width:${total ? pass / total * 100 : 0}%"></i><i class="f" style="width:${total ? fail / total * 100 : 0}%"></i><i class="e" style="width:${total ? skip / total * 100 : 0}%"></i></div></div></div>
      <div class="stat ok"><div class="k">Pass</div><div class="v">${pass}</div></div>
      <div class="stat ${fail ? 'bad' : ''}"><div class="k">Fail</div><div class="v">${fail}</div></div>
      <div class="stat ${skip ? 'warn' : ''}"><div class="k">Skip / tắt</div><div class="v">${skip}</div></div>
      <div class="stat ${!ran ? '' : rate >= 95 ? 'ok' : rate >= 80 ? 'warn' : 'bad'}"><div class="k">Pass rate</div><div class="v">${ran ? rate + '%' : '—'}</div><div class="s">trên ${ran} step đã chạy</div></div>
      <div class="stat"><div class="k">Thời lượng</div><div class="v">${fmtDuration(durMs)}</div></div>
    </section>

    <section class="panel">
      <div class="panel-hd"><div class="panel-title">Đường đi<small>${total} step</small></div><div class="panel-tools">${tools}</div></div>
      <div class="panel-bd" style="line-height:2.2">${pathHtml || '<span class="dim">Không có step</span>'}</div>
    </section>

    <section class="panel">
      <div class="panel-hd"><div class="panel-title">Kết quả theo step<small>${pass} pass · ${fail} fail · ${skip} skip</small></div></div>
      <div class="tbl-scroll"><table>
        <thead><tr><th style="text-align:center">#</th><th>Step</th><th>Tool</th><th>Kết quả</th><th style="text-align:right">Thời gian</th><th>Tóm tắt</th><th class="hide-sm">Output</th><th></th></tr></thead>
        <tbody>${run.steps.map(stepRow).join('') || '<tr class="empty-row"><td colspan="8">Không có step</td></tr>'}</tbody>
      </table></div>
    </section>

    <section class="panel">
      <div class="panel-hd"><div class="panel-title">Data truyền giữa step<small>${run.data.length} dòng</small></div></div>
      <div class="tbl-scroll"><table>
        <thead><tr><th>Giờ</th><th>Step</th><th>Loại</th><th>Key</th><th>Giá trị</th><th>Ghi chú</th></tr></thead>
        <tbody>${dataRows || '<tr class="empty-row"><td colspan="6">Không có</td></tr>'}</tbody>
      </table></div>
    </section>

    <section class="panel">
      <div class="panel-hd"><div class="panel-title">Log</div></div>
      ${logs || '<div class="panel-bd dim">Không có log</div>'}
    </section>

    <div class="foot">${esc(b.customFooter?b.footer:b.productName+" Master Suite")} · ${esc(fmtTime(run.startedAt))}</div>
  </main>
</body>
</html>`;
}

export async function sendWebhook(cfg: WebhookConfig | undefined, run: RunRecord, reportUrl: string): Promise<{ sent: boolean; error?: string } | undefined> {
  if (!cfg?.enabled || !cfg.url) return undefined;
  return {sent:false,error:'Webhooks are disabled in the standalone package.'};
}
