'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {verifyAiFullPermission}=require('../src/ai-full');
test('Full Studio policy independently enforces binding, private file, token, environment, port and revocation',t=>{
 const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'synora-core-approval-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const projectRoot=path.join(root,'api');fs.mkdirSync(projectRoot);
 const filename=path.join(root,'synora.full.local.json'),token=crypto.randomBytes(32).toString('hex');
 const policy={version:1,projectRoot:root,environment:'qa',approvedTestEnvironment:true,fullAccessApproved:true,allConfiguredTargetsAreTest:true,maxRuns:5,
   engines:{api:{enabled:true,studioOrigin:'http://127.0.0.1:17733',environment:'qa-test',aiToken:token}}};
 fs.writeFileSync(filename,JSON.stringify(policy),{mode:0o600});
 const prior=process.env.SYNORA_AI_FULL_POLICY;process.env.SYNORA_AI_FULL_POLICY=filename;
 t.after(()=>{if(prior===undefined)delete process.env.SYNORA_AI_FULL_POLICY;else process.env.SYNORA_AI_FULL_POLICY=prior;});
 const input={engine:'api',projectRoot,port:17733,token};
 assert.equal(verifyAiFullPermission(input).enginePolicy.environment,'qa-test');
 assert.throws(()=>verifyAiFullPermission({...input,token:'0'.repeat(64)}));
 assert.throws(()=>verifyAiFullPermission({...input,port:17734}));
 assert.throws(()=>verifyAiFullPermission({...input,engine:'db'}));
 fs.chmodSync(filename,0o644);assert.throws(()=>verifyAiFullPermission(input));fs.chmodSync(filename,0o600);
 fs.writeFileSync(filename,JSON.stringify({...policy,fullAccessApproved:false}));assert.throws(()=>verifyAiFullPermission(input));
 fs.writeFileSync(filename,JSON.stringify({...policy,environment:'prod'}));assert.throws(()=>verifyAiFullPermission(input));
 fs.writeFileSync(filename,JSON.stringify({...policy,maxRuns:101}));assert.throws(()=>verifyAiFullPermission(input));
 fs.unlinkSync(filename);assert.throws(()=>verifyAiFullPermission(input));
});

test('native Full guard rejects JSON provider options even with an otherwise valid owner policy',t=>{
 const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'synora-core-private-boundary-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const filename=path.join(root,'synora.full.local.json'),token='f'.repeat(64);
 const prior=process.env.SYNORA_AI_FULL_POLICY;process.env.SYNORA_AI_FULL_POLICY=filename;
 t.after(()=>{if(prior===undefined)delete process.env.SYNORA_AI_FULL_POLICY;else process.env.SYNORA_AI_FULL_POLICY=prior;});
 const policy={version:1,projectRoot:root,environment:'qa',approvedTestEnvironment:true,fullAccessApproved:true,allConfiguredTargetsAreTest:true,
  engines:{api:{enabled:true,studioOrigin:'http://127.0.0.1:17733',environment:'qa-test',aiToken:token}}};
 const input={engine:'api',projectRoot:root,port:17733,token};
 fs.writeFileSync(filename,JSON.stringify(policy),{mode:0o600});assert.ok(verifyAiFullPermission(input));
 for(const key of ['providerModule','responseProvider','reportAdapter','onRawResult']){
  fs.writeFileSync(filename,JSON.stringify({...policy,engines:{api:{...policy.engines.api,[key]:'./private.cjs'}}}));
  assert.throws(()=>verifyAiFullPermission(input),/Full Access not authorized/);
 }
});
