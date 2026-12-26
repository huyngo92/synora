'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {readBranding,brandingScript}=require('@synora-test/core/config');
const {assetDir}=require('../src');
test('generic brand has no private data; custom tool label and project logo are constrained',()=>{
 const t=fs.mkdtempSync(path.join(os.tmpdir(),'synora-brand-'));
 try{
  const b=readBranding(t);assert.equal(b.productName,'Synora');const js=brandingScript(b,{toolLabel:'API Studio',engineLabel:'Bruno'});assert.ok(js.includes('API Studio'));assert.ok(js.includes('Bruno'));assert.ok(!js.includes(t));assert.ok(fs.existsSync(path.join(assetDir,'synora-legacy.css')));
  fs.writeFileSync(path.join(t,'synora.config.json'),JSON.stringify({branding:{logo:'../outside.png'}}));assert.throws(()=>readBranding(t));
 }finally{fs.rmSync(t,{recursive:true,force:true});}
});
