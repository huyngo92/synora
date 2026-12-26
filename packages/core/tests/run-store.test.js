'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {RunStore}=require('../src/synora-runs');
test('shared queue, history persistence, path and symlink safety',()=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'synora-core-fixture-')),dir=fs.realpathSync(tmp),outside=fs.mkdtempSync(path.join(os.tmpdir(),'synora-core-not-report-')),target=path.join(outside,'untouched.txt');fs.writeFileSync(target,'fixture-only');
 try{
  const launched=[],store=new RunStore({dir,maxParallel:1,launch:e=>launched.push(e.status.id),filesOf:s=>s.targets||[]});store.load();
  assert.throws(()=>store.enqueue({id:'../bad'}));const a=store.enqueue({id:'a'}),b=store.enqueue({id:'b'});assert.deepEqual(launched,['a']);assert.equal(b.status.status,'queued');assert.equal(store.cancelQueued(b),true);
  fs.symlinkSync(target,store.logFile('a'));store.append(a,'safe synthetic log');a.status.status='done';store.finish(a);assert.equal(fs.readFileSync(target,'utf8'),'fixture-only');assert.equal(store.delete('a'),'unsafe');
  fs.unlinkSync(store.logFile('a'));a.targets=[target];a.status.targets=[target];assert.equal(store.delete('a'),'unsafe');assert.equal(fs.readFileSync(target,'utf8'),'fixture-only');
  fs.unlinkSync(store.historyFile);fs.symlinkSync(target,store.historyFile);store.persist();assert.equal(fs.readFileSync(target,'utf8'),'fixture-only');
 }finally{fs.rmSync(dir,{recursive:true,force:true});fs.rmSync(outside,{recursive:true,force:true});}
});
