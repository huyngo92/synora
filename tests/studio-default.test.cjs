'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),crypto=require('node:crypto'),{spawn,spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),names=['api','web','db','master','mobile'];
const {studioArgs,defaultProject}=require('@synora-test/core/studio-project');
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
function temporary(t){const folder=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'synora-default-test-')));t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));return folder;}
function env(folder){const {SYNORA_AI_FULL_POLICY,...rest}=process.env;return {...rest,SYNORA_STUDIO_WORKSPACE_ROOT:folder};}
async function portRange(){for(let base=26000;base<60000;base+=11){const sockets=[];try{for(let i=0;i<5;i++){const s=net.createServer();await new Promise((resolve,reject)=>{s.once('error',reject);s.listen(base+i,'127.0.0.1',resolve)});sockets.push(s)}return base}catch{}finally{for(const s of sockets)s.close()}}throw Error('No free ports')}
async function ready(child,port){for(let i=0;i<130;i++){if(child.exitCode!==null)throw Error('Studio exited: '+child.exitCode);try{const r=await fetch('http://127.0.0.1:'+port+'/api/ai/identity',{signal:AbortSignal.timeout(700)});if(r.ok)return await r.json();}catch{}await new Promise(r=>setTimeout(r,150));}throw Error('Studio did not boot');}
async function stop(child){
 if(child.exitCode!==null)return;
 try{process.kill(-child.pid,'SIGTERM')}catch{child.kill('SIGTERM');}
 await new Promise(resolve=>{const t=setTimeout(()=>{try{process.kill(-child.pid,'SIGKILL')}catch{}resolve()},3000);t.unref();child.once('exit',()=>{clearTimeout(t);resolve()});});
}
test('starter workspace is private, persistent, isolated; explicit project/help win',t=>{
 const dir=temporary(t),previous=process.env.SYNORA_STUDIO_WORKSPACE_ROOT;process.env.SYNORA_STUDIO_WORKSPACE_ROOT=dir;
 try{
  const p=defaultProject('web',path.join(root,'packages/web'));assert.equal(p,path.join(dir,'web'));
  const f=path.join(p,'flows/example.yml');fs.writeFileSync(f,'operator retained content');
  assert.equal(defaultProject('web',path.join(root,'packages/web')),p);assert.equal(fs.readFileSync(f,'utf8'),'operator retained content');
  assert.equal(fs.statSync(p).mode&0o077,0);
  assert.deepEqual(studioArgs('web',path.join(root,'packages/web'),['--project','/explicit']).args,['--project','/explicit']);
  assert.deepEqual(studioArgs('web',path.join(root,'packages/web'),['--project=/explicit']).args,['--project','/explicit']);
  assert.throws(()=>studioArgs('web',path.join(root,'packages/web'),['--project','--port','3210']),/requires/);
  assert.equal(studioArgs('api',path.join(root,'packages/api'),['--help']).help,true);assert.ok(!fs.existsSync(path.join(dir,'api')));
  fs.symlinkSync(p,path.join(dir,'db'));assert.throws(()=>defaultProject('db',path.join(root,'packages/db')),/Unsafe/);
 }finally{if(previous===undefined)delete process.env.SYNORA_STUDIO_WORKSPACE_ROOT;else process.env.SYNORA_STUDIO_WORKSPACE_ROOT=previous;}
});
test('npm workspace tasks without --project boot all five actual Studios on separate starters', {timeout:90000},async t=>{
 const folder=temporary(t),base=await portRange(),children=[],logs=new Map();
 try{
  for(const [i,e] of names.entries()){
   // Reproduces the VS Code npm task command, except isolated test port and starter root.
   const p=spawn('npm',['run','studio','--','--port',String(base+i)],{cwd:path.join(root,'packages',e),env:env(folder),stdio:'pipe',detached:true});
   children.push(p);p.stdout.on('data',v=>logs.set(e,(logs.get(e)||'')+v));p.stderr.on('data',v=>logs.set(e,(logs.get(e)||'')+v));
  }
  await Promise.all(names.map(async(e,i)=>{
   try{const state=await ready(children[i],base+i);assert.equal(state.engine,e);assert.equal(state.projectFingerprint,hash(path.join(folder,e)));assert.match(logs.get(e)||'',/local workspace/);}
   catch(error){throw Error(e+': '+error.message+' '+(logs.get(e)||''));}
  }));
 }finally{await Promise.all(children.map(stop));}
});
test('root studio alias opens all persistent starter projects without --project or --demo', {timeout:90000}, async t=>{
 const folder=temporary(t),base=await portRange();
 const child=spawn('npm',['run','studio','--','--base-port',String(base)],{cwd:root,env:env(folder),stdio:'pipe',detached:true});
 let logs='';child.stdout.on('data',v=>logs+=v);child.stderr.on('data',v=>logs+=v);
 try{
  for(const [i,e] of names.entries()){
   try{const state=await ready(child,base+i);assert.equal(state.engine,e);assert.equal(state.projectFingerprint,hash(path.join(folder,e)));}
   catch(error){throw Error(e+': '+error.message+' '+logs);}
  }
 }finally{await stop(child);}
 assert.ok(fs.existsSync(path.join(folder,'web','flows','example.yml')));
});
