'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {readBranding,brandingScript}=require('@synora-test/core/config');
const {assetDir,mountStudio}=require('../src');
test('generic brand has no private data; custom tool label and project logo are constrained',()=>{
 const t=fs.mkdtempSync(path.join(os.tmpdir(),'synora-brand-'));
 try{
  const b=readBranding(t);assert.equal(b.productName,'Synora');const js=brandingScript(b,{toolLabel:'API Studio',engineLabel:'Bruno'});assert.ok(js.includes('API Studio'));assert.ok(js.includes('Bruno'));assert.ok(!js.includes(t));assert.ok(fs.existsSync(path.join(assetDir,'synora-legacy.css')));
  fs.writeFileSync(path.join(t,'synora.config.json'),JSON.stringify({branding:{logo:'../outside.png'}}));assert.throws(()=>readBranding(t));
 }finally{fs.rmSync(t,{recursive:true,force:true});}
});

test('shared Studio mount serves package-only assets and safely rejects malformed paths',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'synora-studio-mount-')), routes=new Map();
 try{
  mountStudio({get:(route,fn)=>routes.set(route,fn)},{project:root});
  const route=routes.get('/assets/*');
  function request(value){let status=200,file;route({params:{0:value}},{status(n){status=n;return this},end(){},sendFile(n){file=n}});return {status,file};}
  const good=request('synora-legacy.css');assert.equal(good.status,200);assert.equal(good.file,path.join(assetDir,'synora-legacy.css'));
  for(const invalid of ['../src/index.js','%2e%2e/src/index.js','%00','missing.css',''])assert.equal(request(invalid).status,404);
  assert.equal(request('%ZZ').status,400);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
