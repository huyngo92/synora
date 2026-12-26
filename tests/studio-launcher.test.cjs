'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),net=require('node:net'),path=require('node:path'),{spawn}=require('node:child_process');
const root=path.resolve(__dirname,'..'),names=['api','web','db','master','mobile'];
async function range(){for(let base=25000;base<60000;base+=11){const sockets=[];try{for(let i=0;i<5;i++){const s=net.createServer();await new Promise((resolve,reject)=>{s.once('error',reject);s.listen(base+i,'127.0.0.1',resolve)});sockets.push(s)}return base}catch{}finally{for(const s of sockets)s.close()}}throw Error('No free ports')}
test('five independent Studio entrypoints boot together in temporary demo projects', {timeout:90000},async()=>{
 const base=await range(),child=spawn(process.execPath,[path.join(root,'scripts/studio-all.cjs'),'--demo','--base-port',String(base)],{stdio:'pipe'});let log='';child.stdout.on('data',v=>log+=v);child.stderr.on('data',v=>log+=v);
 try{
  for(let i=0;i<150&&!log.includes('All five Synora Studios ready');i++){if(child.exitCode!==null)break;await new Promise(r=>setTimeout(r,200))}
  assert.match(log,/All five Synora Studios ready/,log);
  for(let i=0;i<5;i++){const origin='http://127.0.0.1:'+(base+i);const html=await fetch(origin+'/');assert.equal(html.status,200,names[i]);assert.match(await html.text(),/Synora/i);const css=await fetch(origin+'/synora-ui/synora-legacy.css');assert.equal(css.status,200,names[i]+' shared legacy');}
 }finally{child.kill('SIGTERM');await new Promise(r=>{if(child.exitCode!==null)return r();child.once('exit',r)})}
});
