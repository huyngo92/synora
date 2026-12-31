'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http'),{spawn}=require('node:child_process');
const {playwright}=require('../src/playwright');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function localPort(){const s=http.createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));const p=s.address().port;await new Promise(r=>s.close(r));return p;}
async function start(project,port,extension){
 const p=spawn(process.execPath,[path.resolve(__dirname,'../bin/synora-web.js'),'studio','--project',project,'--port',String(port),...(extension?['--local-extension',extension]:[])],{stdio:'pipe'});
 let logs='';p.stdout.on('data',x=>logs+=x);p.stderr.on('data',x=>logs+=x);const base='http://127.0.0.1:'+port;
 for(let i=0;i<80;i++){try{const r=await fetch(base+'/api/suites');if(r.ok)return {p,base};}catch{}if(p.exitCode!==null)break;await sleep(100)}
 p.kill();throw new Error('Studio did not start: '+logs.slice(-1200));
}
test('Web Studio generic + project branding, real loopback fixture run and reports', {timeout:120000},async()=>{
 const project=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'synora-web-studio-')),flow=path.join(project,'flows'),suites=path.join(flow,'suites','qa');fs.mkdirSync(suites,{recursive:true});
 const marker=path.join(project,'setup.marker'),extension=path.join(project,'owner.cjs');
 fs.writeFileSync(extension,'module.exports={version:1,preSteps:{prepare:async()=>require("node:fs").writeFileSync('+JSON.stringify(marker)+',"ready")},excel:async(file,report)=>{const W=require('+JSON.stringify(require.resolve('exceljs'))+').Workbook;const w=new W();w.addWorksheet("Verdicts").addRow([JSON.stringify(report)]);await w.xlsx.writeFile(file);}}');
 const target=http.createServer((_q,r)=>{r.setHeader('Content-Type','text/html');r.end('<!doctype html><title>Fixture</title><h1>Fixture ready</h1><button>Confirm</button>')});await new Promise(r=>target.listen(0,'127.0.0.1',r));const url='http://127.0.0.1:'+target.address().port;
 fs.writeFileSync(path.join(flow,'example.yml'),`appId: browser\nname: Example local flow\n---\n- openLink: ${url}\n- assertVisible: Fixture ready\n`);
 fs.writeFileSync(path.join(suites,'smoke.yml'),'name: Demo suite\npreStep: prepare\nowner: qa.owner\nconfig:\n  browser: chromium\ngroups:\n  - name: Fixture\n    flows:\n      - ../../example.yml\n');
 fs.writeFileSync(path.join(flow,'fixture.json'),'{"demo":"synthetic"}');
 fs.symlinkSync(path.join(flow,'example.yml'),path.join(suites,'invalid.yml'));
 let studio,b;
 try{
  studio=await start(project,await localPort(),extension);const {base}=studio;
  const listing=await (await fetch(base+'/api/suites')).json();assert.equal(listing.length,1);const item=listing[0];assert.equal(item.name,'Demo suite');assert.deepEqual(item.owner,['qa.owner']);
  assert.equal((await fetch(base+'/api/data-file?path='+encodeURIComponent('../../fixture.json')+'&suiteId='+encodeURIComponent(item.id))).status,200);
  assert.equal((await fetch(base+'/api/data-file?path='+encodeURIComponent('../../../../etc/passwd')+'&suiteId='+encodeURIComponent(item.id))).status,403);
  assert.equal((await fetch(base+'/api/run',{method:'POST',headers:{Origin:'https://invalid.example','Content-Type':'application/json'},body:JSON.stringify({suiteId:item.id})})).status,403);
  assert.equal((await fetch(base+'/api/run',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({suiteId:item.id,provider:{},initialVars:{private:'fixture'}})})).status,400);
  b=await playwright().chromium.launch({headless:true});const page=await b.newPage({viewport:{width:1440,height:900},colorScheme:'light'});const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(base);await page.locator('.suite-card').first().waitFor();assert.equal(await page.locator('.suite-card').count(),1);assert.match(await page.title(),/Synora Web Studio/);assert.equal(await page.locator('.studio-top-nav').count(),1);
  assert.equal(await page.locator('.suite-owner').count(),1);if(process.env.SYNORA_WEB_VISUAL_OUTPUT){fs.mkdirSync(process.env.SYNORA_WEB_VISUAL_OUTPUT,{recursive:true});await page.screenshot({path:path.join(process.env.SYNORA_WEB_VISUAL_OUTPUT,'web-studio.png')});}
  await page.locator('.suite-card').first().click();await page.locator('#sr-btn-run').waitFor();assert.ok(await page.locator('#w-browser').count());
  const submit=await fetch(base+'/api/run',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({suiteId:item.id,browser:'chromium',screenshot:'off',trace:'off'})});assert.ok([200,202].includes(submit.status),await submit.clone().text());const data=await submit.json(),id=data.id||data.runId;assert.ok(id);
  let state;for(let i=0;i<160;i++){await sleep(150);state=await (await fetch(base+'/api/run/'+id+'/status')).json();if(['done','error'].includes(state.status))break;}assert.equal(state.status,'done');assert.equal(state.exitCode,0);assert.equal(state.summary.passed,1);
  assert.equal((await fetch(base+state.reportHtmlPath)).status,200);const xlsx=await fetch(base+'/api/run/'+id+'/excel');assert.equal(xlsx.status,200);const wb=new(require('exceljs').Workbook)();await wb.xlsx.load(Buffer.from(await xlsx.arrayBuffer()));assert.equal(wb.worksheets[0].name,'Verdicts');assert.equal(JSON.parse(wb.worksheets[0].getCell('A1').text).groups[0].cases[0].passed,true);assert.equal(fs.readFileSync(marker,'utf8'),'ready');
  console.log('fixture run + HTML/Excel PASS');
  const pdf=await fetch(base+'/api/run/'+id+'/pdf',{signal:AbortSignal.timeout(60000)});assert.equal(pdf.status,200);assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0,4).toString(),'%PDF');
  console.log('PDF PASS');
  assert.equal((await fetch(base+'/api/run/'+id+'/allure',{signal:AbortSignal.timeout(60000)})).status,200);
  if(process.env.SYNORA_WEB_VISUAL_OUTPUT)fs.writeFileSync(path.join(process.env.SYNORA_WEB_VISUAL_OUTPUT,'web-example.pdf'),Buffer.from(await (await fetch(base+'/api/run/'+id+'/pdf')).arrayBuffer()));
  console.log('Allure PASS');
  await page.goto(base+'/#/history');await page.getByRole('link',{name:'PDF',exact:true}).first().waitFor();assert.deepEqual(errors,[]);
  await page.setViewportSize({width:320,height:800});await page.goto(base);await page.locator('.suite-card').first().waitFor();assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),true);
  if(process.env.SYNORA_WEB_VISUAL_OUTPUT)await page.screenshot({path:path.join(process.env.SYNORA_WEB_VISUAL_OUTPUT,'web-studio-mobile.png')});
  // Brand configuration independently overrides visible UI; never stored in package.
  const brandProject=fs.mkdtempSync(path.join(os.tmpdir(),'synora-brand-fixture-'));
  try{
   fs.writeFileSync(path.join(brandProject,'synora.config.json'),JSON.stringify({branding:{productName:'Example QA',organizationName:'Synthetic Lab',accent:'#2255AA',footer:'Fixture ownership'}}));
   const branded=await start(brandProject,await localPort());try{await page.goto(branded.base);await page.waitForFunction(()=>document.title==='Example QA Web Studio');assert.match(await page.locator('.syn-sub').innerText(),/Synthetic Lab/i);assert.equal(await page.locator('#synora-brand-footer').innerText(),'Fixture ownership');assert.equal(await page.evaluate(()=>document.documentElement.style.getPropertyValue('--brand')),'#2255AA');}finally{branded.p.kill();}
  }finally{fs.rmSync(brandProject,{recursive:true,force:true});}
 }finally{await b?.close();studio?.p.kill();target.closeAllConnections();await new Promise(r=>target.close(r));fs.rmSync(project,{recursive:true,force:true});}
});
