'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http'),{spawn,spawnSync}=require('node:child_process');
const bin=path.resolve(__dirname,'../bin/synora-api.js');
test('native CLI discovers collection, runs real Bruno, preserves normalized artifacts and invokes approved Excel extension',{timeout:90000},async t=>{
 if(spawnSync('bru',['--version'],{timeout:15000}).status!==0){t.skip('Bruno CLI unavailable');return;}
 const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'synora-api-cli-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const dir=path.join(root,'collections','fixture');fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'bruno.json'),JSON.stringify({version:'1',name:'Fixture',type:'collection'}));
 const target=http.createServer((_q,r)=>r.end('SECRET_FIXTURE_RESPONSE'));await new Promise(r=>target.listen(0,'127.0.0.1',r));t.after(()=>{target.closeAllConnections();target.close();});
 fs.writeFileSync(path.join(dir,'health.bru'),'meta {\n name: Health\n type: http\n seq: 1\n}\nget {\n url: http://127.0.0.1:'+target.address().port+'/health\n body: none\n auth: none\n}\nassert {\n res.status: eq 200\n}\n');
 const ext=path.join(root,'owner.cjs');fs.writeFileSync(ext,'module.exports={version:1,excel:async(file,data)=>{const W=require('+JSON.stringify(require.resolve('exceljs'))+').Workbook;const w=new W();w.addWorksheet("Verdicts").addRow([JSON.stringify(data)]);await w.xlsx.writeFile(file);}}');
 const list=spawnSync(process.execPath,[bin,'list','--project',root],{encoding:'utf8'});assert.equal(list.status,0,list.stderr);const id=JSON.parse(list.stdout)[0].id;
 const c=spawn(process.execPath,[bin,'run','--project',root,'--collection-id',id,'--environment','','--local-extension',ext],{stdio:['ignore','pipe','pipe']});let out='',err='';c.stdout.on('data',x=>out+=x);c.stderr.on('data',x=>err+=x);assert.equal(await new Promise(r=>c.once('close',r)),0,err);const r=JSON.parse(out);assert.equal(r.pass,true);assert.equal(r.excelFormat,'custom');
 const reportDir=path.join(root,r.reportDir);for(const f of ['report.json','report.html','run.json'])assert.doesNotMatch(fs.readFileSync(path.join(reportDir,f),'utf8'),/SECRET_FIXTURE_RESPONSE/);
 const wb=new(require('exceljs').Workbook)();await wb.xlsx.readFile(path.join(reportDir,'report.xlsx'));assert.equal(wb.worksheets[0].name,'Verdicts');assert.doesNotMatch(wb.worksheets[0].getCell('A1').text,/SECRET_FIXTURE_RESPONSE/);
 assert.notEqual(spawnSync(process.execPath,[bin,'run','--project',root,'--collection-id',id,'--environment','','--insecure','true'],{encoding:'utf8'}).status,0);
});
