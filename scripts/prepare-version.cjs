#!/usr/bin/env node
'use strict';

// Deliberately no registry, Git, lockfile, build, or publish operations.
const fs = require('node:fs');
const path = require('node:path');

const PACKAGES = ['core', 'studio', 'api', 'web', 'db', 'mobile', 'master', 'mcp'];
const NAMES = new Set(PACKAGES.map(name => '@synora-test/' + name));
const SECTIONS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];
const MANIFESTS = ['package.json', ...PACKAGES.map(name => 'packages/' + name + '/package.json')];
const MARKERS = [
  {
    file: 'packages/master/src/server.ts',
    pattern: /(\bapp\.get\(\s*['"]\/health['"]\s*,[\s\S]{0,160}?\bres\.json\(\s*\{\s*ok\s*:\s*true\s*,\s*version\s*:\s*)(['"])([^'"\r\n]+)\2(?=\s*\})/g,
  },
  {
    file: 'packages/mcp/src/server.js',
    pattern: /(\bnew\s+Server\(\s*\{\s*name\s*:\s*['"]synora-mcp['"]\s*,\s*version\s*:\s*)(['"])([^'"\r\n]+)\2(?=\s*\})/g,
  },
];

function stable(version) {
  return typeof version === 'string' && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version);
}
function compare(a, b) {
  const lhs = a.split('.').map(BigInt), rhs = b.split('.').map(BigInt);
  for (let i = 0; i < 3; i++) {
    if (lhs[i] !== rhs[i]) return lhs[i] > rhs[i] ? 1 : -1;
  }
  return 0;
}
function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Never print source bytes, parsed arbitrary fields, or filesystem error strings.
function snapshot(root, file, io = fs) {
  const absolute = path.resolve(root, file);
  try {
    const info = io.lstatSync(absolute);
    if (!info.isFile() || info.nlink !== 1 || io.realpathSync(absolute) !== absolute) throw Error();
    return { file, absolute, bytes: io.readFileSync(absolute), mode: info.mode & 0o777 };
  } catch {
    throw Error('Missing or unsafe release input: ' + file);
  }
}
function readManifest(record) {
  try {
    const value = JSON.parse(record.bytes.toString('utf8'));
    if (!object(value)) throw Error();
    return value;
  } catch {
    throw Error('Invalid manifest: ' + record.file);
  }
}
function checkNames(root) {
  let names;
  try {
    const packageRoot = path.join(root, 'packages');
    if (fs.realpathSync(packageRoot) !== packageRoot) throw Error();
    names = fs.readdirSync(packageRoot, { withFileTypes: true })
      .filter(entry => entry.isDirectory() || entry.isSymbolicLink())
      .map(entry => entry.name).sort();
  } catch { throw Error('Missing or unsafe packages directory'); }
  if (JSON.stringify(names) !== JSON.stringify([...PACKAGES].sort())) {
    throw Error('Unexpected workspace package set');
  }
}
function buildPlan(root, target) {
  if (!stable(target)) throw Error('Target must be a stable SemVer version (major.minor.patch)');
  root = fs.realpathSync(root);
  checkNames(root);
  const records = MANIFESTS.map(file => snapshot(root, file));
  const values = records.map(readManifest);
  const current = values[0].version;
  if (!stable(current)) throw Error('Invalid existing shared release version');
  if (compare(target, current) <= 0) throw Error('Target version must be greater than the current version');
  for (let i = 0; i < records.length; i++) {
    const value = values[i], file = records[i].file;
    const expected = i === 0 ? 'synora-workspace' : '@synora-test/' + PACKAGES[i - 1];
    if (value.name !== expected || (i === 0 ? value.private !== true : value.private === true)) {
      throw Error('Unexpected manifest identity: ' + file);
    }
    if (value.version !== current) throw Error('Mixed workspace versions: ' + file);
    for (const section of SECTIONS) {
      if (value[section] === undefined) continue;
      if (!object(value[section])) throw Error('Invalid dependency section: ' + file);
      for (const [name, pin] of Object.entries(value[section])) {
        if (!name.startsWith('@synora-test/')) continue;
        if (!NAMES.has(name) || pin !== current) throw Error('Invalid internal release pin: ' + file);
        value[section][name] = target;
      }
    }
    value.version = target;
    records[i].replacement = Buffer.from(JSON.stringify(value, null, 2) + '\n');
  }
  for (const { file, pattern } of MARKERS) {
    const record = snapshot(root, file);
    const source = record.bytes.toString('utf8');
    const matches = [...source.matchAll(pattern)];
    if (matches.length !== 1 || matches[0][3] !== current) {
      throw Error('Missing or inconsistent runtime version marker: ' + file);
    }
    record.replacement = Buffer.from(source.replace(pattern, (_, prefix, quote) => prefix + quote + target + quote));
    records.push(record);
  }
  return { root, current, target, records };
}
function unchanged(root, record, bytes, io) {
  try {
    const current = snapshot(root, record.file, io);
    return current.mode === record.mode && current.bytes.equals(bytes);
  } catch { return false; }
}

// Stage both new bytes and original bytes before replacing any file. Atomic rename
// on the same volume limits a failed write to a known set of already replaced files.
function applyPlan(plan, io = fs) {
  const staged = [], replaced = [], retained = [];
  let succeeded = false;
  let phase = 'preflight';
  try {
    for (const record of plan.records) {
      if (!unchanged(plan.root, record, record.bytes, io)) throw Error();
    }
    phase = 'staging';
    for (const record of plan.records) {
      const dir = io.mkdtempSync(path.join(path.dirname(record.absolute), '.synora-version-'));
      const entry = { record, dir, next: path.join(dir, 'next'), backup: path.join(dir, 'original') };
      staged.push(entry);
      io.chmodSync(dir, 0o700);
      io.writeFileSync(entry.next, record.replacement, { flag: 'wx', mode: 0o600 });
      io.writeFileSync(entry.backup, record.bytes, { flag: 'wx', mode: 0o600 });
      io.chmodSync(entry.next, record.mode);
      io.chmodSync(entry.backup, record.mode);
    }
    phase = 'replacing';
    for (const entry of staged) {
      if (!unchanged(plan.root, entry.record, entry.record.bytes, io)) throw Error();
      io.renameSync(entry.next, entry.record.absolute);
      replaced.push(entry);
    }
    succeeded = true;
  } catch {
    // Never overwrite an intervening change. Keep its original snapshot in the
    // private recovery directory instead, and clearly identify retained backups.
    for (const entry of replaced.slice().reverse()) {
      try {
        if (!unchanged(plan.root, entry.record, entry.record.replacement, io)) throw Error();
        io.renameSync(entry.backup, entry.record.absolute);
      } catch {
        retained.push(path.relative(plan.root, entry.dir) + '/original');
      }
    }
  } finally {
    for (const entry of staged) {
      const backup = path.relative(plan.root, entry.dir) + '/original';
      if (retained.includes(backup)) continue;
      try { io.rmSync(entry.dir, { recursive: true, force: true }); }
      catch { retained.push(path.relative(plan.root, entry.dir)); }
    }
  }
  if (!succeeded) {
    const status = retained.length
      ? ' Recovery files retained (do not delete until reviewed): ' + retained.join(', ')
      : ' All script-applied replacements rolled back.';
    throw Error('Version preparation failed during ' + phase + '.' + status);
  }
  return { retained };
}

function usage() {
  return 'Usage: npm run release:version -- <major.minor.patch> [--apply]\nDefault is read-only dry-run. Lockfile regeneration is a separate step.';
}
function main(args) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) { console.log(usage()); return; }
  const apply = args.includes('--apply'), targets = args.filter(arg => arg !== '--apply');
  if (targets.length !== 1 || args.length !== 1 + Number(apply)) throw Error(usage());
  const plan = buildPlan(path.resolve(__dirname, '..'), targets[0]);
  if (apply) {
    const { retained } = applyPlan(plan);
    console.log('Prepared version ' + plan.current + ' → ' + plan.target + ' in ' + plan.records.length + ' files.');
    if (retained.length) console.log('Temporary review files retained: ' + retained.join(', '));
  } else {
    console.log('Dry-run: ' + plan.current + ' → ' + plan.target + ' (' + plan.records.length + ' files; no writes).');
  }
  for (const record of plan.records) console.log('  ' + record.file);
  console.log('Lockfile unchanged. Next: npm install --package-lock-only --ignore-scripts --no-audit --no-fund');
}
if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { buildPlan, applyPlan };
