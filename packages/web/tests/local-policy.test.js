'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http'),{spawn,spawnSync}=require('node:child_process');
const bin=path.resolve(__dirname,'../bin/synora-web.js');
function fixture(t){
 const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'synora-web-policy-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return root;
}
function cli(root,args,env={}){return spawnSync(process.execPath,[bin,...args],{cwd:root,env:{...process.env,...env},encoding:'utf8',timeout:20000});}
test('TLS bypass rejected before work in direct CLI and Studio',t=>{
 const root=fixture(t);fs.writeFileSync(path.join(root,'suite.yml'),'name: QA\nconfig:\n  insecure: true\ngroups:\n');
 for(const a of [['run','suite.yml','--insecure'],['suite','suite.yml'],['codegen','--ignore-https-errors','https://example.invalid'],['studio','--project',root,'--insecure']]){
  const p=cli(root,a);assert.notEqual(p.status,0,a.join(' '));assert.match(p.stderr,/TLS verification/i);
 }
 assert.notEqual(cli(root,['run','suite.yml'],{NODE_TLS_REJECT_UNAUTHORIZED:'0'}).status,0);
 assert.ok(!fs.existsSync(path.join(root,'test-results')));
});
test('zero and partially missing suites fail before browser or named setup',t=>{
 const root=fixture(t);const marker=path.join(root,'marker');const ext=path.join(root,'owner.cjs');
 fs.writeFileSync(ext,'module.exports={version:1,preSteps:{prepare:()=>require("fs").writeFileSync('+JSON.stringify(marker)+',"started")}}');
 const suite=path.join(root,'suite.yml');fs.writeFileSync(path.join(root,'flow.yml'),'appId: web\n---\n- assertVisible: ready\n');
 for(const body of ['groups:\n','groups:\n  - name: group\n    flows:\n      - flow.yml\n      - missing.yml\n']){
  fs.writeFileSync(suite,'name: QA\npreStep: prepare\n'+body);const p=cli(root,['suite',suite,'--local-extension',ext]);assert.notEqual(p.status,0);assert.ok(!fs.existsSync(marker));
 }
 fs.writeFileSync(suite,'name: QA\npreStep: owner.cjs\ngroups:\n  - name: group\n    flows:\n      - flow.yml\n');
 const p=cli(root,['suite',suite,'--local-extension',ext]);assert.notEqual(p.status,0);assert.ok(!fs.existsSync(marker));
});
test('named local setup actually executes before suite and normalized Excel strips report internals',{timeout:60000},async t=>{
 const root=fixture(t),marker=path.join(root,'marker'),ext=path.join(root,'owner.cjs');
 const excel=require.resolve('exceljs');fs.writeFileSync(ext,'module.exports={version:1,preSteps:{prepare:()=>require("fs").writeFileSync('+JSON.stringify(marker)+',"ready")},excel:async(file,view)=>{const W=require('+JSON.stringify(excel)+').Workbook;const w=new W();w.addWorksheet("Verdicts").addRow([JSON.stringify(view)]);await w.xlsx.writeFile(file);}}');
 const target=http.createServer((_q,r)=>{assert.equal(fs.readFileSync(marker,'utf8'),'ready');r.setHeader('Content-Type','text/html');r.end('<h1>Fixture ready</h1>');});
 await new Promise(r=>target.listen(0,'127.0.0.1',r));t.after(()=>{target.closeAllConnections();target.close();});
 fs.writeFileSync(path.join(root,'flow.yml'),'appId: web\n---\n- openLink: http://127.0.0.1:'+target.address().port+'\n- assertVisible: Fixture ready\n');
 fs.writeFileSync(path.join(root,'suite.yml'),'name: QA\npreStep: prepare\ngroups:\n  - name: group\n    flows:\n      - flow.yml\n');
 const c=spawn(process.execPath,[bin,'suite','suite.yml','--local-extension',ext],{cwd:root,stdio:['ignore','pipe','pipe']});let log='';c.stdout.on('data',x=>log+=x);c.stderr.on('data',x=>log+=x);assert.equal(await new Promise(r=>c.once('close',r)),0,log);
 const policy=require('../src/local-policy'),report=JSON.parse(fs.readFileSync(path.join(root,'test-results','report.json'),'utf8'));
 report.groups[0].results[0].error='SECRET_FIXTURE';report.groups[0].results[0].name='SECRET_FIXTURE';const view=policy.reportView(report);
 assert.equal(view.groups[0].cases[0].passed,true);assert.equal(view.groups[0].cases[0].steps[0].status,'passed');assert.doesNotMatch(JSON.stringify(view),/SECRET_FIXTURE/);
 const bytes=await policy.customExcel(policy.loadExtension(ext),report);assert.equal(bytes.subarray(0,4).toString('hex'),'504b0304');
 const wb=new(require('exceljs').Workbook)();await wb.xlsx.load(bytes);assert.equal(wb.worksheets[0].name,'Verdicts');assert.doesNotMatch(wb.worksheets[0].getCell('A1').text,/SECRET_FIXTURE/);
});
