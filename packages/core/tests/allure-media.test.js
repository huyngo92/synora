'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createLocalEvidence,writeAllure,generateAllure}=require('../src/synora-allure');
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jvLsAAAAASUVORK5CYII=','base64');
function setup(t){const dir=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'allure-media-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const capture=path.join(dir,'capture'),report=path.join(dir,'report');fs.mkdirSync(capture);fs.mkdirSync(report);fs.writeFileSync(path.join(capture,'image.png'),png);return {dir,capture,report};}
const item=(media)=>({id:'fixture',name:'Fixture',status:'passed',media,attachments:[{kind:'execution-log',entries:[{operation:'click',status:'passed',step:1,password:'must-not-leak'}]}]});
const image={kind:'screenshot',path:'image.png'};
function results(report,id){const run=path.join(report,'allure',id),resultDir=path.join(run,'allure-results'),file=fs.readdirSync(resultDir).find(x=>x.endsWith('-result.json'));return {run,resultDir,file:path.join(resultDir,file),data:JSON.parse(fs.readFileSync(path.join(resultDir,file),'utf8'))};}
test('opaque capability required; valid bounded native attachment and sanitized JSON',async t=>{
 const {capture,report}=setup(t);const capability=createLocalEvidence({root:capture});
 for(const [id,fake] of [['absent',undefined],['fake',JSON.parse(JSON.stringify(capability))],['json',{root:capture}]]){
  assert.equal(writeAllure(report,id,'web',[item([image])],{},fake),true);
  assert.equal(results(report,id).data.attachments.length,1);
 }
 assert.equal(writeAllure(report,'valid','web',[item([image])],{},capability),true);
 const r=results(report,'valid');const attachments=r.data.attachments;assert.equal(attachments.length,2);assert.equal(attachments[1].type,'image/png');
 assert.deepEqual(fs.readFileSync(path.join(r.resultDir,attachments[1].source)),png);
 assert.equal(JSON.stringify(r.data).includes(capture),false);
 assert.equal(fs.readFileSync(path.join(r.resultDir,attachments[0].source),'utf8').includes('must-not-leak'),false);
 const html=await generateAllure(report,'valid');assert.equal(fs.statSync(html).isFile(),true);assert.ok(fs.statSync(html).size>1000);assert.ok(fs.readFileSync(html,'utf8').includes(png.toString('base64')));
});
test('invalid type/magic, path escape, symlink/hardlink, file and record caps',t=>{
 const {dir,capture,report}=setup(t);const capability=createLocalEvidence({root:capture});
 fs.writeFileSync(path.join(dir,'outside.png'),png);fs.writeFileSync(path.join(capture,'fake.png'),'not PNG');fs.writeFileSync(path.join(capture,'big.png'),Buffer.concat([png,Buffer.alloc(8_000_000)]));
 fs.linkSync(path.join(dir,'outside.png'),path.join(capture,'hard.png'));
 if(process.platform!=='win32')fs.symlinkSync(path.join(dir,'outside.png'),path.join(capture,'link.png'));
 for(const [i,media] of [{kind:'screenshot',path:'../outside.png'},{kind:'screenshot',path:path.join(dir,'outside.png')},{kind:'screenshot',path:'hard.png'},{kind:'screenshot',path:'link.png'},{kind:'screenshot',path:'fake.png'},{kind:'screenshot',path:'big.png'},{kind:'video',path:'image.png'},{kind:'screenshot',path:'image.png',extra:true}].entries()){
  assert.equal(writeAllure(report,'invalid'+i,'web',[item([media])],{},capability),true);assert.equal(results(report,'invalid'+i).data.attachments.length,1);
 }
 assert.equal(writeAllure(report,'caps','web',Array.from({length:20},()=>item([image,image,image,image])),{},capability),true);
 assert.equal(fs.readdirSync(results(report,'caps').resultDir).filter(f=>f.endsWith('.png')).length,32);
});
test('tampered binary and forged reference fail report generation, unchanged JSON-only results still valid',async t=>{
 const {capture,report}=setup(t);const capability=createLocalEvidence({root:capture});
 assert.equal(writeAllure(report,'tamper','web',[item([image])],{},capability),true);let r=results(report,'tamper');
 fs.appendFileSync(path.join(r.resultDir,r.data.attachments[1].source),'wrong');await assert.rejects(generateAllure(report,'tamper'),/Allure 3 unavailable/);
 assert.equal(writeAllure(report,'forged','web',[item([])],{}),true);r=results(report,'forged');
 r.data.attachments.push({name:'Screenshot',type:'image/png',source:'../secret.png'});fs.writeFileSync(r.file,JSON.stringify(r.data));await assert.rejects(generateAllure(report,'forged'),/Allure 3 unavailable/);
 assert.equal(writeAllure(report,'plain','web',[item([])],{}),true);assert.ok(await generateAllure(report,'plain'));
});


test('aggregate byte cap is independent of per-file and per-record limits',t=>{
 const {capture,report}=setup(t);const cap=createLocalEvidence({root:capture});const big=path.join(capture,'bounded.png');fs.writeFileSync(big,png);fs.truncateSync(big,8_000_000);
 const media={kind:'screenshot',path:'bounded.png'};assert.equal(writeAllure(report,'budget','web',Array.from({length:9},()=>item([media])),{},cap),true);
 const r=results(report,'budget'),files=fs.readdirSync(r.resultDir).filter(f=>f.endsWith('.png'));assert.equal(files.length,8);assert.equal(files.reduce((sum,f)=>sum+fs.statSync(path.join(r.resultDir,f)).size,0),64_000_000);
});
