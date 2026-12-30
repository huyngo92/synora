'use strict';

// This acceptance test requires real Bruno and Chromium. No external target,
// device, database driver or real account is used.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { discoverCollections, runCollection } = require('@synora-test/api');
const { createWebProvider, runTrustedFlow } = require('@synora-test/web');
const { planTrustedSuite, runTrustedSuite } = require('@synora-test/db');
const { providerScenarioDigest, buildProviderPlan, runWithProviders, renderProviderReport, providerAllureCases } = require('@synora-test/master');

const apiMarker = 'SYNTHETIC_API_PRIVATE_q7';
const webMarker = 'SYNTHETIC_WEB_PRIVATE_k9';
const dbMarker = 'SYNTHETIC_DB_PRIVATE_z3';
const unusedMarker = 'SYNTHETIC_UNMAPPED_p2';
const safe = value => {
  for (const marker of [apiMarker, webMarker, dbMarker, unusedMarker])
    assert.equal(JSON.stringify(value).includes(marker), false, 'private value reached report');
};
const adapter = (tool, execute) => ({ version: 1, tool, execute });
async function fixture(t, failure) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'synora-integration-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push({ url: req.url, token: req.headers['x-fixture'] });
    if (req.url === '/page') {
      res.setHeader('Content-Type', 'text/html');
      res.end('<!doctype html><title>Fixture</title><main>Fixture ready</main>');
    } else {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api') {
        res.statusCode = failure === 'api' ? 503 : 200;
        res.end(JSON.stringify({ token: apiMarker, ignored: unusedMarker }));
      } else if (req.url === '/web') {
        res.statusCode = req.headers['x-fixture'] === apiMarker ? 200 : 403;
        res.end(JSON.stringify({ id: webMarker, ignored: unusedMarker }));
      } else { res.statusCode = 404; res.end('{}'); }
    }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(async () => { server.closeAllConnections(); await new Promise(r => server.close(r)); });
  const baseUrl = 'http://127.0.0.1:' + server.address().port;
  const apiRoot = path.join(root, 'api'), webRoot = path.join(root, 'web'), dbRoot = path.join(root, 'db');
  const put = (dir, rel, value) => {
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  };
  put(apiRoot, 'automation/fixture/bruno.json', { name: 'Fixture', version: '1', type: 'collection', ignore: ['.git','node_modules'] });
  put(apiRoot, 'automation/fixture/requests/item.bru', [
    'meta {', '  name: Fixture', '  type: http', '  seq: 1', '}',
    'get {', '  url: ' + baseUrl + '/api', '  body: none', '  auth: none', '}',
    'assert {', '  res.status: eq 200', '}', ''
  ].join('\n'));
  const flow = [
    'appId: browser', 'name: Fixture', '---',
    '- openLink: "${baseUrl}/page"',
    '- api:',
    '    method: GET',
    '    url: "${baseUrl}/web"',
    '    headers:',
    '      X-Fixture: "${token}"',
    '    assert:',
    '      status: 200',
    '    capture:',
    '      selected.id: body.id',
    '      selected.ignored: body.ignored',
    '- assertVisible: Fixture ready', ''
  ].join('\n');
  const flowPath = 'flows/fixture.yml';
  put(webRoot, flowPath, flow);
  // Fixture source is generated here and reviewed for this test only.
  const webScope = { path: flowPath, sha256: crypto.createHash('sha256').update(flow).digest('hex'), inputPaths: ['baseUrl', 'token'], capturePaths: ['selected.id'] };
  put(dbRoot, 'synora.db.json', { connections: { fixture: { driver: 'postgres', allowWrite: true, env: {} } }, defaultConnection: 'fixture' });
  put(dbRoot, 'scripts/seed.sql', 'SELECT $1 AS id; INSERT INTO fixture (id) VALUES ($1); SELECT $1 AS id;');
  put(dbRoot, 'scripts/seed.data.json', [{ id: webMarker }]);
  put(dbRoot, 'suites/fixture.yml', 'env: [test]\nscripts:\n  - path: scripts/seed.sql\n    binding: {mode: positional, order: [id]}\n');
  const dbSelection = { environment: 'test', scriptIds: ['seed.sql'], writeScripts: ['seed.sql'], datasets: { 'seed.sql': [{ id: webMarker }] }, assertions: { 'seed.sql': [0, 1, 1] } };
  const dbApproval = await planTrustedSuite(dbRoot, 'fixture.yml', dbSelection);
  const collection = discoverCollections(apiRoot)[0];
  assert.ok(collection.id);
  const events = [], reports = [], observed = [], callbacks = { api: 0, web: 0, db: 0, finish: 0 };
  const scenario = {
    name: 'Synthetic fixture integration',
    steps: [
      { id: 'api', tool: 'api', provider: 'readFixture', timeout: 90 },
      { id: 'web', tool: 'web', provider: 'browseFixture', with: { token: '${vars.apiToken}' }, timeout: 60 },
      { id: 'db', tool: 'database', provider: 'seedFixture', with: { id: '${vars.webId}' } },
      { id: 'finish', tool: 'shell', provider: 'verifyFixture', with: { value: '${vars.dbValue}' } }
    ]
  };
  const review = {
    version: 1, project: root, scenarioSha256: providerScenarioDigest(scenario), steps: {
      api: { provider: 'readFixture', tool: 'api', captures: { apiToken: 'body.token' } },
      web: { provider: 'browseFixture', tool: 'web', captures: { webId: 'selected.id' } },
      db: { provider: 'seedFixture', tool: 'database', captures: { dbValue: 'row.value' } },
      finish: { provider: 'verifyFixture', tool: 'shell' }
    }
  };
  const providers = {
    readFixture: adapter('api', async ({ signal }) => {
      let captured;
      const out = await runCollection({ project: apiRoot, collectionId: collection.id, environment: '' }, {
        signal, brunoExecutable: process.env.SYNORA_TEST_BRUNO || 'bru', timeoutMs: 60000,
        responseProvider: { version: 1, requestPaths: ['requests/item.bru'], capture(event) { callbacks.api++; captured = event.body; } },
        reportAdapter: { version: 1, report(summary) { reports.push(summary); } }
      });
      reports.push(out);
      return out.pass && captured ? { pass: true, capture: { body: captured } } : { pass: false };
    }),
    browseFixture: adapter('web', async ({ inputs, signal }) => {
      observed.push(inputs.token === apiMarker ? 'api→web' : 'unexpected-api-token');
      let captured;
      const provider = createWebProvider({ projectDir: webRoot, flows: [webScope], onCapture({ values }) {
        callbacks.web++; captured = values['selected.id'];
        assert.equal(Object.hasOwn(values, 'selected.ignored'), false);
      } });
      const outcome = await runTrustedFlow(webRoot, flowPath, {
        provider, signal, initialVars: { baseUrl, token: inputs.token }, totalTimeout: 45000
      });
      reports.push(outcome);
      return outcome.status === 'passed' && captured ? { pass: true, capture: { selected: { id: captured } } } : { pass: false };
    }),
    seedFixture: adapter('database', async ({ inputs, signal }) => {
      observed.push(inputs.id === webMarker ? 'web→db' : 'unexpected-web-id');
      let n = 0, captured;
      const results = await runTrustedSuite(dbRoot, 'fixture.yml', {
        ...dbSelection, approval: dbApproval, datasets: { 'seed.sql': [{ id: inputs.id }] }, signal,
        connect: async (definition, { alias }) => {
          assert.equal(alias, 'fixture'); assert.equal(definition.allowWrite, true);
          observed.push('connect');
          return {
            execute: async (sql, binds) => {
              assert.deepEqual(binds, [webMarker]);
              n++; observed.push('execute-' + n);
              if (/^INSERT/.test(sql)) return { affected: failure === 'db' ? 0 : 1, rows: [] };
              return { rows: n === 1 ? [] : [{ value: dbMarker, ignored: unusedMarker }] };
            },
            commit: async () => observed.push('commit'),
            rollback: async () => observed.push('rollback'),
            close: async () => observed.push('close')
          };
        },
        onRawResult({ scriptId, steps }) {
          assert.equal(scriptId, 'seed.sql'); assert.equal(observed.at(-1), 'close');
          callbacks.db++; captured = steps[2].rows[0];
        }
      });
      reports.push(results);
      return results.every(r => r.status === 'PASS') && captured ? { pass: true, capture: { row: captured } } : { pass: false };
    }),
    verifyFixture: adapter('shell', ({ inputs }) => {
      callbacks.finish++;
      observed.push(inputs.value === dbMarker ? 'db→finish' : 'unexpected-db-value');
      return { pass: inputs.value === dbMarker };
    })
  };
  const opts = { project: root, scenario, review, providers, onEvent: event => events.push(event) };
  safe(buildProviderPlan(opts));
  const outcome = await runWithProviders(opts);
  safe([outcome, reports, events, renderProviderReport(outcome), providerAllureCases(outcome)]);
  assert.deepEqual(outcome.context, { vars: {}, steps: {} });
  for (const dir of [apiRoot, webRoot, dbRoot]) assert.equal(fs.existsSync(path.join(dir, 'test-results')), false);
  assert.deepEqual(fs.readdirSync(root).sort(), ['api','db','web']);
  return { outcome, observed, callbacks, requests, reports };
}

test('real Bruno and Chromium → approved Master context → reviewed fake transactional DB → local callback', { timeout: 120000 }, async t => {
  const bruno = spawnSync(process.env.SYNORA_TEST_BRUNO || 'bru', ['--version'], { timeout: 15000 });
  assert.equal(bruno.status, 0, 'Install Bruno CLI 3.x or set SYNORA_TEST_BRUNO to its executable');
  const result = await fixture(t);
  assert.equal(result.outcome.state, 'pass', JSON.stringify(result.outcome));
  assert.deepEqual(result.outcome.steps.map(s => s.status), ['pass','pass','pass','pass']);
  assert.deepEqual(result.callbacks, { api: 1, web: 1, db: 1, finish: 1 });
  assert.deepEqual(result.observed, ['api→web','web→db','connect','execute-1','execute-2','execute-3','commit','close','db→finish']);
  assert.equal(result.requests.filter(r => r.url === '/api').length, 1);
  assert.equal(result.requests.filter(r => r.url === '/page').length, 1);
  assert.equal(result.requests.filter(r => r.url === '/web' && r.token === apiMarker).length, 1);
});

test('failed real API assertion emits no raw capture and never launches Web or DB', { timeout: 120000 }, async t => {
  const result = await fixture(t, 'api');
  assert.equal(result.outcome.state, 'fail');
  assert.deepEqual(result.outcome.steps.map(s => s.status), ['fail','skip','skip','skip']);
  assert.deepEqual(result.callbacks, { api: 0, web: 0, db: 0, finish: 0 });
  assert.deepEqual(result.observed, []);
  assert.deepEqual(result.requests.map(r => r.url), ['/api']);
});

test('fake DB assertion failure rolls back, emits no raw result and stops cleanup callback', { timeout: 120000 }, async t => {
  const result = await fixture(t, 'db');
  assert.equal(result.outcome.state, 'fail');
  assert.deepEqual(result.outcome.steps.map(s => s.status), ['pass','pass','fail','skip']);
  assert.deepEqual(result.callbacks, { api: 1, web: 1, db: 0, finish: 0 });
  assert.deepEqual(result.observed, ['api→web','web→db','connect','execute-1','execute-2','rollback','close']);
});
