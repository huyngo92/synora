'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { generateJsonReport, generateGroupedJsonReport } = require('../src/runner/reporter');

test('single-flow and grouped JSON use safe ordered step metadata without private detail', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'web-report-contract-'));
  try {
    const marker = 'SYNTHETIC_VALUE_NOT_EXPORTED';
    const result = { name:'flows/fixture.yml', passed:false, duration:50,
      steps:[{index:1,cmd:'openLink',status:'pass',durationMs:25,preview:marker,url:marker},
        {index:2,cmd:'assertVisible',status:'fail',durationMs:0,preview:marker,error:marker,screenshot:marker},
        {index:3,cmd:marker,status:marker,durationMs:-25,preview:marker}] };
    const expected = [
      {index:1,cmd:'openLink',status:'pass',durationMs:25},
      {index:2,cmd:'assertVisible',status:'fail',durationMs:0},
      {index:3,status:'unknown'}
    ];
    const single = path.join(dir,'report.json'), grouped = path.join(dir,'suite.json');
    generateJsonReport([result],single);
    generateGroupedJsonReport('Synthetic suite',[{name:'Fixture',results:[result]},{name:'Skipped',skipped:true,results:[]}],grouped);
    const a = fs.readFileSync(single,'utf8'), b = fs.readFileSync(grouped,'utf8');
    assert.ok(!a.includes(marker)); assert.ok(!b.includes(marker));
    const ra=JSON.parse(a), rb=JSON.parse(b);
    assert.deepEqual(ra.results[0].steps,expected);
    assert.deepEqual(rb.groups[0].results[0].steps,expected);
    assert.equal(rb.groups[1].skipped,true); assert.equal(rb.summary.total,1); assert.equal(rb.summary.failed,1);
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});

test('explicit screenshot off suppresses step failure screenshots in run and suite', {timeout:50000}, () => {
  const {spawnSync}=require('node:child_process');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'web-no-failure-screenshot-'));
  try {
    fs.writeFileSync(path.join(dir,'fixture.yaml'),'appId: browser\nname: Local fixture\n---\n- openLink: about:blank\n- assertVisible: Missing synthetic fixture\n');
    fs.writeFileSync(path.join(dir,'suite.yaml'),'name: Local suite\nconfig:\n  browser: chromium\n  timeout: 700\n  screenshot: off\n  trace: off\ngroups:\n  - name: Fixture\n    flows:\n      - ./fixture.yaml\n');
    const cli=path.resolve(__dirname,'../bin/synora-web.js');
    for (const [kind,target] of [['run','fixture.yaml'],['suite','suite.yaml']]) {
      const out=path.join(dir,kind);
      const args=[cli,kind,target,'--screenshot','off','--trace','off','--timeout','700','--output-dir',out,...(kind==='run'?['--no-report','--custom-report']:[])];
      const result=spawnSync(process.execPath,args,{cwd:dir,encoding:'utf8',timeout:20000});
      assert.equal(result.status,1,'Expected fixture assertion failure, not infrastructure error');
      const report=JSON.parse(fs.readFileSync(path.join(out,'report.json'),'utf8'));
      const row=report.results?.[0]??report.groups?.[0]?.results?.[0];
      assert.equal(report.summary.failed,1);assert.equal(row.steps.at(-1).status,'fail');
      assert.ok(!fs.existsSync(path.join(out,'screenshots')),'Screenshot off must also suppress per-step failure artifacts');
    }
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
