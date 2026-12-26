'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http'),crypto=require('node:crypto'),{spawn}=require('node:child_process');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function port(){const s=http.createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));const p=s.address().port;await new Promise(r=>s.close(r));return p;}
test('Web Full MCP verified Studio runs an approved synthetic interactive suite and limits environment, target and run ownership',{timeout:30000},async()=>{
  const project=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'synora-web-full-')));
  const flows=path.join(project,'flows'),suiteDir=path.join(flows,'suites');fs.mkdirSync(suiteDir,{recursive:true});
  let gets=0,writes=0;
  const target=http.createServer((req,res)=>{
    if(req.method==='POST'&&req.url==='/change'){writes++;res.end('updated');return;}
    gets++;res.setHeader('Content-Type','text/html');
    res.end('<!doctype html><title>Private synthetic fixture title</title><button onclick="fetch(\'/change\',{method:\'POST\'}).then(()=>document.querySelector(\'h1\').textContent=\'Updated\')">Confirm</button><h1>Ready</h1>');
  });
  await new Promise(r=>target.listen(0,'127.0.0.1',r));const url='http://127.0.0.1:'+target.address().port;
  fs.writeFileSync(path.join(flows,'update.yml'),'appId: browser\nname: Local synthetic update\nconfig:\n  baseUrl: "${BASE_URL}"\n---\n- openLink: "${config.baseUrl}/fixture"\n- tapOn: Confirm\n- assertVisible: Updated\n');
  const body='groups:\n  - name: Fixture\n    flows:\n      - ../update.yml\n';
  fs.writeFileSync(path.join(suiteDir,'approved.yml'),'name: Demo approved\nenv: [qa]\n'+body);
  fs.writeFileSync(path.join(suiteDir,'wrong.yml'),'name: Wrong env\nenv: [uat]\n'+body);
  fs.writeFileSync(path.join(suiteDir,'inferred_qa.yml'),'name: Inferred qa\n'+body);
  fs.writeFileSync(path.join(suiteDir,'multiple.yml'),'name: Multiple\nenv: [qa, uat]\n'+body);
  fs.writeFileSync(path.join(suiteDir,'insecure.yml'),'name: Insecure\nenv: [qa]\nconfig:\n  insecure: true\n'+body);
  fs.writeFileSync(path.join(suiteDir,'profile.yml'),'name: Persistent\nenv: [qa]\nconfig:\n  userDataDir: profile\n'+body);
  fs.writeFileSync(path.join(suiteDir,'prestep.yml'),'name: Prestep\nenv: [qa]\npreStep: fixture.js\n'+body);
  fs.writeFileSync(path.join(suiteDir,'other_origin.yml'),'name: Other base\nenv: [qa]\nconfig:\n  baseUrl: https://other.invalid\n'+body);
  const studioOrigin='http://127.0.0.1:'+await port();let studio;
  const aiToken=crypto.randomBytes(32).toString('hex');
  const policy={enabled:true,studioOrigin,environment:'qa',baseUrl:url,aiToken};
  const policyFile=path.join(project,'synora.ai.local.json');
  fs.writeFileSync(policyFile,JSON.stringify({version:1,projectRoot:project,environment:'qa',approvedTestEnvironment:true,fullAccessApproved:true,allConfiguredTargetsAreTest:true,maxRuns:20,engines:{web:policy}}),{mode:0o600});
  try{
    studio=spawn(process.execPath,[path.resolve(__dirname,'../bin/synora-web.js'),'studio','--project',project,'--port',studioOrigin.split(':').at(-1)],{stdio:['ignore','ignore','ignore'],env:{...process.env,SYNORA_AI_FULL_POLICY:policyFile}});
    let identity;
    for(let i=0;i<80;i++){try{const r=await fetch(studioOrigin+'/api/ai/identity');if(r.ok){identity=await r.json();break;}}catch{}await sleep(100);}
    assert.deepEqual(identity,{engine:'web',projectFingerprint:crypto.createHash('sha256').update(project).digest('hex')});
    const request=async(method,route,body)=>{
      assert.deepEqual(await (await fetch(studioOrigin+'/api/ai/identity')).json(),identity);
      const r=await fetch(studioOrigin+route,{method,headers:{'X-Synora-AI-Token':aiToken,...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
      if(!r.ok)throw Error('Studio rejected');
      return r.json();
    };
    const {createFullTools}=await import('../mcp/full.js');
    const body={environment:'qa',baseUrl:url,suiteId:'suites__approved'};
    assert.equal((await fetch(studioOrigin+'/api/ai/full/run',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})).status,403);
    await assert.rejects(request('POST','/api/ai/full/run',{...body,environment:'uat'}));
    await assert.rejects(request('POST','/api/ai/full/run',{...body,baseUrl:'https://other.invalid'}));
    const tools=createFullTools({projectRoot:project,policy,request});
    const call=(n,args)=>tools.find(x=>x.name===n).handler(args);
    assert.deepEqual(await call('web_full_list',{}),{suites:[{suiteId:'suites__approved'}]});
    for(const id of ['wrong','inferred_qa','multiple','insecure','profile','prestep','other_origin']){
      await assert.rejects(call('web_full_run',{suiteId:'suites__'+id}));
    }
    await assert.rejects(call('web_full_run',{suiteId:'suites__approved',baseUrl:'https://other.invalid'}));
    await assert.rejects(call('web_full_cancel',{runId:'notmine'}));
    assert.deepEqual([gets,writes],[0,0]);
    const run=await call('web_full_run',{suiteId:'suites__approved',timeout:10000});
    assert.ok(run.runId);
    let status;
    for(let i=0;i<100;i++){status=await call('web_full_status',{runId:run.runId});if(status.outcome!=='PENDING')break;await sleep(100);}
    assert.equal(status.outcome,'PASS',JSON.stringify(status));
    assert.deepEqual(status.summary,{total:1,passed:1,failed:0});
    assert.equal(writes,1);
    assert.equal(JSON.stringify(status).includes('Private synthetic fixture title'),false);
    const foreign=createFullTools({projectRoot:project,policy,request});
    await assert.rejects(foreign.find(x=>x.name==='web_full_status').handler({runId:run.runId}));
    await assert.rejects(foreign.find(x=>x.name==='web_full_cancel').handler({runId:run.runId}));
    assert.deepEqual(await call('web_full_cancel',{runId:run.runId}),{requested:true});
  }finally{
    if(studio){studio.kill();await new Promise(r=>studio.once('exit',r));}
    target.closeAllConnections();await new Promise(r=>target.close(r));
    fs.rmSync(project,{recursive:true,force:true});
  }
});
