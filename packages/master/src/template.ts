// ─────────────────────────────────────────────────────────────────────────────
// Template engine cho kịch bản
//
//   ${vars.sampleId}              biến trong context
//   ${steps.create.sampleId}      output của step "create"
//   ${env.HOME}              biến môi trường của process
//   ${run.id} ${run.startedAt}
//   ${now}  ${now:YYYYMMDD}  ${now:YYYY-MM-DD HH:mm:ss}
//   ${random:6}              chuỗi 6 chữ số ngẫu nhiên
//   ${uuid}
//   ${vars.sampleId | 12345}      fallback khi không có giá trị
//
// Nếu cả chuỗi chỉ là 1 biểu thức → giữ nguyên kiểu (number/object/...).
// ─────────────────────────────────────────────────────────────────────────────

import { randomUUID } from 'crypto';

export interface TemplateContext {
  vars: Record<string, unknown>;
  steps: Record<string, Record<string, unknown>>;
  run: { id: string; startedAt: string };
}

export interface ResolveTrace {
  used: Array<{ ref: string; value: unknown }>;
  missing: string[];
}

const EXPR_RE = /\$\{([^}]+)\}/g;
const SINGLE_RE = /^\$\{([^}]+)\}$/;

export function getPath(obj: unknown, p: string | undefined): unknown {
  if (!p) return obj;
  const parts = p.replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean);
  let cur: unknown = obj;
  for (const part of parts) {
    if (cur === null || cur === undefined) return undefined;
    if (typeof cur === 'string') {
      // Cho phép đi sâu vào chuỗi JSON (VD: response body dạng text)
      try { cur = JSON.parse(cur); } catch { return undefined; }
    }
    if (typeof cur !== 'object') return undefined;
    const rec = cur as Record<string, unknown>;
    if (['__proto__','prototype','constructor'].includes(part.toLowerCase())) return undefined;
    if (Object.hasOwn(rec, part)) { cur = rec[part]; continue; }
    // Không phân biệt hoa thường cho key
    const k = Object.keys(rec).find(x => x.toLowerCase() === part.toLowerCase());
    cur = k ? rec[k] : undefined;
  }
  return cur;
}

function pad(n: number, w = 2): string { return String(n).padStart(w, '0'); }

export function formatDate(d: Date, fmt: string): string {
  return fmt
    .replace(/YYYY/g, String(d.getFullYear()))
    .replace(/MM/g, pad(d.getMonth() + 1))
    .replace(/DD/g, pad(d.getDate()))
    .replace(/HH/g, pad(d.getHours()))
    .replace(/mm/g, pad(d.getMinutes()))
    .replace(/ss/g, pad(d.getSeconds()));
}

function isMissing(v: unknown): boolean {
  return v === undefined || v === null;
}

/** Đánh giá 1 biểu thức bên trong ${...} */
function evalExpr(raw: string, ctx: TemplateContext, trace?: ResolveTrace): unknown {
  const [exprPart, ...fallbackParts] = raw.split('|');
  const expr = exprPart.trim();
  const fallback = fallbackParts.length ? fallbackParts.join('|').trim().replace(/^['"]|['"]$/g, '') : undefined;

  let value: unknown;
  let isRef = false;

  if (expr === 'now' || expr.startsWith('now:')) {
    value = expr === 'now' ? new Date().toISOString() : formatDate(new Date(), expr.slice(4));
  } else if (expr.startsWith('random:')) {
    const n = Math.max(1, Math.min(18, parseInt(expr.slice(7), 10) || 6));
    value = Array.from({ length: n }, () => Math.floor(Math.random() * 10)).join('');
  } else if (expr === 'uuid') {
    value = randomUUID();
  } else if (expr.startsWith('env.')) {
    value = process.env[expr.slice(4)];
    isRef = true;
  } else if (expr.startsWith('vars.')) {
    value = getPath(ctx.vars, expr.slice(5));
    isRef = true;
  } else if (expr.startsWith('steps.')) {
    value = getPath(ctx.steps, expr.slice(6));
    isRef = true;
  } else if (expr.startsWith('run.')) {
    value = getPath(ctx.run, expr.slice(4));
  } else {
    // Không có prefix → coi là vars.<expr>
    value = getPath(ctx.vars, expr);
    isRef = true;
  }

  if (isMissing(value) && fallback !== undefined) value = fallback;
  if (trace && isRef) {
    if (isMissing(value)) trace.missing.push(expr);
    else trace.used.push({ ref: expr, value });
  }
  return value;
}

export function resolveString(s: string, ctx: TemplateContext, trace?: ResolveTrace): unknown {
  const single = s.match(SINGLE_RE);
  if (single) return evalExpr(single[1], ctx, trace);
  return s.replace(EXPR_RE, (_m, e: string) => {
    const v = evalExpr(e, ctx, trace);
    if (isMissing(v)) return '';
    return typeof v === 'object' ? JSON.stringify(v) : String(v);
  });
}

export function resolveDeep<T>(value: T, ctx: TemplateContext, trace?: ResolveTrace): T {
  if (typeof value === 'string') return resolveString(value, ctx, trace) as unknown as T;
  if (Array.isArray(value)) return value.map(v => resolveDeep(v, ctx, trace)) as unknown as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k,v]) => [k,resolveDeep(v,ctx,trace)])) as T;
  }
  return value;
}

/** Liệt kê các tham chiếu data (vars.x / steps.a.b) trong 1 giá trị — dùng cho plan */
export function collectRefs(value: unknown, acc: Set<string> = new Set()): Set<string> {
  if (typeof value === 'string') {
    for (const m of value.matchAll(EXPR_RE)) {
      const expr = m[1].split('|')[0].trim();
      if (/^(now|random:|uuid|run\.|env\.)/.test(expr)) continue;
      acc.add(expr.startsWith('vars.') || expr.startsWith('steps.') ? expr : `vars.${expr}`);
    }
  } else if (Array.isArray(value)) {
    value.forEach(v => collectRefs(v, acc));
  } else if (value && typeof value === 'object') {
    Object.values(value).forEach(v => collectRefs(v, acc));
  }
  return acc;
}

function stripQuotes(s: string): string {
  const t = s.trim();
  return /^(['"]).*\1$/.test(t) ? t.slice(1, -1) : t;
}

/**
 * Đánh giá điều kiện `when`. Hỗ trợ: ==, !=, &&, ||, !x, true/false.
 * Mỗi vế đã resolve template trước.
 */
export function evalCondition(expr: string, ctx: TemplateContext, trace?: ResolveTrace): boolean {
  const orParts = expr.split('||');
  if (orParts.length > 1) return orParts.some(p => evalCondition(p, ctx, trace));
  const andParts = expr.split('&&');
  if (andParts.length > 1) return andParts.every(p => evalCondition(p, ctx, trace));

  const e = expr.trim();
  const cmp = e.match(/^(.*?)\s*(==|!=)\s*(.*)$/);
  if (cmp) {
    const l = stripQuotes(String(resolveString(cmp[1].trim(), ctx, trace) ?? ''));
    const r = stripQuotes(String(resolveString(cmp[3].trim(), ctx, trace) ?? ''));
    return cmp[2] === '==' ? l === r : l !== r;
  }
  if (e.startsWith('!')) return !evalCondition(e.slice(1), ctx, trace);
  const v = resolveString(e, ctx, trace);
  if (v === undefined || v === null) return false;
  const s = stripQuotes(String(v)).toLowerCase();
  return !(s === '' || s === 'false' || s === '0' || s === 'no' || s === 'off');
}
