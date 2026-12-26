#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net'),{spawn}=require('node:child_process');
const {defaultProject}=require('@synora-test/core/studio-project');
const root=path.resolve(__dirname,'..'),tools=['api','web','db','master','mobile'],args=process.argv.slice(2);
function take(key){const i=args.indexOf(key);if(i<0)return;const v=args[i+1];if(!v||v.startsWith('--'))throw Error(key+' requires a value');args.splice(i,2);return v;}
function flag(key){const i=args.indexOf(key);if(i<0)return false;args.splice(i,1);return true;}
function available(port){return new Promise((resolve,reject)=>{const s=net.createServer();s.on('error',reject);s.listen(port,'127.0.0.1',()=>s.close(resolve));});}
function write(dir,file,text){const p=path.join(dir,file);fs.mkdirSync(path.dirname(p),{recursive:true,mode:0o700});fs.writeFileSync(p,text,{mode:0o600});}
function demoProjects(dir,ports){
 for(const tool of tools)fs.mkdirSync(path.join(dir,tool),{recursive:true,mode:0o700});
 write(path.join(dir,'api'),'automation/demo/bruno.json',JSON.stringify({version:'1',name:'Demo API collection',type:'collection',ignore:['node_modules','.git']}));
 write(path.join(dir,'api'),'automation/demo/fixture.bru','meta {\n  name: Demo request\n  type: http\n  seq: 1\n}\nget {\n  url: http://127.0.0.1:1/fixture\n  body: none\n  auth: none\n}\n');
 write(path.join(dir,'web'),'flows/example.yml','appId: browser\nname: Demo browser flow\n---\n- openLink: "data:text/html,<h1>Fixture ready</h1>"\n- assertVisible: Fixture ready\n');
 write(path.join(dir,'web'),'flows/suites/demo.yml','name: Demo Web suite\nowner: qa.demo\nenv: [synthetic]\ngroups:\n  - name: Example\n    flows:\n      - ../example.yml\n');
 write(path.join(dir,'db'),'synora.db.json','{"connections":{}}');
 fs.mkdirSync(path.join(dir,'db','suites'),{recursive:true});
 write(path.join(dir,'master'),'synora.master.json',JSON.stringify({tools:{api:{endpoint:'http://127.0.0.1:'+ports.api},web:{endpoint:'http://127.0.0.1:'+ports.web},database:{endpoint:'http://127.0.0.1:'+ports.db},mobile:{endpoint:'http://127.0.0.1:'+ports.mobile}},httpOrigins:[],allowSchedules:false}));
 write(path.join(dir,'master'),'scenarios/demo.yml','name: Demo orchestration\nsteps:\n  - id: pause\n    tool: wait\n    with:\n      seconds: 0\n');
 write(path.join(dir,'mobile'),'flows/example.yml','version: 1\nid: example\nname: Demo screen\n---\n- assertVisible:\n    accessibilityId: example-label\n');
 write(path.join(dir,'mobile'),'configs/devices.local.yml','version: 1\ndevices:\n  example-device:\n    platform: android\n    udid: synthetic-serial\n    appId: example.synthetic\n    systemPort: 8201\n');
 write(path.join(dir,'mobile'),'configs/environments.local.yml','version: 1\nenvironments:\n  synthetic: {}\n');
 write(path.join(dir,'mobile'),'suites/synthetic/demo.yml','version: 1\nname: Demo Mobile suite\nconfig:\n  environment: synthetic\n  devices: [example-device]\n  maxParallel: 1\ngroups:\n  - name: Example\n    flows:\n      - file: flows/example.yml\n');
}
async function ready(url){
 for(let i=0;i<100;i++){try{const r=await fetch(url,{signal:AbortSignal.timeout(1000)});if(r.ok&&(await r.text()).toLowerCase().includes('synora'))return;}catch{}await new Promise(r=>setTimeout(r,200));}
 throw Error('Studio not ready: '+url);
}
async function main(){
 const demo=flag('--demo'),project=take('--project'),base=Number(take('--base-port')||7733),help=flag('--help');
 if(help){console.log('npm run studio:all (private persistent local workspaces)\nnpm run studio:all -- --demo\nnpm run studio:all -- --project <consumer-root> [--base-port 7733]\nConsumer root must contain api/, web/, db/, master/, mobile/.');return;}
 if((demo&&project)||args.length||!Number.isInteger(base)||base<1024||base>65531)throw Error('Use either --demo or --project <consumer-root>, or neither for local starter workspaces. Optional --base-port 7733.');
 const ports=Object.fromEntries(tools.map((t,i)=>[t,base+i]));
 for(const port of Object.values(ports))try{await available(port)}catch{throw Error('Port '+port+' unavailable; no studios started.')}
 let folder;
 if(demo)folder=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'synora-studio-demo-')));
 else if(project)folder=fs.realpathSync(project);
 else {for(const tool of tools){const dir=defaultProject(tool,path.join(root,'packages',tool));if(folder&&path.dirname(dir)!==folder)throw Error('Starter workspace mismatch');folder=path.dirname(dir);}}
 if(demo)demoProjects(folder,ports);
 for(const name of tools){const dir=path.join(folder,name);if(!fs.existsSync(dir)||!fs.statSync(dir).isDirectory()||fs.realpathSync(dir)!==dir)throw Error('Missing or unsafe project subdirectory: '+name);}
 const children=[],logs=new Map();let stopping=false;
 function stop(){if(stopping)return;stopping=true;
  for(const p of children)if(p.exitCode===null)p.kill('SIGTERM');
  if(demo)setTimeout(()=>{try{fs.rmSync(folder,{recursive:true,force:true})}catch{}},300).unref();
 }
 for(const sig of ['SIGINT','SIGTERM'])process.on(sig,stop);
 for(const name of tools){
  const entry=path.join(root,'packages',name,'studio','index.js');
  const p=spawn(process.execPath,[entry,'--project',path.join(folder,name),'--port',String(ports[name])],{stdio:['ignore','pipe','pipe']});
  children.push(p);
  const note=chunk=>logs.set(name,((logs.get(name)||'')+chunk.toString()).slice(-1500));
  p.stdout.on('data',note);p.stderr.on('data',note);p.on('error',e=>{console.error(name+': '+e.message);stop();process.exitCode=1;});p.on('exit',(code)=>{if(!stopping){console.error(name+' exited: '+code+' '+(logs.get(name)||''));stop();process.exitCode=1;}});
 }
 try{await Promise.all(tools.map(t=>ready('http://127.0.0.1:'+ports[t]+'/')));}
 catch(e){stop();throw e;}
 console.log('All five Synora Studios ready'+(demo?' (temporary synthetic demo; no tests run)':project?'':' (private local starter workspaces; no tests run)'));
 if(!demo&&!project)console.log('Local workspace: '+folder);
 for(const t of tools)console.log(t.padEnd(8)+' http://127.0.0.1:'+ports[t]);
 console.log('Press Ctrl+C to stop only these Studio processes.');
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
