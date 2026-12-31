'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {validateLocalProvider,hasLocalProviderOption}=require('../src/local-provider');
test('local provider accepts explicit version-1 callbacks only, freezes validated snapshot',()=>{
 let called=0;
 const original={version:1,capture:()=>++called};
 const contract=validateLocalProvider(original,{required:['capture'],optional:['finish']});
 original.capture=()=>{throw Error('modified after validation')};
 assert.equal(contract.capture(),1);assert.equal(called,1);assert.ok(Object.isFrozen(contract));
 assert.equal(contract.finish,undefined);
 for(const candidate of [
  null,{version:2,capture(){}},{version:1,capture:'./plugin.cjs'},JSON.parse('{"version":1,"capture":true}'),
  {version:1,capture(){},module:'./plugin.cjs'},Object.create({version:1,capture(){}}),
  {version:1,[Symbol('hidden')](){},capture(){}}
 ])assert.throws(()=>validateLocalProvider(candidate,{required:['capture']}),/Invalid local provider contract/);
 let getters=0;
 const getter={version:1,get capture(){getters++;return ()=>{}}};
 assert.throws(()=>validateLocalProvider(getter,{required:['capture']}));assert.equal(getters,0);
 assert.throws(()=>validateLocalProvider({version:1},{required:[]}));
});
test('control envelope rejects provider options, does not scan ordinary nested user data',()=>{
 for(const option of ['provider','responseProvider','onRawResult','resolveAccount','beforeFlow','reportAdapter','adapterPath','includeHeaders','localExtension','providerFile','providerKey','reviewTarget','preSteps'])assert.ok(hasLocalProviderOption({[option]:false}));
 assert.equal(hasLocalProviderOption({data:{provider:'fixture'},environment:'qa',requestPaths:['example.bru']}),false);
});
