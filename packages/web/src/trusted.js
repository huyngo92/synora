'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { YamlRunner, parseYamlText, PRIVATE_FLOW } = require('./runner/YamlRunner');
const { playwright } = require('./playwright');

const providers = new WeakMap();
const MAX_FLOW_BYTES = 1024 * 1024;
const MAX_CONTEXT_BYTES = 512 * 1024;
const SAFE_COMMANDS = new Set([
  'openLink', 'tapOn', 'doubleTapOn', 'inputText', 'pressKey', 'clearText', 'scroll',
  'waitForVisible', 'waitForHidden', 'assertVisible', 'assertNotVisible', 'assertText',
  'assertTitle', 'assertUrl', 'selectOption', 'check', 'uncheck', 'hover', 'wait',
  'waitForLoadState', 'capture', 'api', 'loop',
]);

function deny() { throw new Error('Trusted web provider configuration is invalid or not approved'); }

function realProject(projectDir) {
  if (typeof projectDir !== 'string' || !projectDir) deny();
  try {
    const root = path.resolve(projectDir);
    if (fs.realpathSync(root) !== root || !fs.statSync(root).isDirectory()) deny();
    return root;
  } catch { deny(); }
}

function localFlow(root, relative) {
  if (typeof relative !== 'string' || relative.length > 512 || relative.includes('\\') ||
      !/\.ya?ml$/i.test(relative) || path.isAbsolute(relative) ||
      relative.split('/').some(s => !s || s === '.' || s === '..')) deny();
  const resolved = path.resolve(root, relative);
  const rel = path.relative(root, resolved);
  if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) deny();
  try {
    if (fs.realpathSync(resolved) !== resolved) deny();
    return resolved;
  } catch { deny(); }
}

function pathList(values = []) {
  if (!Array.isArray(values) || values.length > 128 ||
      values.some(v => typeof v !== 'string' || v.length > 160 ||
        !/^[A-Za-z_][A-Za-z0-9_-]*(?:\.(?:[A-Za-z_][A-Za-z0-9_-]*|\d+))*$/.test(v) ||
        v.split('.').some(s => ['__proto__', 'constructor', 'prototype'].includes(s)))) deny();
  if (new Set(values).size !== values.length || values.some((a,i) => values.some((b,j) => i !== j && intersect(a,b)))) deny();
  return Object.freeze([...values]);
}
const intersect = (a, b) => a === b || a.startsWith(b + '.') || b.startsWith(a + '.');

function jsonCopy(value, depth = 0, budget = { nodes: 12000, bytes: MAX_CONTEXT_BYTES }) {
  if (depth > 24 || --budget.nodes < 0) deny();
  if (typeof value === 'string' && (budget.bytes -= Buffer.byteLength(value)) < 0) deny();
  if (value === null || typeof value === 'string' || typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value))) return value;
  if (Array.isArray(value)) {
    if (value.length > 2000) deny();
    return value.map(v => jsonCopy(v, depth + 1, budget));
  }
  if (!value || typeof value !== 'object' ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) deny();
  const result = Object.create(null);
  const entries = Object.entries(Object.getOwnPropertyDescriptors(value));
  if (entries.length > 2000) deny();
  for (const [key, descriptor] of entries) {
    if (['__proto__', 'constructor', 'prototype'].includes(key) || !Object.hasOwn(descriptor, 'value')) deny();
    if ((budget.bytes -= Buffer.byteLength(key)) < 0) deny();
    if (descriptor.enumerable) result[key] = jsonCopy(descriptor.value, depth + 1, budget);
  }
  return result;
}
function boundedCopy(value) {
  const result = jsonCopy(value);
  if (Buffer.byteLength(JSON.stringify(result)) > MAX_CONTEXT_BYTES) deny();
  return result;
}

/** Create a non-serializable, explicitly reviewed, owner-local provider handle.
 *  Neither YAML, CLI, Studio nor MCP can load or create this trusted callback. */
function createWebProvider({ projectDir, flows, beforeFlow, onCapture } = {}) {
  const root = realProject(projectDir);
  if (!Array.isArray(flows) || flows.length < 1 || flows.length > 128 ||
      (beforeFlow !== undefined && typeof beforeFlow !== 'function') ||
      (onCapture !== undefined && typeof onCapture !== 'function')) deny();
  const reviewed = new Map();
  for (const scope of flows) {
    if (!scope || typeof scope !== 'object' || reviewed.has(scope.path) ||
        typeof scope.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(scope.sha256)) deny();
    const file = localFlow(root, scope.path);
    const capturePaths = pathList(scope.capturePaths);
    const inputPaths = pathList(scope.inputPaths);
    if (capturePaths.length && !onCapture) deny();
    if (capturePaths.some(c => inputPaths.some(i => intersect(c, i)))) deny();
    if ([...capturePaths, ...inputPaths].some(v => intersect(v, 'config'))) deny();
    reviewed.set(scope.path, Object.freeze({ file, sha256: scope.sha256, capturePaths, inputPaths }));
  }
  const handle = Object.freeze(Object.create(null));
  providers.set(handle, { root, reviewed, beforeFlow, onCapture });
  return handle;
}

function readReviewedScope(root, relative, scope) {
  // Read once and execute the exact reviewed bytes, not a subsequent file read.
  const file = localFlow(root, relative);
  if (file !== scope.file) deny();
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_FLOW_BYTES) deny();
    const bytes = fs.readFileSync(fd);
    if (bytes.length !== stat.size || crypto.createHash('sha256').update(bytes).digest('hex') !== scope.sha256) deny();
    const parsed = parseYamlText(bytes.toString('utf8'));
    if (!parsed || parsed.frontMatter?.config?.data) deny();
    let total = 0;
    const checkSteps = (steps, depth = 0) => {
      if (!Array.isArray(steps) || depth > 8) deny();
      for (const step of steps) {
        if (++total > 1024 || !step || typeof step !== 'object' || Array.isArray(step)) deny();
        const keys = Object.keys(step);
        if (keys.length !== 1 || !SAFE_COMMANDS.has(keys[0])) deny();
        if (keys[0] === 'loop') checkSteps(step.loop?.steps, depth + 1);
      }
    };
    checkSteps(parsed.steps);
    if (total === 0) deny();
    return parsed;
  } catch { deny(); } finally { if (fd !== undefined) fs.closeSync(fd); }
}

function raceSignal(work, signal) {
  if (signal.aborted) return Promise.reject(new Error('Trusted web run cancelled'));
  let listener;
  const abort = new Promise((_, reject) => {
    listener = () => reject(new Error('Trusted web run cancelled'));
    signal.addEventListener('abort', listener, { once: true });
  });
  return Promise.race([Promise.resolve().then(() => {
    if (signal.aborted) throw new Error('Trusted web run cancelled');
    return work();
  }), abort])
    .finally(() => signal.removeEventListener('abort', listener));
}

/** Execute one reviewed flow. Private values go only to the trusted callback.
 *  Normalized result includes no paths, urls, captured vars, raw errors or evidence. */
async function runTrustedFlow(projectDir, relativeFlowPath, options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) deny();
  const config = providers.get(options.provider);
  if (!config || config.root !== realProject(projectDir)) deny();
  const scope = config.reviewed.get(relativeFlowPath);
  if (!scope) deny();
  const parsed = readReviewedScope(config.root, relativeFlowPath, scope);

  const timeout = options.timeout ?? 30000;
  const totalTimeout = options.totalTimeout ?? 120000;
  if (!Number.isInteger(timeout) || timeout < 100 || timeout > 120000 ||
      !Number.isInteger(totalTimeout) || totalTimeout < timeout || totalTimeout > 600000 ||
      (options.signal !== undefined && !(options.signal instanceof AbortSignal))) deny();
  // Refuse ambient debug modes instead of mutating shared process environment.
  // Playwright/Node logging could otherwise publish private resolved commands.
  if (['DEBUG','PWDEBUG','NODE_DEBUG','NODE_DEBUG_NATIVE'].some(key =>
    process.env[key] && process.env[key] !== '0')) deny();
  const browserName = options.browser ?? 'chromium';
  if (!['chromium', 'firefox', 'webkit'].includes(browserName)) deny();
  const input = boundedCopy(options.initialVars ?? {});
  if (!input || Array.isArray(input) || typeof input !== 'object' ||
      Object.keys(input).some(key => !scope.inputPaths.includes(key))) deny();
  // All caller inputs are flat approved paths. Never fall back to process.env.
  const signal = AbortSignal.any([AbortSignal.timeout(totalTimeout), ...(options.signal ? [options.signal] : [])]);
  const started = Date.now();
  const runner = new YamlRunner({
    timeout, initialVars: input,
    [PRIVATE_FLOW]: { parsed, capturePaths: scope.capturePaths, signal },
  });
  let browser, context, captures, category = 'driver';
  const result = (status, failureCategory) => ({
    status, durationMs: Date.now() - started,
    steps: runner.stepResults.map(({index,cmd,status,durationMs}) => ({index,cmd,status,durationMs})),
    ...(failureCategory ? { failureCategory } : {}),
  });
  const closeContext = () => { if (context) void context.close().catch(() => {}); };
  signal.addEventListener('abort', closeContext, { once: true });
  try {
    if (signal.aborted) return result('aborted','cancelled');
    browser = await playwright()[browserName].launch({ headless: true, timeout });
    if (signal.aborted) return result('aborted','cancelled');
    context = await browser.newContext({ ignoreHTTPSErrors: false, acceptDownloads: false });
    if (signal.aborted) return result('aborted','cancelled');
    const page = await context.newPage();
    page.setDefaultTimeout(timeout);
    page.setDefaultNavigationTimeout(timeout);
    if (config.beforeFlow) {
      category = 'provider';
      await raceSignal(() => config.beforeFlow({ flowPath: relativeFlowPath, page, context, signal }), signal);
    }
    category = 'execution';
    captures = await raceSignal(() => runner.run(scope.file, page, context), signal);
    category = 'capture';
    captures = boundedCopy(captures);
    category = 'driver';
    await context.close(); context = undefined;
    await browser.close(); browser = undefined;
    if (signal.aborted) return result('aborted','cancelled');
    if (scope.capturePaths.length) {
      category = 'provider';
      await raceSignal(() => config.onCapture({ flowPath: relativeFlowPath, values: captures, signal }), signal);
    }
    return result('passed');
  } catch {
    return signal.aborted ? result('aborted','cancelled') : result('failed',category);
  } finally {
    signal.removeEventListener('abort', closeContext);
    await context?.close().catch(() => {});
    await browser?.close().catch(() => {});
    captures = undefined;
  }
}
module.exports = { createWebProvider, runTrustedFlow };
