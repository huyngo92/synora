/**
 * synora-suite-meta.js — thẻ môi trường + trạng thái active/inactive của suite,
 * lưu ngay trong file suite YAML (DB suites/*.yml, Web flows/suites/*.yaml, Synora Runner scenarios/*.yml).
 *
 *   env: [dev, uat]     # thẻ môi trường (lọc trên dashboard)
 *   active: false       # suite tạm tắt (không có dòng = đang dùng)
 *   owner: qa.owner  # người chịu trách nhiệm maintain (nhiều người: [a.b, c.d])
 *
 * Hai dòng nằm ở cấp gốc, trước các khối scripts:/groups:/steps:. Các parser hiện có
 * (DB runner, synora-test, js-yaml) bỏ qua khoá lạ ở cấp gốc nên không ảnh hưởng lúc chạy.
 * Ghi file theo dòng (không dump lại YAML) để giữ nguyên comment và thứ tự.
 */
'use strict';

const ENV_RE = /(?:^|[^a-z0-9])(dev\d*|sit\d*|uat\d*|stg|staging|preprod|pre-prod|prod|pilot)(?=[^a-z0-9]|$)/g;

/** Đoán môi trường từ tên file / tên suite (VD "sample_data_uat" → ["uat"]). */
function inferEnv(...texts) {
  const out = new Set();
  for (const t of texts) {
    const s = String(t || '').toLowerCase();
    let m;
    ENV_RE.lastIndex = 0;
    while ((m = ENV_RE.exec(s))) out.add(m[1] === 'pre-prod' ? 'preprod' : m[1]);
  }
  return [...out];
}

function cleanEnv(list) {
  const out = [];
  for (const x of Array.isArray(list) ? list : String(list || '').split(',')) {
    const v = String(x).trim().toLowerCase().replace(/^['"]|['"]$/g, '').replace(/[^a-z0-9_.-]/g, '');
    if (v && !out.includes(v)) out.push(v);
  }
  return out;
}

/** Chuẩn hoá danh sách owner: "a.b, c.d" | "[a.b, c.d]" | string[] → ["a.b","c.d"] (giữ hoa/thường). */
function cleanOwner(list) {
  const src = Array.isArray(list) ? list : String(list || '').replace(/^\s*\[|\]\s*$/g, '').split(',');
  const out = [];
  for (const x of src) {
    const v = String(x).trim().replace(/^['"]|['"]$/g, '').trim().replace(/[\r\n#\[\]]/g, '');
    if (v && !out.some((o) => o.toLowerCase() === v.toLowerCase())) out.push(v);
  }
  return out;
}

/** Đọc env/active/owner ở cấp gốc của text YAML. */
function readMeta(text) {
  let env = null;
  let active = true;
  let owner = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, '');
    let m = /^env\s*:\s*(.*)$/.exec(line);
    if (m) {
      const v = m[1].trim();
      env = cleanEnv(v.replace(/^\[|\]$/g, ''));
      continue;
    }
    m = /^owner\s*:\s*(.*)$/.exec(line);
    if (m) { owner = cleanOwner(m[1]); continue; }
    m = /^active\s*:\s*(\S+)/.exec(line);
    if (m) active = !/^(false|no|off|0)$/i.test(m[1].replace(/^['"]|['"]$/g, ''));
  }
  return { env, active, owner };
}

/** Meta để trả cho UI: env khai báo, nếu không có thì đoán từ tên. */
function suiteMeta(text, ...nameHints) {
  const m = readMeta(text);
  if (m.env && m.env.length) return { env: m.env, envInferred: false, active: m.active, owner: m.owner };
  return { env: inferEnv(...nameHints), envInferred: true, active: m.active, owner: m.owner };
}

/** Ghi env/active/owner vào text YAML. patch.env / patch.owner: string[] (rỗng = xoá dòng), patch.active: boolean. */
function writeMeta(text, patch) {
  const nl = /\r\n/.test(text) ? '\r\n' : '\n';
  let lines = String(text).split(/\r?\n/);
  const upsert = (key, value) => {
    const re = new RegExp(`^${key}\\s*:`);
    const idx = lines.findIndex((l) => re.test(l));
    if (value === null) { if (idx >= 0) lines.splice(idx, 1); return; }
    const row = `${key}: ${value}`;
    if (idx >= 0) { lines[idx] = row; return; }
    // chèn sau dòng name:/description: ở cấp gốc, không có thì sau comment đầu file
    let at = -1;
    for (let i = 0; i < lines.length; i++) {
      if (/^(name|description|env|active|owner)\s*:/.test(lines[i])) at = i;
      else if (/^(scripts|steps|groups|config|data|vars|tools)\s*:/.test(lines[i])) break;
    }
    if (at < 0) { at = 0; while (at < lines.length && /^\s*(#.*)?$/.test(lines[at])) at++; at -= 1; }
    lines.splice(at + 1, 0, row);
  };
  if (patch.env !== undefined) {
    const env = cleanEnv(patch.env);
    upsert('env', env.length ? `[${env.join(', ')}]` : null);
  }
  if (patch.active !== undefined) upsert('active', patch.active ? null : 'false');
  if (patch.owner !== undefined) {
    const owner = cleanOwner(patch.owner);
    upsert('owner', !owner.length ? null : owner.length === 1 ? owner[0] : `[${owner.join(', ')}]`);
  }
  lines = lines.join(nl);
  return lines;
}

module.exports = { inferEnv, readMeta, suiteMeta, writeMeta, cleanEnv, cleanOwner };
