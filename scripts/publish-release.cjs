#!/usr/bin/env node
'use strict';
// Run only in protected GitHub Actions npm-release environment after all checks.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process');
const dir=path.resolve(process.argv[2]||''),version=process.argv[3],order=['core','studio','api','web','db','mobile','master','mcp'];
if(process.env.GITHUB_ACTIONS!=='true'||process.env.SYNORA_PUBLISH_APPROVED!=='yes'||!/^\d+\.\d+\.\d+$/.test(version||'')||!process.argv[2])throw Error('Protected release workflow and explicit stable version required');
const rows=JSON.parse(fs.readFileSync(path.join(dir,'manifest.json'),'utf8'));
if(rows.length!==order.length||!order.every(n=>rows.some(r=>r.name==='@synora-test/'+n&&r.version===version)))throw Error('Release manifest version or package mismatch');
const files=order.map(n=>{
 const row=rows.find(r=>r.name==='@synora-test/'+n);
 if(row.filename!=='synora-test-'+n+'-'+version+'.tgz')throw Error('Unexpected tarball name');
 const file=path.join(dir,row.filename),sri='sha512-'+crypto.createHash('sha512').update(fs.readFileSync(file)).digest('base64');
 if(sri!==row.integrity)throw Error('Tarball integrity mismatch');
 return {...row,file};
});
const scan=spawnSync('python3',[path.join(__dirname,'verify_tarballs.py'),...files.map(x=>x.file)],{stdio:'inherit'});
if(scan.status!==0)throw Error('Release scan failed');
// Preflight all versions before uploading any. Retry only skips versions with identical integrity.
const pending=[];
for(const r of files){
 const query=spawnSync('npm',['view',r.name+'@'+version,'dist.integrity','--json','--registry=https://registry.npmjs.org/'],{encoding:'utf8'});
 if(query.status===0){if(JSON.parse(query.stdout)!==r.integrity)throw Error('Version already exists with different integrity: '+r.name);continue;}
 if(!/E404/.test(query.stderr))throw Error('Registry preflight failed: '+r.name);
 pending.push(r);
}
for(const r of pending){
 const out=spawnSync('npm',['publish',r.file,'--access','public','--ignore-scripts','--registry=https://registry.npmjs.org/'],{stdio:'inherit'});
 if(out.status!==0)throw Error('Publish stopped at '+r.name+'; inspect registry before retry');
}
console.log('Release complete; published '+pending.length+' new package versions.');
