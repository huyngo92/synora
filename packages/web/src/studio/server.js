"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const fs = __importStar(require("fs"));
const crypto = require("node:crypto");
const aiFull = require("./ai-full");
const path = __importStar(require("path"));
const child_process_1 = require("child_process");
const express_1 = __importDefault(require("express"));
const config_1 = require("@synora-test/core/config");
const allure_1 = require("./allure");
const synora_allure_1 = require("@synora-test/core/allure");
function parseServerArgs() {
    const args = process.argv.slice(2);
    let port = 7734;
    let webDir = process.cwd();
    let maxParallel = 5;
    for (let i = 0; i < args.length; i++) {
        if (args[i] === '--port')
            port = parseInt(args[++i], 10);
        if (args[i] === '--project' || args[i] === '--web-dir')
            webDir = path.resolve(args[++i]);
        if (args[i] === '--max-parallel')
            maxParallel = Math.max(1, parseInt(args[++i], 10) || 5);
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535)
        throw new Error('Invalid port');
    return { port, webDir: fs.realpathSync(webDir), maxParallel: Math.min(16, maxParallel) };
}
const { port: PORT, webDir: WEB_TESTING_DIR, maxParallel: MAX_PARALLEL } = parseServerArgs();
const FLOWS_DIR = path.join(WEB_TESTING_DIR, 'flows');
const REPORTS_DIR = path.join(WEB_TESTING_DIR, 'test-results');
fs.mkdirSync(FLOWS_DIR, { recursive: true, mode: 0o700 });
fs.mkdirSync(REPORTS_DIR, { recursive: true, mode: 0o700 });
if (fs.realpathSync(FLOWS_DIR) !== FLOWS_DIR || fs.realpathSync(REPORTS_DIR) !== REPORTS_DIR)
    throw new Error('Project folders must not be symlinks');
const TOOLS_DIR = path.resolve(__dirname, '../..');
const SYNORA_TEST_BIN = path.join(TOOLS_DIR, 'bin', 'synora-web.js');
const SYNORA_UI_DIR = require('@synora-test/studio').assetDir;
const { RunStore } = require('@synora-test/core/run-store');
const SuiteMeta = require('@synora-test/core/suite-meta');
const PLAYWRIGHT_CLI = path.join(TOOLS_DIR, 'vendor', 'playwright-core', 'cli.js');
function insideExisting(root, file) {
    try {
        const base = fs.realpathSync(root), real = fs.realpathSync(file), r = path.relative(base, real), st = fs.lstatSync(file);
        return real === path.resolve(file) && r !== '' && r !== '..' && !r.startsWith('..' + path.sep) && !path.isAbsolute(r) && st.isFile() && st.nlink === 1;
    }
    catch {
        return false;
    }
}
function insideTarget(root, file) {
    const target = path.resolve(file), base = fs.realpathSync(root), r = path.relative(base, target);
    if (!r || r === '..' || r.startsWith('..' + path.sep) || path.isAbsolute(r))
        return false;
    let p = target;
    try {
        while (!fs.existsSync(p)) {
            if (fs.lstatSync(path.dirname(p), { throwIfNoEntry: false })?.isSymbolicLink())
                return false;
            p = path.dirname(p);
        }
        return fs.realpathSync(p) === p && (p === base || path.relative(base, p).split(path.sep)[0] !== '..');
    }
    catch {
        return false;
    }
}
function parseSuiteDetail(filePath) {
    const raw = fs.readFileSync(filePath, 'utf8');
    const lines = raw.split('\n');
    const detail = {
        name: path.basename(filePath, path.extname(filePath)),
        config: { browser: 'chromium', headed: false, timeout: 30000, trace: 'off', screenshot: 'on' },
        data: [],
        groups: [],
    };
    let i = 0;
    while (i < lines.length) {
        const line = lines[i];
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) {
            i++;
            continue;
        }
        if (trimmed.startsWith('name:')) {
            detail.name = trimmed.slice(5).trim().replace(/^['"]|['"]$/g, '');
            i++;
        }
        else if (trimmed.startsWith('preStep:')) {
            detail.preStep = trimmed.slice('preStep:'.length).trim().replace(/^['"]|['"]$/g, '');
            i++;
        }
        else if (trimmed === 'config:') {
            i++;
            while (i < lines.length) {
                const cl = lines[i];
                const ct = cl.trim();
                if (!ct || ct.startsWith('#')) {
                    i++;
                    continue;
                }
                if (!/^\s{2,}/.test(cl) && ct !== '')
                    break;
                const m = ct.match(/^([\w]+):\s*(.+)$/);
                if (m) {
                    const [, k, v] = m;
                    const val = v.trim().replace(/^['"]|['"]$/g, '');
                    if (k === 'browser')
                        detail.config.browser = val;
                    else if (k === 'headed')
                        detail.config.headed = val === 'true';
                    else if (k === 'timeout')
                        detail.config.timeout = parseInt(val, 10) || 30000;
                    else if (k === 'trace')
                        detail.config.trace = val;
                    else if (k === 'screenshot')
                        detail.config.screenshot = val;
                    else if (k === 'baseUrl')
                        detail.config.baseUrl = val;
                }
                i++;
            }
        }
        else if (trimmed === 'data:') {
            i++;
            while (i < lines.length) {
                const dl = lines[i];
                const dt = dl.trim();
                if (!dt || dt.startsWith('#')) {
                    i++;
                    continue;
                }
                if (!/^\s{2,}/.test(dl) && dt !== '')
                    break;
                const entry = dt.replace(/^-\s*/, '').replace(/^['"]|['"]$/g, '').trim();
                if (entry)
                    detail.data.push(entry);
                i++;
            }
        }
        else if (trimmed === 'groups:') {
            i++;
            while (i < lines.length) {
                const gl = lines[i];
                const gt = gl.trim();
                if (!gt || gt.startsWith('#')) {
                    i++;
                    continue;
                }
                if (!/^\s/.test(gl) && gt !== '')
                    break;
                const nm = gt.match(/^-?\s*name:\s*(.+)$/);
                if (nm)
                    detail.groups.push(nm[1].trim().replace(/^['"]|['"]$/g, ''));
                i++;
            }
        }
        else {
            i++;
        }
    }
    return detail;
}
function discoverSuites() {
    const results=[], suitesDir=path.join(FLOWS_DIR,'suites');
    if(!fs.existsSync(suitesDir)||fs.realpathSync(suitesDir)!==suitesDir)return results;
    function walk(dir){
      for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
        if(entry.name.startsWith('.')||entry.isSymbolicLink())continue;
        const file=path.join(dir,entry.name);
        if(entry.isDirectory()){walk(file);continue;}
        if(!entry.isFile()||! /\.ya?ml$/i.test(entry.name)||/^_run_/i.test(entry.name)||!insideExisting(FLOWS_DIR,file)||fs.statSync(file).size>1024*1024)continue;
        const rel=path.relative(FLOWS_DIR,file),id=rel.replace(/[/\\]/g,'__').replace(/\.ya?ml$/i,'');
        const raw=fs.readFileSync(file,'utf8'),m=raw.match(/^name:\s*(.+)$/m),name=m?m[1].trim():path.basename(file,path.extname(file));
        results.push({id,name,path:file,relativePath:rel,type:'suite',...SuiteMeta.suiteMeta(raw,entry.name,name)});
      }
    }
    walk(suitesDir);return results;
}
function discoverFlows() {
    const results = [];
    if (!fs.existsSync(FLOWS_DIR))
        return results;
    function scan(dir) {
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        for (const e of entries) {
            if (e.name.startsWith('.') || e.name === 'node_modules')
                continue;
            const full = path.join(dir, e.name);
            if (e.isSymbolicLink())
                continue;
            if (e.isDirectory()) {
                if (path.basename(full) !== 'suites')
                    scan(full);
            }
            else if (e.isFile() && /\.ya?ml$/i.test(e.name)) {
                if (!insideExisting(FLOWS_DIR, full))
                    continue;
                const rel = path.relative(FLOWS_DIR, full);
                const id = 'flow__' + rel.replace(/[/\\]/g, '__').replace(/\.ya?ml$/i, '');
                let name = path.basename(e.name, path.extname(e.name));
                try {
                    const raw = fs.readFileSync(full, 'utf8');
                    const m = raw.match(/^name:\s*(.+)$/m);
                    if (m)
                        name = m[1].trim();
                }
                catch (_) { }
                results.push({ id, name, path: full, relativePath: rel, type: 'flow' });
            }
        }
    }
    scan(FLOWS_DIR);
    return results;
}
const reportUrl = (abs) => '/reports/' + path.relative(REPORTS_DIR, abs).replace(/\\/g, '/');
function mediaLocked(run,dir=run?.outputDir){
    const id=run?.id;
    const retained=Boolean(dir&&fs.existsSync(path.join(dir,'evidence')))||Boolean(id&&/^[a-z0-9]{1,40}$/.test(id)&&fs.existsSync(path.join(REPORTS_DIR,'allure',id,'media-manifest.json')));
    return (run?.mediaEvidence===true||retained)&&!(run?.mediaEvidence===true&&process.env.SYNORA_WEB_MEDIA_EVIDENCE==='1');
}
function publicStatus(s) {
    const out = { ...s };
    if (out.reportHtmlPath) {
        out.reportHtmlPath = reportUrl(out.reportHtmlPath);
        const json = s.reportHtmlPath.replace(/\.html$/, '.json');
        if (fs.existsSync(json))
            out.reportJsonUrl = reportUrl(json);
    }
    out.allureReportPath = (0, allure_1.terminalWeb)(s) && (0, synora_allure_1.allureReady)(REPORTS_DIR, s.id) ? '/api/run/' + encodeURIComponent(s.id) + '/allure' : undefined;
    if(mediaLocked(s)){delete out.reportHtmlPath;delete out.reportJsonUrl;delete out.allureReportPath;delete out.traceFiles;}
    delete out.debugPauseFile;
    delete out.sourcePath;
    delete out.outputDir;
    return out;
}
function readSummary(outputDir) {
    const f = path.join(outputDir, 'report.json');
    if (!fs.existsSync(f))
        return undefined;
    try {
        const r = JSON.parse(fs.readFileSync(f, 'utf8'));
        const sm = r.summary || {};
        if (typeof sm.total !== 'number')
            return undefined;
        return { total: sm.total, passed: sm.passed ?? 0, failed: sm.failed ?? 0, duration: sm.duration };
    }
    catch {
        return undefined;
    }
}
const store = new RunStore({
    dir: REPORTS_DIR,
    maxParallel: MAX_PARALLEL,
    publicStatus,
    filesOf: (s) => {
        (0, synora_allure_1.removeAllure)(REPORTS_DIR, s.id);
        const d = s.outputDir;
        return d && path.dirname(path.resolve(d)) === path.resolve(REPORTS_DIR) && path.basename(d).startsWith(`run_${s.id}_`) ? [d] : [];
    },
    launch: (entry) => launchRun(entry),
    onCancelQueued: (entry) => { (0, allure_1.exportWebAllure)(REPORTS_DIR, entry.status); },
});
const runRegistry = store.entries;
const codegenRegistry = new Map();
function makeRunId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}
function makeTimestamp() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
}
function slugify(s) {
    return s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/, '').substring(0, 30);
}
function enqueueRun(config, fullContext = null) {
    const allItems = [...discoverSuites(), ...discoverFlows()];
    const item = allItems.find((s) => s.id === config.suiteId);
    if (!item || !insideExisting(FLOWS_DIR, item.path))
        throw new Error('Suite/flow not found');
    if (item.active === false)
        throw new Error('Suite inactive');
    if (fullContext) {
        fullContext = {...fullContext, digest: aiFull.inspectSuite({root:WEB_TESTING_DIR,item,environment:fullContext.environment,baseUrl:config.baseUrl,branding})};
    }
    if(item.type==='suite'&&parseSuiteDetail(item.path).preStep&&!branding.allowPreStep&&process.env.SYNORA_ALLOW_PROJECT_PRESTEP!=='1')throw new Error('Project preStep requires allowPreStep:true in synora.config.json');
    if (config.browser && !['chromium', 'firefox', 'webkit'].includes(config.browser))
        throw new Error('Invalid browser');
    if (config.timeout !== undefined && (!Number.isInteger(config.timeout) || config.timeout < 1 || config.timeout > 300000))
        throw new Error('Invalid timeout');
    if (config.baseUrl && !/^https?:\/\//i.test(config.baseUrl))
        throw new Error('HTTP(S) base URL required');
    if (config.trace && !['on', 'off', 'retain-on-failure'].includes(config.trace))
        throw new Error('Invalid trace');
    if (config.screenshot && !['on', 'off', 'only-on-failure'].includes(config.screenshot))
        throw new Error('Invalid screenshot');
    if (config.video && !['on','off','retain-on-failure'].includes(config.video))throw new Error('Invalid video');
    if(config.mediaEvidence!==undefined&&typeof config.mediaEvidence!=='boolean')throw new Error('Invalid media consent');
    const wantsMedia=config.mediaEvidence===true;
    if(wantsMedia&&(fullContext||process.env.SYNORA_WEB_MEDIA_EVIDENCE!=='1'))throw new Error('Media evidence requires owner-local Studio opt-in: SYNORA_WEB_MEDIA_EVIDENCE=1');
    if(wantsMedia&&item.type==='suite'&&require('../cli/suite').parseSuiteText(fs.readFileSync(item.path,'utf8')).config.userDataDir)throw new Error('Media evidence unavailable for persistent authentication profile');
    config={...config,mediaEvidence:wantsMedia,screenshot:wantsMedia?(config.screenshot||'on'):'off',trace:wantsMedia?(config.trace||'off'):'off',video:wantsMedia?(config.video||'off'):'off',liveView:wantsMedia&&config.liveView===true};
    if (config.dataFiles !== undefined && (!Array.isArray(config.dataFiles) || config.dataFiles.length > 100))
        throw new Error('Invalid data files');
    for (const df of config.dataFiles || []) {
        if (typeof df?.path !== 'string' || /[\r\n#\u0000]/.test(df.path) || !insideExisting(FLOWS_DIR, path.resolve(path.dirname(item.path), df.path)) || !/\.json$/i.test(df.path))
            throw new Error('Data file must be JSON inside flows');
    }
    for (let i = 0; i < (config.dataFiles?.length ?? 0); i++) {
        const df = config.dataFiles[i];
        if (df.content !== undefined) {
            try {
                JSON.parse(df.content);
            }
            catch (e) {
                throw new Error(`Invalid JSON in data file ${i + 1}: ${e.message}`);
            }
        }
    }
    const runId = makeRunId();
    const status = {
        id: runId,
        status: 'queued',
        startedAt: new Date().toISOString(),
        suiteId: item.id,
        suiteType: item.type,
        suiteFile: item.relativePath,
        suiteName: item.name,
        env: item.env?.length ? item.env.join(', ') : undefined,
        browser: config.browser,
        headed: config.headed || undefined,
        liveView: config.liveView || undefined,
        baseUrl: config.baseUrl || undefined,
        trace: config.trace,
        mediaEvidence: config.mediaEvidence===true, screenshot:config.screenshot, video:config.video,
        timeout: config.timeout,
        editedData: config.dataFiles?.filter((d) => d.content !== undefined).length || undefined,
        ...(config.debug ? { debugMode: true, sourcePath: item.path } : {}),
    };
    store.enqueue(status, { frameVersion: 0, config, item, fullContext });
    return runId;
}
function launchRun(entry) {
    const config = entry.config;
    const item = entry.item;
    const status = entry.status;
    const runId = status.id;
    if (entry.fullContext) {
        const current = discoverSuites().find(s => s.id === item.id);
        if (!current || current.path!==item.path || aiFull.inspectSuite({root:WEB_TESTING_DIR,item:current,environment:entry.fullContext.environment,baseUrl:config.baseUrl,branding})!==entry.fullContext.digest)
            throw new Error('Full Web suite changed before execution');
    }
    const ts = makeTimestamp();
    const slug = slugify(item.name);
    const outputDir = path.join(REPORTS_DIR, `run_${runId}_${slug}_${ts}`);
    fs.mkdirSync(outputDir, { recursive: true, mode: 0o700 });
    status.outputDir = outputDir;
    const debugPauseFile = config.debug
        ? path.join(outputDir, '_dbg_pause')
        : undefined;
    if (debugPauseFile)
        status.debugPauseFile = debugPauseFile;
    const synoraBin = process.execPath;
    const subCmd = item.type === 'suite' ? 'suite' : 'run';
    let targetFile = item.path;
    let tempYaml = null;
    if (item.type === 'suite' && config.dataFiles?.length) {
        const original = fs.readFileSync(item.path, 'utf8');
        const finalPaths = [];
        for (let i = 0; i < config.dataFiles.length; i++) {
            const df = config.dataFiles[i];
            if (df.content !== undefined) {
                const basename = path.basename(df.path, path.extname(df.path));
                const tempJson = path.join(outputDir, `_data_${i}_${slugify(basename)}.json`);
                fs.writeFileSync(tempJson, df.content, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
                finalPaths.push(tempJson);
            }
            else {
                finalPaths.push(df.path);
            }
        }
        const dataBlock = finalPaths.map(p => `  - ${p}`).join('\n');
        let patched;
        if (/^data:/m.test(original)) {
            patched = original.replace(/^data:[\s\S]*?(?=^\w|\z)/m, `data:\n${dataBlock}\n`);
        }
        else {
            patched = original.replace(/^groups:/m, `data:\n${dataBlock}\n\ngroups:`);
        }
        tempYaml = path.join(path.dirname(item.path), `_run_${runId}.yaml`);
        fs.writeFileSync(tempYaml, patched, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
        targetFile = tempYaml;
    }
    const args = [
        SYNORA_TEST_BIN, subCmd,
        targetFile,
        '--output-dir', outputDir,
    ];
    if (item.type === 'flow')
        args.push('--custom-report', '--report-dir', path.join(outputDir, 'playwright-report'));
    if(branding.insecureTLS)args.push('--insecure');
    if (config.headed)
        args.push('--headed');
    if (config.browser)
        args.push('--browser', config.browser);
    if (config.baseUrl)
        args.push('--base-url', config.baseUrl);
    if(config.mediaEvidence===true)args.push('--allow-media-evidence');
    if(config.video)args.push('--video',config.video);
    if (config.trace)
        args.push('--trace', config.trace);
    if (config.screenshot)
        args.push('--screenshot', config.screenshot);
    if (config.timeout)
        args.push('--timeout', String(config.timeout));
    if (config.liveView)
        args.push('--live');
    if (tempYaml)
        entry.tempYaml = tempYaml;
    const appendLine = (line) => store.append(entry, line);
    if (item.type === 'suite') {
        const preStep = parseSuiteDetail(item.path).preStep;
        if (preStep && (branding.allowPreStep || process.env.SYNORA_ALLOW_PROJECT_PRESTEP === '1')) {
            const preStepPath = path.resolve(path.dirname(item.path), preStep);
            appendLine(`[Synora Web] Pre-step: node ${path.relative(WEB_TESTING_DIR, preStepPath)}`);
            if (!insideExisting(WEB_TESTING_DIR, preStepPath) || !fs.existsSync(preStepPath)) {
                appendLine(`[Synora Web] ⚠ Pre-step script not found — skipping: ${preStepPath}`);
            }
            else {
                const result = (0, child_process_1.spawnSync)(process.execPath, [preStepPath], { cwd: WEB_TESTING_DIR, encoding: 'utf8', timeout: 30000, maxBuffer: 1024 * 1024 });
                (result.stdout || '').split('\n').forEach((l) => { if (l)
                    appendLine(`[Pre-step] ${l}`); });
                (result.stderr || '').split('\n').forEach((l) => { if (l)
                    appendLine(`[Pre-step][ERR] ${l}`); });
                if (result.error) {
                    appendLine(`[Synora Web] ⚠ Pre-step failed to run: ${result.error.message}`);
                }
                else if (result.status !== 0) {
                    appendLine(`[Synora Web] ⚠ Pre-step exited with code ${result.status} — continuing anyway`);
                }
                else {
                    appendLine(`[Synora Web] ✓ Pre-step done`);
                }
            }
            appendLine('─'.repeat(70));
        }
    }
    appendLine(`[Synora Web] Starting: ${item.name}`);
    appendLine(`[Synora Web] Type    : ${item.type}`);
    appendLine(`[Synora Web] File    : ${item.relativePath}`);
    appendLine(`[Synora Web] Command : ${path.basename(synoraBin)} ${args.join(' ')}`);
    appendLine(`[Synora Web] Output  : ${path.relative(WEB_TESTING_DIR, outputDir)}`);
    appendLine('─'.repeat(70));
    const proc = (0, child_process_1.spawn)(synoraBin, args, {
        cwd: WEB_TESTING_DIR,
        env: {
            ...process.env,
            SYNORA_PROJECT_ROOT: WEB_TESTING_DIR,
            SYNORA_SUITE_FILE: path.join(path.basename(FLOWS_DIR), item.relativePath).split(path.sep).join('/'),
            SYNORA_ENV: item.env?.length ? item.env.join(', ') : '',
            SYNORA_OWNER: (item.owner || []).join(', '),
            ...(debugPauseFile ? { SYNORA_DEBUG_PAUSE_FILE: debugPauseFile } : {}),
        },
    });
    entry.process = proc;
    let finished = false;
    let stdoutBuf = '';
    proc.stdout.on('data', (chunk) => {
        stdoutBuf += chunk.toString();
        const lines = stdoutBuf.split('\n');
        stdoutBuf = lines.pop() ?? '';
        lines.forEach((l) => {
            if (!l)
                return;
            if (l.startsWith('[SYNORA:FRAME]')) {
                entry.lastFrame = l.slice('[SYNORA:FRAME]'.length);
                entry.frameVersion++;
                return;
            }
            if (l.startsWith('[DEBUG:PAUSE] ') && debugPauseFile) {
                try {
                    const stepFile = debugPauseFile + '.step';
                    if (fs.existsSync(stepFile)) {
                        status.currentDebugStep = JSON.parse(fs.readFileSync(stepFile, 'utf8'));
                    }
                }
                catch { }
            }
            appendLine(l);
        });
    });
    proc.stderr.on('data', (chunk) => {
        chunk.toString().split('\n').forEach((l) => { if (l)
            appendLine(`[ERR] ${l}`); });
    });
    proc.on('close', (code) => {
        if (finished)
            return;
        finished = true;
        if (stdoutBuf) {
            if (stdoutBuf.startsWith('[SYNORA:FRAME]')) {
                entry.lastFrame = stdoutBuf.slice('[SYNORA:FRAME]'.length);
                entry.frameVersion++;
            }
            else {
                appendLine(stdoutBuf);
            }
            stdoutBuf = '';
        }
        appendLine('─'.repeat(70));
        appendLine(`[Synora Web] synora-test exited with code ${code}`);
        status.exitCode = code ?? 0;
        status.endedAt = new Date().toISOString();
        if (debugPauseFile) {
            [debugPauseFile, debugPauseFile + '.step', debugPauseFile + '.skip'].forEach(f => {
                try {
                    if (fs.existsSync(f))
                        fs.unlinkSync(f);
                }
                catch { }
            });
        }
        if (tempYaml && fs.existsSync(tempYaml)) {
            try {
                fs.unlinkSync(tempYaml);
            }
            catch { }
        }
        // A cancelled child can leave a hidden Playwright staging directory.
        try{const evidenceDir=path.join(outputDir,'evidence');if(fs.realpathSync(evidenceDir)===evidenceDir)
            for(const e of fs.readdirSync(evidenceDir,{withFileTypes:true}))if(e.isDirectory()&&/^_capture-[A-Za-z0-9]+$/.test(e.name))fs.rmSync(path.join(evidenceDir,e.name),{recursive:true,force:true});
        }catch{}
        const htmlReport = path.join(outputDir, 'report.html');
        if (fs.existsSync(htmlReport)) {
            status.reportHtmlPath = htmlReport;
            appendLine(`[Synora Web] ✓ Report: ${path.relative(WEB_TESTING_DIR, htmlReport)}`);
            status.status = 'done';
        }
        else {
            appendLine(`[Synora Web] ⚠ No report found at: ${htmlReport}`);
            status.status = code === 0 ? 'done' : 'error';
        }
        if (code === 0) {
            appendLine(`[Synora Web] ✅ All tests passed`);
        }
        else {
            appendLine(`[Synora Web] ✗ Some tests failed (exit code ${code})`);
            status.status = 'done';
        }
        const traceFiles = [];
        (function scanTraces(dir) {
            if (!fs.existsSync(dir))
                return;
            try {
                for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
                    const full = path.join(dir, e.name);
                    if (e.isDirectory()&&e.name==='evidence')
                        scanTraces(full);
                    else if (status.mediaEvidence===true&&e.isFile()&&/^case-[a-f0-9]{32}\.zip$/.test(e.name)&&insideExisting(outputDir,full)) {
                        traceFiles.push('/reports/' + path.relative(REPORTS_DIR, full).replace(/\\/g, '/'));
                    }
                }
            }
            catch { }
        })(outputDir);
        if (traceFiles.length) {
            status.traceFiles = traceFiles;
            appendLine(`[Synora Web] 📎 Trace: ${traceFiles.length} file(s) found`);
        }
        status.summary = readSummary(outputDir);
        if (status.cancelled)
            status.status = 'error';
        entry.tempYaml = undefined;
        (0, allure_1.exportWebAllure)(REPORTS_DIR, status);
        store.finish(entry);
    });
    proc.on('error', (err) => {
        if (err.code === 'ENOENT') {
            appendLine(`[ERROR] 'synora-test' command not found at: ${synoraBin}`);
            appendLine(`[ERROR] Make sure web-testing dependencies are installed: npm install`);
        }
        else {
            appendLine(`[ERROR] ${err.message}`);
        }
        if (finished)
            return;
        finished = true;
        status.status = 'error';
        status.endedAt = new Date().toISOString();
        if (tempYaml && fs.existsSync(tempYaml)) {
            try {
                fs.unlinkSync(tempYaml);
            }
            catch { }
        }
        (0, allure_1.exportWebAllure)(REPORTS_DIR, status);
        store.finish(entry);
    });
}
store.load(() => {
    const out = [];
    if (!fs.existsSync(REPORTS_DIR))
        return out;
    const items = [...discoverSuites(), ...discoverFlows()];
    const bySlug = new Map(items.map((i) => [slugify(i.name), i]));
    for (const d of fs.readdirSync(REPORTS_DIR, { withFileTypes: true })) {
        const m = /^run_([a-z0-9]+)_(.+)_(\d{8})_(\d{4})$/.exec(d.name);
        if (!d.isDirectory() || !m)
            continue;
        const [, id, slug, ymd, hm] = m;
        const dir = path.join(REPORTS_DIR, d.name);
        const html = path.join(dir, 'report.html');
        const summary = readSummary(dir);
        const started = new Date(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8), +hm.slice(0, 2), +hm.slice(2, 4)).toISOString();
        let ended = started;
        try {
            ended = fs.statSync(fs.existsSync(html) ? html : dir).mtime.toISOString();
        }
        catch { }
        const item = bySlug.get(slug);
        let suiteName = item?.name ?? slug.replace(/_/g, ' ').trim();
        try {
            const r = JSON.parse(fs.readFileSync(path.join(dir, 'report.json'), 'utf8'));
            if (!item && r.suite)
                suiteName = r.suite;
        }
        catch { }
        const traceFiles = [];
        try {
            const td = path.join(dir, 'traces');
            if (fs.existsSync(td))
                for (const f of fs.readdirSync(td))
                    if (f.endsWith('.zip'))
                        traceFiles.push(reportUrl(path.join(td, f)));
        }
        catch { }
        out.push({
            id,
            status: fs.existsSync(html) ? 'done' : 'error',
            startedAt: started,
            endedAt: ended,
            suiteId: item?.id,
            suiteType: item?.type,
            suiteFile: item?.relativePath,
            suiteName,
            outputDir: dir,
            reportHtmlPath: fs.existsSync(html) ? html : undefined,
            traceFiles: traceFiles.length ? traceFiles : undefined,
            summary,
        });
    }
    return out;
});
const app = (0, express_1.default)();
let pdfBusy = false;
app.disable('x-powered-by');
app.use((req, res, next) => {
    const host = req.hostname, origin = req.get('origin'), site = req.get('sec-fetch-site');
    if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host) || (origin && origin !== ('http://' + req.get('host'))) || (site && site !== 'none' && site !== 'same-origin')) {
        res.status(403).json({ error: 'Local same-origin access only' });
        return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    if (['POST', 'PUT', 'PATCH'].includes(req.method) && !req.is('application/json')) {
        res.status(415).json({ error: 'JSON required' });
        return;
    }
    next();
});
app.use(express_1.default.json({ limit: '2mb' }));
const ASSETS_DIR = SYNORA_UI_DIR;
const branding = (0, config_1.readBranding)(WEB_TESTING_DIR);
app.get('/assets/branding.js', (_req, res) => res.type('js').send((0, config_1.brandingScript)(branding)));
app.get('/assets/project-logo', (_req, res) => { const logo = (0, config_1.brandingLogo)(branding); if (!logo) {
    res.status(404).end();
    return;
} res.type(logo.type).send(logo.bytes); });
app.use('/assets', express_1.default.static(ASSETS_DIR));
app.use('/synora-ui', express_1.default.static(SYNORA_UI_DIR));
store.installRoutes(app);
const RUNNER_HTML = path.join(__dirname, 'public', 'runner.html');
app.get('/', (_req, res) => {
    if (fs.existsSync(RUNNER_HTML)) {
        res.sendFile(RUNNER_HTML);
    }
    else {
        res.status(404).send('runner.html not found. Run from tools/ directory.');
    }
});
app.use('/reports/allure', (_req, res) => res.status(404).end());
app.use('/reports', (req, res, next) => {
    let rel;
    try {
        rel = decodeURIComponent(req.path).replace(/^\/+/, '');
    }
    catch {
        res.status(400).end();
        return;
    }
    const file = path.resolve(REPORTS_DIR, rel);
    if (rel.split('/').some(x=>x.startsWith('_')||x.startsWith('.')) || !/^run_[a-z0-9]+_[A-Za-z0-9_]+\//.test(rel) || !/\.(html?|json|png|jpe?g|zip|webm|css|js|svg|webp|woff2|txt)$/i.test(rel) || !insideExisting(REPORTS_DIR, file)) {
        res.status(404).end();
        return;
    }
    const parts=rel.split('/'),id=/^run_([a-z0-9]+)_/.exec(parts[0])?.[1],entry=id&&runRegistry.get(id),runDir=path.join(REPORTS_DIR,parts[0]);
    if(mediaLocked(entry?.status,runDir)){res.status(403).end();return;}
    if(rel.includes('/evidence/')){
        if(process.env.SYNORA_WEB_MEDIA_EVIDENCE!=='1'||!entry||entry.status.mediaEvidence!==true||entry.status.outputDir!==runDir||parts.length!==3||!/^case-[a-f0-9]{32}\.(png|webm|zip)$/.test(parts[2])||!fs.lstatSync(file).isFile()||fs.lstatSync(file).nlink!==1){res.status(404).end();return;}
        res.setHeader('Cache-Control','no-store');
        if(/\.(webm|zip)$/i.test(file))res.setHeader('Content-Disposition','attachment');
    }
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src data: 'self'; font-src data: 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'");
    res.sendFile(file);
});
app.get('/api/ai/identity', (_req, res) => {
    res.json({engine:'web',projectFingerprint:crypto.createHash('sha256').update(WEB_TESTING_DIR).digest('hex')});
});
app.use('/api/ai/full', require('@synora-test/core/ai-full').createAiFullGuard({engine:'web',projectRoot:WEB_TESTING_DIR}));
app.post('/api/ai/full/run', (req,res) => {
    const v=req.body;
    if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!['suiteId','environment','baseUrl','browser','timeout'].includes(k))||
       typeof v.suiteId!=='string'||!/^[a-zA-Z0-9_.-]{1,220}$/.test(v.suiteId)||
       typeof v.environment!=='string'||typeof v.baseUrl!=='string'||
       (v.browser!==undefined&&!['chromium','firefox','webkit'].includes(v.browser))||
       (v.timeout!==undefined&&(!Number.isInteger(v.timeout)||v.timeout<1000||v.timeout>60000))){
      res.status(400).json({error:'Invalid Full Web request'});return;
    }
    if(!req.aiFullPolicy||v.environment!==req.aiFullPolicy.environment||v.baseUrl!==req.aiFullPolicy.baseUrl){
      res.status(403).json({error:'Full Web request rejected'});return;
    }
    try{
      const runId=enqueueRun({suiteId:v.suiteId,baseUrl:req.aiFullPolicy.baseUrl,browser:v.browser||'chromium',timeout:v.timeout||30000,headed:false,trace:'off',screenshot:'off',liveView:false},{environment:req.aiFullPolicy.environment});
      res.json(aiFull.safeStatus(runRegistry.get(runId).status));
    }catch{res.status(403).json({error:'Full Web request rejected'});}
});
app.post('/api/ai/full/list',(req,res)=>{
    const v=req.body;
    if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!['environment','baseUrl'].includes(k))||
      typeof v.environment!=='string'||typeof v.baseUrl!=='string'){res.status(400).json({error:'Invalid Full Web filter'});return;}
    if(!req.aiFullPolicy||v.environment!==req.aiFullPolicy.environment||v.baseUrl!==req.aiFullPolicy.baseUrl){
      res.status(403).json({error:'Full Web request rejected'});return;
    }
    try{
      aiFull.exactBaseUrl(req.aiFullPolicy.baseUrl);
      const suites=[];
      for(const item of discoverSuites().slice(0,500)){
        if(!/^[a-zA-Z0-9_.-]{1,220}$/.test(item.id))continue;
        try{aiFull.inspectSuite({root:WEB_TESTING_DIR,item,environment:req.aiFullPolicy.environment,baseUrl:req.aiFullPolicy.baseUrl,branding});}
        catch{continue;}
        suites.push({suiteId:item.id});
        if(suites.length>=100)break;
      }
      res.json({suites});
    }catch{res.status(403).json({error:'Full Web request rejected'});}
});
app.get('/api/ai/full/run/:id/status',(req,res)=>{
    const entry=runRegistry.get(req.params.id);
    if(!entry?.fullContext){res.status(404).json({error:'Full Web run not found'});return;}
    res.json(aiFull.safeStatus(entry.status));
});
app.get('/api/suites', (_req, res) => {
    try {
        res.json(discoverSuites());
    }
    catch (err) {
        res.status(500).json({ error: String(err) });
    }
});
app.get('/api/data-file', (req, res) => {
    const relPath = req.query.path;
    if (!relPath || typeof relPath !== 'string') {
        res.status(400).json({ error: 'path required' });
        return;
    }
    const selected=typeof req.query.suiteId==='string'?discoverSuites().find(s=>s.id===req.query.suiteId):undefined;
    if(req.query.suiteId&&!selected){res.status(404).json({error:'Suite not found'});return;}
    const suitesDir=selected?path.dirname(selected.path):path.join(FLOWS_DIR,'suites');
    const abs=path.resolve(suitesDir,relPath);
    const flDir = FLOWS_DIR.endsWith(path.sep) ? FLOWS_DIR : FLOWS_DIR + path.sep;
    if (!abs.startsWith(flDir) && abs !== FLOWS_DIR) {
        res.status(403).json({ error: 'Access denied: path outside flows directory' });
        return;
    }
    if (!insideExisting(FLOWS_DIR, abs) || !/\.json$/i.test(abs) || fs.statSync(abs).size > 2 * 1024 * 1024) {
        res.status(404).json({ error: 'JSON data file not found' });
        return;
    }
    try {
        const content = fs.readFileSync(abs, 'utf8');
        res.json({ content });
    }
    catch (err) {
        res.status(500).json({ error: String(err) });
    }
});
app.get('/api/suite/:id', (req, res) => {
    const suites = discoverSuites();
    const suite = suites.find((s) => s.id === req.params.id);
    if (!suite) {
        res.status(404).json({ error: 'Suite not found' });
        return;
    }
    try {
        res.json(parseSuiteDetail(suite.path));
    }
    catch (err) {
        res.status(500).json({ error: String(err) });
    }
});
app.patch('/api/suite-meta', (req, res) => {
    const { id, env, owner } = (req.body ?? {});
    const suite = discoverSuites().find((s) => s.id === id);
    if (!suite || !insideExisting(FLOWS_DIR, suite.path)) {
        res.status(404).json({ error: 'Suite not found' });
        return;
    }
    if ([env, owner].some(v => v !== undefined && (!Array.isArray(v) || v.length > 30 || v.some(x => typeof x !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.@-]{0,79}$/.test(x))))) {
        res.status(400).json({ error: 'Invalid metadata' });
        return;
    }
    try {
        const text = fs.readFileSync(suite.path, 'utf8');
        fs.writeFileSync(suite.path, SuiteMeta.writeMeta(text, { env, owner }), 'utf8');
        res.json(discoverSuites().find((s) => s.id === id));
    }
    catch (err) {
        res.status(500).json({ error: String(err) });
    }
});
app.get('/api/flows', (_req, res) => {
    try {
        res.json(discoverFlows());
    }
    catch (err) {
        res.status(500).json({ error: String(err) });
    }
});
app.post('/api/run', async (req, res) => {
    const config = req.body;
    // Owner-local provider callbacks are intentionally unreachable from HTTP.
    if (!config || typeof config !== 'object' || Array.isArray(config) ||
        ['provider','onCapture','beforeFlow','initialVars','capturePaths','responseProvider','rawContext'].some(key=>Object.hasOwn(config,key))) {
        res.status(400).json({ error: 'Invalid Web run request; trusted providers are programmatic only' });
        return;
    }
    if (!config.suiteId) {
        res.status(400).json({ error: 'suiteId is required' });
        return;
    }
    try {
        const runId = enqueueRun(config);
        res.json({ runId, status: runRegistry.get(runId).status.status, maxParallel: MAX_PARALLEL });
    }
    catch (err) {
        res.status(500).json({ error: String(err) });
    }
});
app.get('/api/run/:id/stream', (req, res) => {
    const entry = runRegistry.get(req.params.id);
    if (!entry) {
        res.status(404).json({ error: 'Run not found' });
        return;
    }
    let sentFrameVersion = 0;
    store.stream(req, res, entry, {
        onTick: (r) => {
            if (entry.lastFrame && entry.frameVersion !== sentFrameVersion) {
                r.write(`event: frame\ndata: ${entry.lastFrame}\n\n`);
                sentFrameVersion = entry.frameVersion;
            }
        },
    });
});
app.get('/api/run/:id/status', (req, res) => {
    const entry = runRegistry.get(req.params.id);
    if (!entry) {
        res.status(404).json({ error: 'Run not found' });
        return;
    }
    res.json(store.pub(entry));
});
app.get('/api/run/:id/allure', async (req, res) => {
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '') || !['localhost', '127.0.0.1', '::1', '[::1]'].includes(req.hostname)) {
        res.status(403).json({ error: 'Local report access only' });
        return;
    }
    const run = runRegistry.get(req.params.id)?.status;
    if (!run || !(0, allure_1.terminalWeb)(run) || !(0, allure_1.exportWebAllure)(REPORTS_DIR, run)) {
        res.status(404).json({ error: 'Completed Allure report unavailable' });
        return;
    }
    if(mediaLocked(run)){res.status(403).json({error:'Local evidence access disabled'});return;}
    try {
        const file = await (0, synora_allure_1.generateAllure)(REPORTS_DIR, run.id);
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.sendFile(file);
    }
    catch {
        res.status(503).type('text').send('Allure 3 unavailable. Use the original HTML report. Check Node >=22.18 and workspace dependencies.');
    }
});
function cancelEntry(entry,res) {
    if (store.cancelQueued(entry)) {
        res.json({ ok: true });
        return;
    }
    if (entry.status.status === 'running' && !entry.status.cancelled) {
        entry.status.cancelled = true;
        store.append(entry, '[Synora Web] Run cancelled by user.');
        const dbgPause = entry.status.debugPauseFile;
        if (dbgPause) {
            try {
                fs.writeFileSync(dbgPause + '.skip', '');
            }
            catch { }
            try {
                if (fs.existsSync(dbgPause))
                    fs.unlinkSync(dbgPause);
            }
            catch { }
        }
        if (entry.process && entry.process.exitCode === null)
            entry.process.kill('SIGTERM');
        if (entry.tempYaml) {
            try {
                if (fs.existsSync(entry.tempYaml))
                    fs.unlinkSync(entry.tempYaml);
            }
            catch { }
            entry.tempYaml = undefined;
        }
    }
    res.json({ ok: true });
}
app.delete('/api/run/:id', (req, res) => {
    const entry=runRegistry.get(req.params.id);
    if(!entry){res.status(404).json({error:'Run not found'});return;}
    cancelEntry(entry,res);
});
app.delete('/api/ai/full/run/:id',(req,res)=>{
    const entry=runRegistry.get(req.params.id);
    if(!entry?.fullContext){res.status(404).json({error:'Full Web run not found'});return;}
    cancelEntry(entry,res);
});
app.get('/api/runs', (_req, res) => {
    const runs = store.list().slice(0, 20).map((e) => store.pub(e));
    res.json(runs);
});
app.post('/api/codegen/start', (req, res) => {
    const { browser = 'chromium', target = 'yaml', url, output } = req.body || {};
    if (!output || typeof output !== 'string') {
        res.status(400).json({ error: 'output path is required' });
        return;
    }
    const absOutput = path.resolve(FLOWS_DIR, output);
    if (!insideTarget(FLOWS_DIR, absOutput) || fs.existsSync(absOutput) || !/\.ya?ml$/i.test(absOutput) || !['chromium', 'firefox', 'webkit'].includes(browser) || target !== 'yaml' || (url !== undefined && url !== '' && (typeof url !== 'string' || !/^https?:\/\//i.test(url)))) {
        res.status(400).json({ error: 'output path must be inside flows/' });
        return;
    }
    fs.mkdirSync(path.dirname(absOutput), { recursive: true,mode:0o700 });
    if(!insideTarget(FLOWS_DIR,absOutput)){res.status(400).json({error:'Invalid output path'});return;}
    const args = [PLAYWRIGHT_CLI, 'codegen', '--target', target, '-o', absOutput, '-b', browser];
    if(branding.insecureTLS)args.push('--ignore-https-errors');
    if (url)
        args.push(url);
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const entry = { id, status: 'recording', relativePath: output };
    codegenRegistry.set(id, entry);
    const proc = (0, child_process_1.spawn)(process.execPath, args, {
        cwd: WEB_TESTING_DIR,
        env: { ...process.env, FORCE_COLOR: '0' },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    entry.process = proc;
    proc.on('close', (code) => {
        if (fs.existsSync(absOutput)) {
            entry.status = 'done';
            entry.outputFile = absOutput;
        }
        else {
            entry.status = 'error';
            entry.error = `Codegen exited (code ${code}) without producing output file.`;
        }
        entry.process = undefined;
    });
    proc.on('error', (err) => {
        entry.status = 'error';
        entry.error = err.message;
        entry.process = undefined;
    });
    res.json({ id, outputFile: output });
});
app.get('/api/codegen/:id/status', (req, res) => {
    const entry = codegenRegistry.get(req.params.id);
    if (!entry) {
        res.status(404).json({ error: 'Codegen session not found' });
        return;
    }
    res.json({
        id: entry.id,
        status: entry.status,
        outputFile: entry.relativePath,
        error: entry.error,
    });
});
app.get('/api/codegen/:id/download', (req, res) => {
    const entry = codegenRegistry.get(req.params.id);
    if (!entry || !entry.outputFile || !fs.existsSync(entry.outputFile)) {
        res.status(404).json({ error: 'File not found' });
        return;
    }
    const filename = path.basename(entry.outputFile);
    res.download(entry.outputFile, filename);
});
app.delete('/api/codegen/:id', (req, res) => {
    const entry = codegenRegistry.get(req.params.id);
    if (!entry) {
        res.status(404).json({ error: 'Codegen session not found' });
        return;
    }
    if (entry.process) {
        entry.process.kill('SIGTERM');
    }
    res.json({ ok: true });
});
app.get('/api/run/:id/pdf', async (req, res) => {
    const entry = runRegistry.get(req.params.id), file = entry?.status.reportHtmlPath;
    if (!entry || !(0, allure_1.terminalWeb)(entry.status) || !file || !insideExisting(REPORTS_DIR, file)) {
        res.status(404).type('text').send('Report not available');
        return;
    }
    if(mediaLocked(entry.status)){res.status(403).end();return;}
    if (pdfBusy) {
        res.status(429).type('text').send('PDF already exporting');
        return;
    }
    pdfBusy = true;
    try {
        const pdf = await require('./pdf').renderPdf(fs.readFileSync(file, 'utf8'));
        res.setHeader('Content-Disposition', 'attachment; filename="Synora-Web-' + entry.status.id + '.pdf"');
        res.type('application/pdf').send(pdf);
    }
    catch {
        res.status(503).type('text').send('PDF unavailable; open HTML and use In / PDF. Install Chromium or Chrome.');
    }
    finally {
        pdfBusy = false;
    }
});
app.get('/api/run/:id/excel', async (req, res) => {
    const entry = runRegistry.get(req.params.id);
    if (!entry) {
        res.status(404).json({ error: 'Run not found' });
        return;
    }
    if(mediaLocked(entry.status)){res.status(403).end();return;}
    const htmlPath = entry.status.reportHtmlPath;
    if (!htmlPath||!insideExisting(REPORTS_DIR,htmlPath)) {
        res.status(404).json({ error: 'Report not available yet' });
        return;
    }
    const jsonPath = htmlPath.replace(/\.html$/, '.json');
    if (!insideExisting(REPORTS_DIR,jsonPath)) {
        res.status(404).json({ error: 'report.json not found' });
        return;
    }
    let report;
    try {
        report = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    }
    catch {
        res.status(500).json({ error: 'Failed to parse report.json' });
        return;
    }
    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    wb.creator = 'synora-test';
    wb.created = new Date();
    const sumSheet = wb.addWorksheet('Summary');
    sumSheet.columns = [
        { header: 'Suite', key: 'suite', width: 30 },
        { header: 'Total', key: 'total', width: 10 },
        { header: 'Passed', key: 'passed', width: 10 },
        { header: 'Failed', key: 'failed', width: 10 },
        { header: 'Duration (s)', key: 'duration', width: 14 },
        { header: 'Timestamp', key: 'timestamp', width: 24 },
    ];
    const sum = report.summary || {};
    sumSheet.addRow({
        suite: report.suite || report.name || entry.status.suiteName || '-',
        total: sum.total ?? 0,
        passed: sum.passed ?? 0,
        failed: sum.failed ?? 0,
        duration: sum.duration != null ? +(sum.duration / 1000).toFixed(2) : 0,
        timestamp: sum.timestamp || entry.status.startedAt,
    });
    const sumHeader = sumSheet.getRow(1);
    sumHeader.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    sumHeader.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF03193A' } };
    sumSheet.getCell('C2').font = { color: { argb: 'FF0F9B58' }, bold: true };
    sumSheet.getCell('D2').font = { color: { argb: 'FFD03030' }, bold: true };
    const resSheet = wb.addWorksheet('Results');
    resSheet.columns = [
        { header: 'Group', key: 'group', width: 28 },
        { header: 'Test / Flow', key: 'name', width: 48 },
        { header: 'Status', key: 'status', width: 10 },
        { header: 'Duration (s)', key: 'duration', width: 14 },
        { header: 'Error', key: 'error', width: 60 },
    ];
    const resHeader = resSheet.getRow(1);
    resHeader.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    resHeader.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF03193A' } };
    const groups = report.groups ?? [{ name: '', results: report.results ?? [] }];
    let rowIdx = 2;
    for (const g of groups) {
        for (const r of g.results || []) {
            resSheet.addRow({
                group: g.name || '',
                name: r.name || '',
                status: r.passed ? 'PASS' : 'FAIL',
                duration: r.duration != null ? +(r.duration / 1000).toFixed(2) : '',
                error: r.error || '',
            });
            const row = resSheet.getRow(rowIdx);
            const statusCell = row.getCell('status');
            if (r.passed) {
                statusCell.font = { color: { argb: 'FF0F9B58' }, bold: true };
            }
            else {
                statusCell.font = { color: { argb: 'FFD03030' }, bold: true };
            }
            rowIdx++;
        }
    }
    const suiteName = (report.suite || entry.status.suiteName || 'synora-report').replace(/[^a-z0-9]/gi, '_');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${suiteName}.xlsx"`);
    await wb.xlsx.write(res);
    res.end();
});
app.get('/api/run/:id/debug/state', (req, res) => {
    const entry = runRegistry.get(req.params.id);
    if (!entry) {
        res.status(404).json({ error: 'Run not found' });
        return;
    }
    const { debugMode, debugPauseFile, currentDebugStep } = entry.status;
    const isPaused = debugPauseFile && entry.status.status === 'running' ? fs.existsSync(debugPauseFile) : false;
    res.json({ debugMode: !!debugMode && entry.status.status === 'running', isPaused, currentDebugStep: currentDebugStep ?? null });
});
app.post('/api/run/:id/debug/next', (req, res) => {
    const entry = runRegistry.get(req.params.id);
    if (!entry?.status.debugPauseFile) {
        res.status(400).json({ error: 'Not in debug mode' });
        return;
    }
    try {
        fs.unlinkSync(entry.status.debugPauseFile);
    }
    catch { }
    res.json({ ok: true });
});
app.post('/api/run/:id/debug/continue', (req, res) => {
    const entry = runRegistry.get(req.params.id);
    if (!entry?.status.debugPauseFile) {
        res.status(400).json({ error: 'Not in debug mode' });
        return;
    }
    fs.writeFileSync(entry.status.debugPauseFile + '.skip', '1');
    try {
        fs.unlinkSync(entry.status.debugPauseFile);
    }
    catch { }
    res.json({ ok: true });
});
app.get('/api/run/:id/yaml', (req, res) => {
    const entry = runRegistry.get(req.params.id);
    if (!entry?.status.sourcePath) {
        res.status(404).json({ error: 'Source not available' });
        return;
    }
    try {
        const content = fs.readFileSync(entry.status.sourcePath, 'utf8');
        res.json({ content, path: path.relative(WEB_TESTING_DIR, entry.status.sourcePath) });
    }
    catch {
        res.status(500).json({ error: 'Cannot read source file' });
    }
});
app.put('/api/run/:id/yaml', (req, res) => {
    const entry = runRegistry.get(req.params.id);
    if (!entry?.status.sourcePath) {
        res.status(404).json({ error: 'Source not available' });
        return;
    }
    const { content } = req.body;
    if (typeof content !== 'string') {
        res.status(400).json({ error: 'content required' });
        return;
    }
    const absPath = entry.status.sourcePath;
    const base = WEB_TESTING_DIR.endsWith(path.sep) ? WEB_TESTING_DIR : WEB_TESTING_DIR + path.sep;
    if (!insideExisting(FLOWS_DIR, absPath) || !/\.ya?ml$/i.test(absPath)) {
        res.status(403).json({ error: 'Access denied' });
        return;
    }
    try {
        fs.writeFileSync(absPath, content, 'utf8');
        res.json({ ok: true });
    }
    catch {
        res.status(500).json({ error: 'Cannot write file' });
    }
});
app.get('/api/run/:id/open-trace', (req, res) => {
    const entry = runRegistry.get(req.params.id);
    if (!entry) {
        res.status(404).json({ error: 'Run not found' });
        return;
    }
    const traceParam = req.query.file;
    if (!traceParam || typeof traceParam !== 'string') {
        res.status(400).json({ error: 'file parameter required' });
        return;
    }
    const relPath = traceParam.startsWith('/reports/')
        ? traceParam.slice('/reports/'.length)
        : traceParam;
    const absPath = path.resolve(REPORTS_DIR, relPath);
    const reportsBase = REPORTS_DIR.endsWith(path.sep) ? REPORTS_DIR : REPORTS_DIR + path.sep;
    if (process.env.SYNORA_WEB_MEDIA_EVIDENCE!=='1'||entry.status.mediaEvidence!==true||!entry.status.outputDir||!insideExisting(path.join(entry.status.outputDir,'evidence'),absPath)||!/^case-[a-f0-9]{32}\.zip$/.test(path.basename(absPath))) {
        res.status(403).json({ error: 'Access denied: path outside reports directory' });
        return;
    }
    if (!fs.existsSync(absPath)) {
        res.status(404).json({ error: 'Trace file not found' });
        return;
    }
    const traceProc = (0, child_process_1.spawn)(process.execPath, [PLAYWRIGHT_CLI, 'show-trace', absPath], {
        cwd: WEB_TESTING_DIR,
        detached: true,
        stdio: 'ignore',
    });
    traceProc.unref();
    res.json({ ok: true, message: 'Trace viewer đang mở trong trình duyệt...' });
});
function cleanupOrphanedRunYaml() {
    const suitesDir = path.join(FLOWS_DIR, 'suites');
    if (!fs.existsSync(suitesDir))
        return;
    for (const f of fs.readdirSync(suitesDir)) {
        if (/^_run_.*\.ya?ml$/i.test(f)) {
            try {
                fs.unlinkSync(path.join(suitesDir, f));
            }
            catch { }
        }
    }
}
app.listen(PORT, '127.0.0.1', () => {
    console.log(`\n🚀 Synora Web Testing đang chạy tại: http://localhost:${PORT}`);
    console.log(`   Web Testing dir : ${WEB_TESTING_DIR}`);
    console.log(`   Flows dir       : ${FLOWS_DIR}`);
    console.log(`   Reports dir     : ${REPORTS_DIR}`);
    console.log(`   Max parallel    : ${MAX_PARALLEL}`);
    console.log(`   synora-test bin    : ${SYNORA_TEST_BIN}`);
    console.log(`\n   Mở trình duyệt: http://localhost:${PORT}\n`);
});
