"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.terminalWeb = void 0;
exports.htmlWebSteps = htmlWebSteps;
exports.webAllureCases = webAllureCases;
exports.exportWebAllure = exportWebAllure;
exports.regenerateWebAllure = regenerateWebAllure;
const node_fs_1 = __importDefault(require("node:fs"));
const node_crypto_1 = require("node:crypto");
const node_path_1 = __importDefault(require("node:path"));
const synora_allure_1 = require("@synora-test/core/allure");
const {mediaRecords}=require("../runner/media");
function safeLabel(v) { return typeof v === 'string' && v.length <= 100 && /^[\p{L}\p{N}][\p{L}\p{N} .,&()_-]*$/u.test(v) && !/[0-9]{4,}|PRIVATE|SECRET|PASSWORD|TOKEN|CREDENTIAL|SENTINEL|OTP|BEARER|AUTHORIZATION/i.test(v) ? v : undefined; }
function source(root, rel) { if (typeof rel !== 'string' || !/^flows\/[A-Za-z0-9_./ -]+\.ya?ml$/i.test(rel))
    return; const base = node_path_1.default.resolve(root, 'flows'), f = node_path_1.default.resolve(root, rel); if (!f.startsWith(base + node_path_1.default.sep))
    return; try {
    const st = node_fs_1.default.lstatSync(f);
    if (!st.isFile() || st.nlink !== 1 || st.size > 1024 * 1024 || !node_fs_1.default.realpathSync(f).startsWith(node_fs_1.default.realpathSync(base) + node_path_1.default.sep))
        return;
    return node_fs_1.default.readFileSync(f, 'utf8');
}
catch {
    return;
} }
function title(text) { return text && safeLabel(/^name:\s*(.*?)\s*$/m.exec(text)?.[1]?.replace(/^['"]|['"]$/g, '')); }
const validRun = (id) => /^[a-z0-9]{1,40}$/.test(id);
const terminalWeb = (run) => run.status === 'done' || run.status === 'error';
exports.terminalWeb = terminalWeb;
const safeEnv = (v) => typeof v === 'string' && /^(dev|sit|uat|uat2|fat|staging|test|synthetic|qa|sandbox|local|preprod|prod|production)$/i.test(v) ? v.toLowerCase() : undefined;
const finite = (n) => typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : undefined;
const commandNames = new Set(['openLink','doubleTapOn','waitForHidden','assertScreenshot','setInputFiles','wait','waitForLoadState','tapOn', 'click', 'doubleClick', 'inputText', 'typeText', 'fill', 'clearText', 'pressKey', 'press', 'navigateTo', 'goto', 'openUrl', 'launchApp', 'reload', 'back', 'waitFor', 'waitForVisible', 'waitForTimeout', 'assertVisible', 'assertNotVisible', 'assertText', 'assertValue', 'assertEquals', 'assertUrl', 'assertTitle', 'selectOption', 'check', 'uncheck', 'scroll', 'scrollUntilVisible', 'swipe', 'hover', 'dragAndDrop', 'uploadFile', 'screenshot', 'runIf', 'loop', 'capture', 'api', 'call', 'runFlow', 'evaluateScript', 'setVar']);
function status(value) { return value === true ? 'passed' : value === false ? 'failed' : 'broken'; }
function stepStatus(value) { return value === 'pass' || value === 'passed' ? 'passed' : value === 'fail' || value === 'failed' ? 'failed' : value === 'skip' || value === 'skipped' ? 'skipped' : 'broken'; }
function safeStepName(index, command) { return 'Step ' + index + (typeof command === 'string' && commandNames.has(command) ? ' · ' + command : ''); }
const stepRows = (steps) => steps.slice(0, 1000).map((value, index) => { const s = value && typeof value === 'object' ? value : {}; return { name: safeStepName(index + 1, s.cmd), status: stepStatus(s.status), durationMs: finite(s.durationMs) }; });
function htmlWebSteps(html) {
    const found = [];
    const rows = /<tr class="data-row(?: clickable)?" data-status="(pass|fail)"[^>]*>[\s\S]*?<\/tr>(?:\s*<tr class="detail-row"[^>]*>([\s\S]*?)<\/tr>)?/g;
    for (const row of html.matchAll(rows)) {
        if (found.length >= 10000)
            return [];
        const steps = [];
        const detail = row[2] || '';
        const pattern = /<div class="step-row (pass|fail)">[\s\S]*?<span class="step-name">\d+\. ([A-Za-z][A-Za-z0-9_-]*)(?: [^<]*)?<\/span><span class="step-dur">(?:(\d+(?:\.\d+)?)s|—)<\/span><\/div>/g;
        for (const step of detail.matchAll(pattern)) {
            if (steps.length >= 1000)
                break;
            steps.push({ name: safeStepName(steps.length + 1, step[2]), status: stepStatus(step[1]), durationMs: step[3] ? Number(step[3]) * 1000 : undefined });
        }
        found.push({ status: stepStatus(row[1]), steps });
    }
    return found;
}
const record = (x) => x && typeof x === 'object' && !Array.isArray(x) ? x : {};
function webAllureCases(run, raw, html = '', webRoot) {
    const report = record(raw), definition = webRoot && run.suiteFile ? source(webRoot, 'flows/' + run.suiteFile) : undefined, suite = title(definition) || (run.suiteType === 'suite' ? 'Web suite' : 'Web flow'), start = Date.parse(run.startedAt), duration = Math.max(0, Date.parse(run.endedAt ?? run.startedAt) - start);
    const groups = Array.isArray(report.groups) ? report.groups.map(record) : [{ results: Array.isArray(report.results) ? report.results : [] }];
    const executed = groups.flatMap(g => Array.isArray(g.results) ? g.results : []).slice(0, 10000).map(record);
    const rendered = htmlWebSteps(html), useHtml = rendered.length === executed.length && rendered.every((r, i) => r.status === status(executed[i].passed));
    let caseIndex = 0;
    const out = [];
    for (const [gi, g] of groups.slice(0, 10000).entries()) {
        const declaredGroups = definition ? Array.from(definition.matchAll(/^\s+- name:\s*(.*?)\s*$/gm), m => m[1].replace(/^['"]|['"]$/g, '')) : [];
        const group = declaredGroups[gi] === g.name ? safeLabel(g.name) || 'Group ' + (gi + 1) : 'Group ' + (gi + 1), values = Array.isArray(g.results) ? g.results : [];
        if (g.skipped === true && !values.length)
            out.push({ name: 'Group ' + (gi + 1) + ' · Not executed', suite, group, status: 'skipped', durationMs: 0 });
        for (const [ci, value] of values.entries()) {
            if (out.length >= 9998)
                break;
            const r = record(value), st = status(r.passed), i = caseIndex++;
            const steps = Array.isArray(r.steps) ? stepRows(r.steps) : useHtml ? rendered[i].steps : [];
            const flowDef = webRoot ? source(webRoot, r.name) : undefined;
            const flowName = title(flowDef) || 'Flow ' + (ci + 1);
            const passed = steps.filter(x => x.status === 'passed').length, failed = steps.filter(x => x.status === 'failed').length;
            out.push({ ...(run.mediaEvidence===true?{media:mediaRecords(r.media)}:{}), name: flowName, id: `${(0, node_crypto_1.createHash)('sha256').update(run.suiteFile ?? run.suiteType ?? 'web').digest('hex').slice(0, 16)}.g${gi + 1}.f${ci + 1}`, suite, group, status: st, durationMs: finite(r.duration), steps, description: 'Web flow execution · Playwright', failureCategory: st === 'failed' ? (steps.some(x => x.status === 'failed' && / · assert/.test(x.name)) ? 'assertion' : 'execution') : undefined, parameters: [{ name: 'Flow position', value: String(ci + 1) }, { name: 'Group position', value: String(gi + 1) }, { name: 'Engine', value: 'Playwright' }, ...(run.browser && ['chromium', 'firefox', 'webkit'].includes(run.browser) ? [{ name: 'Browser', value: run.browser }] : []), { name: 'Steps passed', value: String(passed) }, { name: 'Steps failed', value: String(failed) }, ...(steps.some(x => x.status === 'failed' && / · assert/.test(x.name)) ? [{ name: 'Assertion', value: 'Failed' }] : [])] });
        }
    }
    if (run.cancelled)
        out.push({ name: 'Runner cancelled', suite, status: 'skipped', startMs: start, durationMs: finite(duration) });
    else if (run.interrupted || run.status === 'error' || (!out.length) || ((run.exitCode ?? 0) !== 0 && !out.some(c => c.status === 'failed' || c.status === 'broken'))) {
        out.push({ name: 'Runner lifecycle', suite, status: 'broken', startMs: start, durationMs: finite(duration) });
    }
    return out.slice(0, 10000).map(c => {
        const actions = (c.steps ?? []).map((s, i) => {
            const action = s.name.split(' · ')[1], operation = commandNames.has(action) ? action : 'execution';
            const assertion = operation.startsWith('assert');
            return { step: i + 1, status: s.status, durationMs: s.durationMs, operation, category: assertion ? 'assertion' : 'action', ...(assertion ? { expected: true, actual: s.status === 'passed' } : {}) };
        });
        const flow = { operation: 'run', status: c.status, durationMs: c.durationMs, category: 'execution' };
        return { ...c, attachments: [{ kind: 'execution-log', entries: [flow, ...actions] }, { kind: 'evidence', entries: [flow, { category: 'passed', count: actions.filter(x => x.status === 'passed').length }, { category: 'failed', count: actions.filter(x => x.status === 'failed').length }, ...actions] }] };
    });
}
function checkedOutput(root, run) {
    if (!validRun(run.id) || !run.outputDir || !node_fs_1.default.lstatSync(root).isDirectory())
        return undefined;
    const dir = node_path_1.default.resolve(run.outputDir);
    if (node_path_1.default.dirname(dir) !== node_path_1.default.resolve(root) || !node_path_1.default.basename(dir).startsWith(`run_${run.id}_`) || !node_fs_1.default.lstatSync(dir).isDirectory())
        return undefined;
    return dir;
}
function readReport(dir, name, max) { try {
    const f = node_path_1.default.join(dir, name);
    const st = node_fs_1.default.lstatSync(f);
    if (!st.isFile() || st.nlink !== 1 || st.size > max)
        return undefined;
    return node_fs_1.default.readFileSync(f, 'utf8');
}
catch {
    return undefined;
} }
function exportWebAllure(root, run) {
    if (!(0, exports.terminalWeb)(run) || !validRun(run.id))
        return false;
    if ((0, synora_allure_1.allureReady)(root, run.id))
        return true;
    try {
        let json, html = '';
        const dir = checkedOutput(root, run);
        if (dir) {
            const source = readReport(dir, 'report.json', 32_000_000);
            try {
                if (source)
                    json = JSON.parse(source);
            }
            catch { }
            html = readReport(dir, 'report.html', 32_000_000) ?? '';
        }
        const evidence=run.mediaEvidence===true&&dir&&node_fs_1.default.existsSync(node_path_1.default.join(dir,'evidence'))?synora_allure_1.createLocalEvidence({root:node_path_1.default.join(dir,'evidence')}):undefined;
        return (0, synora_allure_1.writeAllure)(root, run.id, 'web', webAllureCases(run, json, html, node_path_1.default.dirname(root)), { label: safeEnv(run.env), runner: run.browser && ['chromium', 'firefox', 'webkit'].includes(run.browser) ? 'Playwright ' + { chromium: 'Chromium', firefox: 'Firefox', webkit: 'WebKit' }[run.browser] : 'Playwright', platform: process.platform, node: process.versions.node },evidence);
    }
    catch {
        return false;
    }
}
async function regenerateWebAllure(root, id) {
    if (!validRun(id))
        throw new Error('Invalid run ID');
    const history = readReport(root, 'history.json', 32_000_000);
    if (!history)
        throw new Error('History unavailable');
    const rows = JSON.parse(history);
    if (!Array.isArray(rows))
        throw new Error('History unavailable');
    const run = rows.find(r => r?.id === id);
    if (!run || !(0, exports.terminalWeb)(run) || !exportWebAllure(root, run))
        throw new Error('Completed Web run unavailable');
    return (0, synora_allure_1.generateAllure)(root, id, true);
}
