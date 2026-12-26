#!/usr/bin/env node
'use strict';
// Reproduce the public product screenshots from isolated projects, never execute a suite.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const {spawn} = require('node:child_process');
const {chromium} = require('playwright');
const root = path.resolve(__dirname, '..');
const output = path.join(root, 'docs/screenshots');
const names = ['api', 'web', 'db', 'master', 'mobile'];
const suiteLabels = ['Catalog API contracts','Catalog regression','Data quality checks','Release readiness','Mobile catalog regression'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function freeRange() {
  for (let base = 26100; base < 60000; base += 11) {
    const sockets = [];
    try {
      for (let i = 0; i < 5; i++) {
        const s = net.createServer();
        await new Promise((resolve, reject) => { s.once('error', reject); s.listen(base + i, '127.0.0.1', resolve); });
        sockets.push(s);
      }
      return base;
    } catch {} finally { for (const s of sockets) s.close(); }
  }
  throw Error('No free port range');
}
function fixture(dir, base) {
  for (const name of names) fs.mkdirSync(path.join(dir, name), {mode: 0o700});
  const put = (tool, file, content) => {
    const f = path.join(dir, tool, file);
    fs.mkdirSync(path.dirname(f), {recursive:true,mode:0o700});
    fs.writeFileSync(f, typeof content === 'string' ? content : JSON.stringify(content,null,2), {mode:0o600});
  };
  for (const [collection, requestNames] of [['catalog-contract',['list-products','product-details','search-products']],['orders-contract',['create-order','order-details']]]) {
    const folder = 'automation/' + collection;
    put('api', folder+'/bruno.json', {version:'1',name:collection === 'catalog-contract'?'Catalog API contracts':'Order API contracts',type:'collection',ignore:['node_modules','.git'],synora:{owner:['qa.demo']}});
    put('api', folder+'/environments/synthetic.bru', 'vars {\n  baseUrl: http://127.0.0.1:1\n}\n');
    requestNames.forEach((n,i)=>put('api',folder+'/contracts/'+n+'.bru', 'meta {\n  name: '+n+'\n  type: http\n  seq: '+(i+1)+'\n}\nget {\n  url: {{baseUrl}}/'+n+'\n  body: none\n  auth: none\n}\nassert {\n  res.status: eq 200\n}\n'));
  }
  for (const [file, label] of [['catalog','Browse catalog'],['checkout','Complete checkout'],['search','Search products']]) {
    put('web','flows/'+file+'.yml','appId: browser\nname: '+label+'\n---\n- openLink: "data:text/html,<h1>Fixture ready</h1>"\n- assertVisible: Fixture ready\n');
  }
  put('web','flows/suites/catalog.yml','name: Catalog regression\nowner: qa.demo\nenv: [synthetic]\ngroups:\n  - name: Browse\n    flows:\n      - ../catalog.yml\n      - ../search.yml\n');
  put('web','flows/suites/checkout.yml','name: Checkout smoke\nowner: qa.demo\nenv: [synthetic]\ngroups:\n  - name: Checkout\n    flows:\n      - ../checkout.yml\n');
  put('db','synora.db.json',{connections:{fixture:{driver:'postgres',env:{host:'DEMO_DB_HOST',user:'DEMO_DB_USER',password:'DEMO_DB_PASSWORD',database:'DEMO_DB_NAME'}}}});
  for(const [n,label] of [['catalog-count','Catalog row count'],['order-integrity','Check order integrity'],['unique-keys','Validate unique keys']]) {
    put('db','scripts/quality/'+n+'.sql','-- @db: fixture\n-- '+label+'\nSELECT 1 AS result;\n');
  }
  put('db','suites/quality.yml','name: Data quality checks\nowner: [qa.demo]\nenv: [synthetic]\nscripts:\n  - path: quality/catalog-count.sql\n    label: Catalog row count\n  - path: quality/order-integrity.sql\n    label: Check order integrity\n  - path: quality/unique-keys.sql\n    label: Validate unique keys\n');
  put('master','synora.master.json',{tools:{api:{endpoint:'http://127.0.0.1:'+base},web:{endpoint:'http://127.0.0.1:'+(base+1)},database:{endpoint:'http://127.0.0.1:'+(base+2)},mobile:{endpoint:'http://127.0.0.1:'+(base+4)}},httpOrigins:[],allowSchedules:false});
  put('master','scenarios/release.yml','name: Release readiness\nowner: qa.demo\nenv: [synthetic]\nvars:\n  fixture: ready\nsteps:\n  - id: prepare\n    tool: set\n    with:\n      vars:\n        phase: "${vars.fixture}"\n  - id: wait\n    tool: wait\n    with:\n      seconds: 0\n');
  put('master','scenarios/smoke.yml','name: Pipeline smoke\nowner: qa.demo\nenv: [synthetic]\nsteps:\n  - id: ready\n    tool: wait\n    with:\n      seconds: 0\n');
  for (const [file, label] of [['catalog','Browse catalog'],['checkout','Checkout screen'],['search','Search results']]) {
    put('mobile','flows/'+file+'.yml','version: 1\nid: '+file+'\nname: '+label+'\n---\n- assertVisible:\n    accessibilityId: example-label\n');
  }
  put('mobile','configs/devices.local.yml','version: 1\ndevices:\n  demo-android:\n    platform: android\n    udid: synthetic-serial\n    appId: example.synthetic\n    systemPort: 8201\n');
  put('mobile','configs/environments.local.yml','version: 1\nenvironments:\n  synthetic: {}\n');
  put('mobile','suites/synthetic/catalog.yml','version: 1\nname: Mobile catalog regression\nowner: qa.demo\nconfig:\n  environment: synthetic\n  devices: [demo-android]\n  maxParallel: 1\ngroups:\n  - name: Catalog\n    flows:\n      - file: flows/catalog.yml\n      - file: flows/search.yml\n');
  put('mobile','suites/synthetic/checkout.yml','version: 1\nname: Mobile checkout smoke\nowner: qa.demo\nconfig:\n  environment: synthetic\n  devices: [demo-android]\n  maxParallel: 1\ngroups:\n  - name: Checkout\n    flows:\n      - file: flows/checkout.yml\n');
}
async function main() {
  const base = await freeRange();
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'synora-capture-')));
  const home = path.join(temp,'home'), bin = path.join(temp,'empty-bin');
  fs.mkdirSync(home); fs.mkdirSync(bin);
  let launcher, browser;
  let stopped = false;
  async function cleanup() {
    if (stopped) return;
    stopped = true;
    if (browser) await browser.close().catch(()=>{});
    if (launcher && launcher.exitCode === null) {
      launcher.kill('SIGTERM');
      await Promise.race([new Promise(resolve=>launcher.once('exit',resolve)),sleep(5000)]);
      if (launcher.exitCode===null) launcher.kill('SIGKILL');
    }
    fs.rmSync(temp,{recursive:true,force:true});
  }
  for (const s of ['SIGTERM','SIGINT']) process.once(s,()=>cleanup().finally(()=>process.exit(1)));
  try {
    fixture(temp,base);
    // Minimal environment, no real host tool binaries, credentials or account data.
    launcher = spawn(process.execPath,[path.join(root,'scripts/studio-all.cjs'),'--project',temp,'--base-port',String(base)],{
      cwd:root,env:{HOME:home,TMPDIR:temp,PATH:bin,LANG:'en_US.UTF-8'},stdio:['ignore','pipe','pipe']
    });
    let log='';
    launcher.stdout.on('data',b=>log+=b);
    launcher.stderr.on('data',b=>log+=b);
    for(let i=0; i<150 && !log.includes('All five Synora Studios ready');i++) {
      if(launcher.exitCode!==null) break;
      await sleep(200);
    }
    if(!log.includes('All five Synora Studios ready')) throw Error('Studio startup failed: '+log);
    browser = await chromium.launch({headless:true}).catch(()=>chromium.launch({headless:true,channel:'chrome'}));
    fs.mkdirSync(output,{recursive:true});
    for(let i=0;i<names.length;i++) {
      const name=names[i], origin='http://127.0.0.1:'+(base+i);
      const context=await browser.newContext({viewport:{width:1440,height:900},deviceScaleFactor:1,colorScheme:'light',reducedMotion:'reduce'});
      const page=await context.newPage();
      const problems=[];
      page.on('pageerror',e=>problems.push(e.message));
      // Allow only read-only local Studio assets/API; do not execute suite actions or browse other sites.
      await page.route('**/*',route=>{
        const req=route.request();
        return req.method()==='GET' && req.url().startsWith(origin+'/') ? route.continue() : route.abort();
      });
      await page.goto(origin+'/',{waitUntil:'networkidle'});
      await page.evaluate(()=>document.fonts.ready);
      await page.locator('#sr-main').waitFor({state:'visible',timeout:10000});
      await sleep(1000);
      if(problems.length) throw Error(name+': '+problems.join('; '));
      await page.screenshot({path:path.join(output,name+'-studio.png'),fullPage:false,animations:'disabled'});
      console.log(name+': '+(await page.title())+' — '+(await page.locator('main, #sr-main').first().innerText()).replace(/\s+/g,' ').slice(0,180));
      await page.getByText(suiteLabels[i],{exact:true}).first().click();
      await page.waitForTimeout(1000);
      await page.evaluate(()=>document.fonts.ready);
      if(problems.length) throw Error(name+' detail: '+problems.join('; '));
      await page.screenshot({path:path.join(output,name+'-detail.png'),fullPage:name==='master',animations:'disabled'});
      console.log(name+' detail: '+(await page.locator('#sr-main').innerText()).replace(/\s+/g,' ').slice(0,160));
      if(name==='master') {
        await page.getByText('Luồng chạy · Workflow',{exact:true}).scrollIntoViewIfNeeded();
        await page.evaluate(()=>document.querySelector('#sr-main')?.scrollTo(0,10000));
        await page.screenshot({path:path.join(output,'master-workflow.png'),animations:'disabled'});
      }
      if(name==='web'||name==='mobile') {
        const pages=name==='web'?[['Record','web-recorder']]:[['Flow Studio','mobile-flow-studio'],['Device Lab','mobile-device-lab']];
        for(const [label,file] of pages) {
          await page.getByText(label,{exact:true}).first().click();
          await page.waitForTimeout(1000);
          if(file==='mobile-flow-studio') {
            await page.locator('#env').fill('synthetic');
            await page.locator('#id').fill('DEMO-REC-001');
          }
          await page.evaluate(()=>document.fonts.ready);
          if(problems.length) throw Error(file+': '+problems.join('; '));
          await page.screenshot({path:path.join(output,file+'.png'),fullPage:false,animations:'disabled'});
          console.log(file+': '+(await page.locator('#sr-main').innerText()).replace(/\s+/g,' ').slice(0,160));
        }
      }
      await context.close();
    }
  } finally {await cleanup();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
