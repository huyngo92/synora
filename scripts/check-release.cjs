#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),artifacts=path.join(root,'artifacts');
fs.mkdirSync(artifacts,{recursive:true,mode:0o700});const dir=fs.mkdtempSync(path.join(artifacts,'release-'));fs.chmodSync(dir,0o700);
const result=spawnSync('npm',['pack','--workspaces','--ignore-scripts','--offline','--json','--pack-destination',dir],{cwd:root,encoding:'utf8',maxBuffer:32*1024*1024});
if(result.status!==0)throw new Error('Workspace pack failed: '+(result.stderr||'').slice(0,1000));
const manifests=JSON.parse(result.stdout),files=manifests.map(x=>path.join(dir,x.filename));
const expected=['api','core','db','master','mcp','mobile','studio','web'].map(x=>'@synora-test/'+x).sort();
if(JSON.stringify(manifests.map(x=>x.name).sort())!==JSON.stringify(expected))throw new Error('Unexpected workspace set');
const scan=spawnSync('python3',[path.join(__dirname,'verify_tarballs.py'),...files],{cwd:root,stdio:'inherit'});
if(scan.status!==0){console.error('Release candidate quarantine: '+dir);process.exit(1);}
fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify(manifests.map(x=>({name:x.name,version:x.version,filename:x.filename,integrity:x.integrity,size:x.size,files:x.files.length})),null,2),{mode:0o600});
console.log('Scanned release candidates: '+dir);console.log('No package was published.');
