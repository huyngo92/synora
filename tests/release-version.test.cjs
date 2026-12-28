'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildPlan, applyPlan } = require('../scripts/prepare-version.cjs');

const packages = ['core', 'studio', 'api', 'web', 'db', 'mobile', 'master', 'mcp'];
const version = '1.0.0';
function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'synora-version-test-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (name, bytes) => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof bytes === 'string' ? bytes : JSON.stringify(bytes, null, 2) + '\n');
  };
  const read = name => fs.readFileSync(path.join(root, name), 'utf8');
  const json = name => JSON.parse(read(name));
  put('package.json', { name: 'synora-workspace', private: true, version, workspaces: ['packages/*'] });
  for (const n of packages) {
    put('packages/' + n + '/package.json', {
      name: '@synora-test/' + n, version,
      ...(n !== 'core' ? {
        dependencies: { '@synora-test/core': version, unrelated: '2.0.0' },
        devDependencies: { '@synora-test/core': version },
        peerDependencies: { '@synora-test/core': version },
        optionalDependencies: { '@synora-test/core': version },
      } : {}),
    });
  }
  put('packages/master/src/server.ts', "app.get('/health', (_req, res) => { res.json({ ok: true, version: '1.0.0' }); });\n");
  put('packages/mcp/src/server.js', "  const server = new Server({name:'synora-mcp',version:'1.0.0'},{capabilities:{tools:{}}});\n");
  put('package-lock.json', { version });
  const files = ['package.json', ...packages.map(n => 'packages/' + n + '/package.json'), 'packages/master/src/server.ts', 'packages/mcp/src/server.js', 'package-lock.json'];
  const snapshot = () => files.map(n => [n, read(n)]);
  return { root, put, read, json, snapshot };
}
function rewrite(f, file, fn) {
  const v = f.json(file); fn(v); f.put(file, v);
}

test('dry-run validates every manifest and marker without mutating anything', t => {
  const f = fixture(t), before = f.snapshot();
  const plan = buildPlan(f.root, '1.0.1');
  assert.equal(plan.current, version);
  assert.equal(plan.target, '1.0.1');
  assert.equal(plan.records.length, 11);
  assert.deepEqual(f.snapshot(), before);
});
test('apply updates only release versions and internal pins and leaves lockfile untouched', t => {
  const f = fixture(t);
  const lock = f.read('package-lock.json');
  const mode = fs.statSync(path.join(f.root, 'package.json')).mode & 0o777;
  assert.deepEqual(applyPlan(buildPlan(f.root, '1.0.1')).retained, []);
  assert.equal(f.json('package.json').version, '1.0.1');
  assert.equal(fs.statSync(path.join(f.root, 'package.json')).mode & 0o777, mode);
  for (const n of packages) {
    const p = f.json('packages/' + n + '/package.json');
    assert.equal(p.version, '1.0.1');
    for (const section of ['dependencies','devDependencies','peerDependencies','optionalDependencies']) {
      for (const [name,pin] of Object.entries(p[section] || {})) {
        assert.equal(pin, name.startsWith('@synora-test/') ? '1.0.1' : '2.0.0');
      }
    }
  }
  assert.match(f.read('packages/master/src/server.ts'), /version: '1\.0\.1'/);
  assert.match(f.read('packages/mcp/src/server.js'), /version:'1\.0\.1'/);
  assert.equal(f.read('package-lock.json'), lock);
});
test('stable numeric comparison rejects invalid, identical, or lower versions', t => {
  const f = fixture(t), before = f.snapshot();
  for (const version of ['1.0.0','0.99.99','1.0.1-rc.1','01.0.1','not-a-version']) {
    assert.throws(() => buildPlan(f.root, version), /Target/);
  }
  assert.equal(buildPlan(f.root, '1.10.0').target, '1.10.0');
  assert.deepEqual(f.snapshot(), before);
});
test('missing manifest prevents planning', t => {
  const f = fixture(t);
  fs.unlinkSync(path.join(f.root, 'packages/api/package.json'));
  assert.throws(() => buildPlan(f.root, '1.0.1'), /Missing or unsafe release input: packages\/api\/package.json/);
});
test('mixed package versions and mixed or incorrect dependency pins fail closed', t => {
  const f = fixture(t);
  rewrite(f,'packages/api/package.json',p=>p.version='1.0.1');
  assert.throws(() => buildPlan(f.root,'1.0.2'), /Mixed workspace versions/);
  rewrite(f,'packages/api/package.json',p=>{p.version=version;p.dependencies['@synora-test/core']='^1.0.0'});
  assert.throws(() => buildPlan(f.root,'1.0.1'), /Invalid internal release pin/);
  rewrite(f,'packages/api/package.json',p=>{p.dependencies['@synora-test/core']=version;p.dependencies['@synora-test/unknown']=version});
  assert.throws(() => buildPlan(f.root,'1.0.1'), /Invalid internal release pin/);
});
test('runtime marker mismatch or duplicate marker is rejected', t => {
  const f = fixture(t), file = 'packages/mcp/src/server.js', original = f.read(file);
  f.put(file, original.replace('1.0.0','1.0.1'));
  assert.throws(() => buildPlan(f.root,'1.0.2'), /runtime version marker/);
  f.put(file, original + original);
  assert.throws(() => buildPlan(f.root,'1.0.1'), /runtime version marker/);
});
test('invalid manifest and invalid pin errors do not expose actual values or source bytes', t => {
  const f = fixture(t), secret = 'fixture-private-data-that-must-not-be-printed';
  rewrite(f,'packages/api/package.json',p=>p.dependencies['@synora-test/core']=secret);
  assert.throws(()=>buildPlan(f.root,'1.0.1'), e=>/Invalid internal release pin/.test(e.message)&&!e.message.includes(secret));
  f.put('packages/api/package.json','invalid JSON ' + secret);
  assert.throws(()=>buildPlan(f.root,'1.0.1'), e=>/Invalid manifest/.test(e.message)&&!e.message.includes(secret));
  assert.throws(()=>buildPlan(f.root,secret), e=>/Target/.test(e.message)&&!e.message.includes(secret));
});
test('symlink manifest is rejected', t => {
  const f = fixture(t), file = path.join(f.root,'packages/api/package.json');
  fs.renameSync(file,file+'.copy');
  fs.symlinkSync(file+'.copy',file);
  assert.throws(()=>buildPlan(f.root,'1.0.1'),/unsafe release input/);
});
test('staging failure leaves all original files unchanged', t => {
  const f = fixture(t), plan = buildPlan(f.root,'1.0.1'), before = f.snapshot();
  let count = 0;
  const io = { ...fs, writeFileSync(...args) {
    if (++count === 3) throw Error('synthetic private error');
    return fs.writeFileSync(...args);
  } };
  assert.throws(()=>applyPlan(plan,io), e=>/failed during staging/.test(e.message)&&!e.message.includes('synthetic private error'));
  assert.deepEqual(f.snapshot(),before);
  assert.equal(fs.readdirSync(f.root).some(n=>n.startsWith('.synora-version-')),false);
});
test('rename failure rolls back every already replaced file', t => {
  const f = fixture(t), plan = buildPlan(f.root,'1.0.1'), before = f.snapshot();
  let count = 0;
  const io = { ...fs, renameSync(from,to) {
    if (path.basename(from) === 'next' && ++count === 5) throw Error('synthetic error');
    fs.renameSync(from,to);
  } };
  assert.throws(()=>applyPlan(plan,io), /All script-applied replacements rolled back/);
  assert.deepEqual(f.snapshot(),before);
});
test('a post-plan concurrent change is preserved without any writes', t => {
  const f = fixture(t), plan = buildPlan(f.root,'1.0.1');
  rewrite(f,'packages/api/package.json',p=>p.description='concurrent edit');
  const before = f.snapshot();
  assert.throws(()=>applyPlan(plan), /failed during preflight/);
  assert.deepEqual(f.snapshot(),before);
});
