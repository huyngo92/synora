const assert=require('node:assert/strict'),test=require('node:test'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'synora-vysor-test-')));
process.env.SYNORA_PROJECT_ROOT=root;
function file(name,body){const target=path.join(root,name);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,body);}
file('flows/demo.yml','version: 1\nid: demo\nname: Synthetic demo\n---\n- assertVisible:\n    accessibilityId: demo-label\n');
file('configs/environments.local.yml','version: 1\nenvironments:\n  synthetic: {}\n');
file('configs/devices.local.yml','version: 1\ndevices: {}\n');
const {createApp}=require('../dist/tools/src/server');
const {profileSchema}=require('../dist/src/schema/model');
const {acquire,isDeviceLeased,inspectDeviceLease}=require('../dist/src/session/lease');
const baseProfile={platform:'android',udid:'SYNTHETIC-DEMO-123',appId:'example.synthetic.android',systemPort:8228,allowLiveView:true,allowVysor:true,allowVysorSyntheticIframe:true};
const fixtureProfile=(overrides={})=>profileSchema.parse({...baseProfile,...overrides});
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function studio(t,{profiles,runGate}={}){
 const ps=profiles||{'demo':fixtureProfile()},leases=fs.mkdtempSync(path.join(root,'leases-'));
 let connection='USB',runs=0,captures=0,leasedCount=0,released=0;
 const app=createApp({profiles:()=>ps,profile:id=>{if(!Object.hasOwn(ps,id))throw Error('missing');return ps[id];},
   diagnose:async()=>({transport:'online',driver:'installed',guidance:[]}),
   deviceInfo:async p=>({model:'Synthetic test device',version:'1',connection:p.platform==='ios'?'physical / WDA':connection}),
   ready:async()=>true,discoverDevices:async()=>[],discoverCandidates:async()=>[],
   leased:p=>isDeviceLeased(p,leases),leaseState:p=>inspectDeviceLease(p,leases),
   acquireViewerLease:p=>{const l=acquire(p,leases);leasedCount++;return {release(){released++;l.release()}}},
   capturePreview:async()=>{captures++;return {contentType:'image/png',bytes:Buffer.from('synthetic-frame')}},
   run:async opts=>{runs++;if(runGate)await runGate;return {runId:opts.runId,name:'Synthetic demo',flowId:'demo',device:opts.device,environment:'synthetic',status:'passed',startedAt:new Date().toISOString(),endedAt:new Date().toISOString(),sourceHash:'fixture',steps:[]}},
   open:async()=>{throw Error('Native recorder must not open in test')},
 });
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 t.after(()=>new Promise(r=>server.close(r)));const origin='http://127.0.0.1:'+server.address().port;
 async function req(route,body){const r=await fetch(origin+route,body===undefined?{}:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});return {status:r.status,data:(r.headers.get('content-type')||'').includes('application/json')?await r.json():await r.text()};}
 const viewer='/api/lab/demo/vysor/viewer/';
 return {origin,req,viewer,ps,leases,get runs(){return runs},get captures(){return captures},get acquired(){return leasedCount},get released(){return released},setConnection:v=>{connection=v}};
}
test('Vysor default off, explicit generic link only, Android USB separate iframe approval and stable serial disclosure',async t=>{
 const s=await studio(t,{profiles:{demo:fixtureProfile({allowVysor:undefined,allowVysorSyntheticIframe:undefined})}});
 let r=await s.req('/api/lab/status');assert.equal(r.status,200);
 assert.ok(!JSON.stringify(r.data).includes(baseProfile.udid));assert.equal(r.data.devices[0].vysor.externalAllowed,false);
 assert.notEqual((await s.req('/api/lab/demo/vysor/external',{confirm:true})).status,200);
 s.ps.demo=fixtureProfile({allowVysorSyntheticIframe:false});r=await s.req('/api/lab/demo/vysor/external',{confirm:true});
 assert.deepEqual(r.data,{url:'https://app.vysor.io/#/',requiresDesktop:false});assert.equal(r.status,200);
 assert.notEqual((await s.req(s.viewer+'open',{confirmSyntheticDemo:true})).status,201);
 s.ps.demo=fixtureProfile({platform:'ios',udid:'SYNTHETIC-IOS',systemPort:undefined,wdaLocalPort:8230,mjpegServerPort:8231});
 r=await s.req('/api/lab/demo/vysor/external',{confirm:true});assert.deepEqual(r.data,{url:'https://app.vysor.io/#/',requiresDesktop:true});
 assert.notEqual((await s.req(s.viewer+'open',{confirmSyntheticDemo:true})).status,201);
 s.ps.demo=fixtureProfile();s.setConnection('Wi-Fi / ADB');
 assert.notEqual((await s.req(s.viewer+'open',{confirmSyntheticDemo:true})).status,201);
 s.setConnection('USB');
 assert.notEqual((await s.req(s.viewer+'open',{confirmSyntheticDemo:false})).status,201);
 assert.notEqual((await s.req(s.viewer+'open',{confirmSyntheticDemo:true,url:'https://evil.example'})).status,201);
 r=await s.req(s.viewer+'open',{confirmSyntheticDemo:true});assert.equal(r.status,201);assert.equal(r.data.url,'https://app.vysor.io/#/device/SYNTHETIC-DEMO-123');
 assert.match(r.data.token,/^[a-f0-9-]{36}$/);assert.equal(s.acquired,1);
 const status=await s.req('/api/lab/status');assert.ok(!JSON.stringify(status.data).includes('SYNTHETIC-DEMO-123'));assert.ok(!JSON.stringify(status.data).includes(r.data.token));
 assert.equal(status.data.devices[0].owner.kind,'viewer');assert.equal(status.data.devices[0].vysor.viewerOpen,true);
 assert.notEqual((await s.req(s.viewer+'close',{token:'a'.repeat(8)+'-aaaa-aaaa-aaaa-'+'a'.repeat(12)})).status,200);assert.equal(s.released,0);
 assert.equal((await s.req(s.viewer+'close',{token:r.data.token})).status,200);assert.equal(s.released,1);assert.equal(isDeviceLeased(s.ps.demo,s.leases),false);
});
test('Viewer holds real temporary disk lease and scheduler until explicit close, denies native frames, Recorder, alias and later queued runs',async t=>{
 let releaseRun;const runGate=new Promise(r=>{releaseRun=r});t.after(()=>releaseRun());
 const s=await studio(t,{profiles:{demo:fixtureProfile(),alias:fixtureProfile()},runGate});
 assert.equal((await s.req(s.viewer+'open',{confirmSyntheticDemo:true})).status,201);
 assert.ok(isDeviceLeased(s.ps.demo,s.leases));
 assert.notEqual((await s.req('/api/lab/alias/vysor/viewer/open',{confirmSyntheticDemo:true})).status,201);
 assert.notEqual((await s.req('/api/lab/demo/vysor/external',{confirm:true})).status,200);
 assert.equal((await s.req('/api/lab/demo/frame')).status,409);assert.equal(s.captures,0);
 assert.notEqual((await s.req('/api/record/start',{device:'demo',env:'synthetic'})).status,200);
 const submitted=await s.req('/api/run',{flow:'demo.yml',device:'demo',env:'synthetic'});assert.equal(submitted.status,202);
 const status=await s.req('/api/lab/status');assert.equal(status.data.runs.find(r=>r.id===submitted.data.runId).status,'queued');assert.equal(status.data.devices.find(d=>d.id==='demo').vysor.shouldClose,true);assert.equal(s.runs,0);
 // Revoking permission does not release a potentially still-open iframe.
 s.ps.demo=fixtureProfile({allowVysor:false,allowVysorSyntheticIframe:false});
 assert.ok((await s.req('/api/lab/status')).data.vysorHeld.includes('demo'));assert.equal(s.released,0);
 assert.notEqual((await s.req(s.viewer+'open',{confirmSyntheticDemo:true})).status,201);
 assert.equal((await s.req(s.viewer+'close',{confirmAllViewersClosed:true})).status,200);
 for(let i=0;i<50&&s.runs===0;i++)await delay(20);
 assert.equal(s.runs,1);assert.equal(s.released,1);
 // New opens blocked while the fake run is active.
 s.ps.demo=fixtureProfile();assert.notEqual((await s.req('/api/lab/demo/vysor/external',{confirm:true})).status,200);releaseRun();
});
test('Removed profile retains viewer lease, explicit recovered close works by opaque old profile ID',async t=>{
 const s=await studio(t);assert.equal((await s.req(s.viewer+'open',{confirmSyntheticDemo:true})).status,201);
 delete s.ps.demo;
 const state=await s.req('/api/lab/status');assert.deepEqual(state.data.vysorHeld,['demo']);assert.equal(s.released,0);
 assert.equal((await s.req(s.viewer+'close',{confirmAllViewersClosed:true})).status,200);assert.equal(s.released,1);
});
test('Device Lab browser: Native default, explicit Vysor, synthetic iframe locally intercepted, close releases lease',async t=>{
 const s=await studio(t);const {chromium}=require('playwright');const launch={headless:true,args:['--disable-background-networking','--disable-sync','--no-first-run']};let browser;try{browser=await chromium.launch({...launch,channel:'chrome'})}catch{browser=await chromium.launch(launch)};t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:1440,height:980}});const blocked=[];
 await page.route('**/*',async route=>{const u=new URL(route.request().url());if(u.origin===s.origin)return route.continue();blocked.push(u.origin);return route.abort();});
 await page.goto(s.origin+'/#/p/device-lab');
 await page.getByRole('button',{name:'Chi tiết demo',exact:true}).waitFor({timeout:15000});await page.getByRole('tab',{name:'Preview'}).click();
 const select=page.getByLabel('Live View provider');assert.equal(await select.inputValue(),'native');assert.equal(await page.locator('.lab-vysor-frame').count(),0);
 await select.selectOption('vysor');
 await page.getByRole('button',{name:'Mở iframe Android synthetic'}).click();
 await page.getByRole('button',{name:'Mở synthetic iframe',exact:true}).click();
 const frame=page.locator('.lab-vysor-frame');await frame.waitFor({timeout:5000});
 assert.equal(await frame.getAttribute('src'),'https://app.vysor.io/#/device/SYNTHETIC-DEMO-123');assert.equal(await frame.getAttribute('referrerpolicy'),'no-referrer');
 assert.equal(s.acquired,1);
 await page.getByRole('button',{name:'Đóng iframe và giải phóng lease',exact:true}).click();
 await frame.waitFor({state:'detached'});for(let i=0;i<50&&s.released===0;i++)await delay(20);assert.equal(s.released,1);
 assert.ok(blocked.every(o=>['https://app.vysor.io','https://fonts.googleapis.com','https://fonts.gstatic.com'].includes(o)),JSON.stringify(blocked));
});
test.after(()=>fs.rmSync(root,{recursive:true,force:true}));
