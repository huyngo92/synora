const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http'),crypto=require('node:crypto'),{spawn,spawnSync}=require('node:child_process');
const cli=path.resolve(__dirname,'../bin/synora-master.js'),sdk=path.resolve(__dirname,'../dist/index.js');
const hash=text=>crypto.createHash('sha256').update(text).digest('hex');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function project(t){const p=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'master-reviewed-')));fs.mkdirSync(path.join(p,'scenarios'));t.after(()=>fs.rmSync(p,{recursive:true,force:true}));return p;}
const smoke='name: Fixture\nsteps:\n - id: a\n   tool: set\n   with: {value: fixture}\n - id: b\n   tool: wait\n   with: {seconds: 0}\n';
function put(p,file,text){fs.writeFileSync(path.join(p,'scenarios',file),text);return hash(text);}
function policy(p,scenarios){fs.writeFileSync(path.join(p,'synora.master.json'),JSON.stringify({reviewedExecution:{version:1,scenarios}}));}
function run(p,...a){return spawnSync(process.execPath,[cli,...a,'--project',p],{encoding:'utf8'});}
async function studio(t,p,script){
 const probe=http.createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));const port=probe.address().port;await new Promise(r=>probe.close(r));const base='http://127.0.0.1:'+port;
 const args=script?['-e',script,p,String(port)]:[cli,'studio','--project',p,'--port',String(port)];
 const child=spawn(process.execPath,args,{stdio:'ignore'});t.after(async()=>{if(child.exitCode===null){child.kill();await new Promise(r=>child.once('exit',r));}});
 for(let i=0;i<70;i++){try{if((await fetch(base+'/health')).ok)return base;}catch{}await sleep(75);}
 assert.fail('Studio did not start');
}
const post=(base,route,body)=>fetch(base+route,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
async function finished(base,id){for(let i=0;i<50;i++){const r=await(await fetch(base+'/api/runs/'+id)).json();if(['pass','fail','cancelled'].includes(r.state))return r;await sleep(50);}assert.fail('Run did not complete');}
test('native CLI rejects unknown, empty/duplicate/disabled selections before dispatch; conditional no-op is not PASS',t=>{
 const p=project(t);put(p,'ok.yml',smoke);put(p,'off.yml',smoke.replace('tool: set','tool: set\n   enabled: false'));put(p,'condition.yml',"name: Conditional\nsteps:\n - id: a\n   tool: wait\n   when: 'false'\n");
 for(const [file,only] of [['ok.yml','missing'],['ok.yml',''],['ok.yml','a,a'],['off.yml','a']])assert.equal(run(p,'run',file,'--only',only).status,2);
 assert.equal(run(p,'run','ok.yml','--tool','set=off','--tool','wait=off').status,2);
 assert.equal(fs.readdirSync(path.join(p,'runs')).length,0);
 assert.equal(run(p,'run','ok.yml','--only','b').status,0);
 assert.notEqual(run(p,'run','condition.yml').status,0);
});
test('strict native CLI and Studio review pin, selected subset, mutation rejection, no inline or overrides',async t=>{
 const p=project(t);const digest=put(p,'ok.yml',smoke);put(p,'outside.yml',smoke);policy(p,{'ok.yml':{sha256:digest,selections:[['b']]}});
 assert.equal(run(p,'run','outside.yml').status,2);
 assert.equal(run(p,'run','ok.yml','--only','a').status,2);
 assert.equal(run(p,'run','ok.yml','--var','value=other').status,2);
 assert.equal(run(p,'run','ok.yml','--only','b').status,0);
 const base=await studio(t,p);
 assert.deepEqual((await(await fetch(base+'/api/scenarios')).json()).map(s=>s.file),['ok.yml']);
 assert.equal((await(await fetch(base+'/api/scenarios/ok.yml')).json()).reviewed,true);
 for(const body of [{file:'ok.yml',text:smoke},{file:'ok.yml',only:[]},{file:'ok.yml',only:['unknown']},{file:'ok.yml',toolOverrides:{set:true}},{file:'ok.yml',vars:{v:'x'}},{file:'outside.yml'},{file:'ok.yml',providers:{}},{file:'ok.yml',only:['a']}])assert.equal((await post(base,'/api/runs',body)).status,400);
 assert.equal((await fetch(base+'/api/scenarios/ok.yml',{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({text:smoke})})).status,403);
 assert.equal((await post(base,'/api/plan',{file:'ok.yml'})).status,200);
 assert.equal((await post(base,'/api/plan',{file:'ok.yml',providers:{}})).status,400);
 assert.equal((await post(base,'/api/runs',{file:'ok'})).status,400);
 const response=await post(base,'/api/runs',{file:'ok.yml',only:['b']});assert.ok(response.ok);const {id}=await response.json();
 const result=await finished(base,id);assert.equal(result.state,'pass');assert.deepEqual(result.provenance,{engine:'native',scenarioSha256:digest,selectedSteps:['b'],reviewed:true});assert.equal((await fetch(base+'/api/runs/'+id+'/report')).status,200);
 put(p,'ok.yml',smoke+'# changed\n');assert.equal((await post(base,'/api/runs',{file:'ok.yml'})).status,400);
});
test('local owner callback registration drives actual package Studio; private capture suppressed, history retained',async t=>{
 const p=project(t),scenario={name:'Fixture graph',steps:[{id:'read',tool:'api',provider:'readFixture'},{id:'check',tool:'database',provider:'checkFixture',with:{value:'${vars.key}'}}]};
 const text=JSON.stringify(scenario),digest=put(p,'graph.yml',text),canonical=require(sdk).providerScenarioDigest(scenario);
 policy(p,{'graph.yml':{sha256:digest,providerReview:{version:1,project:p,scenarioSha256:canonical,steps:{read:{provider:'readFixture',tool:'api',captures:{key:'value'}},check:{provider:'checkFixture',tool:'database'}}}}});
 assert.equal(run(p,'run','graph.yml').status,2); // absent owner callbacks must not fall back
 const script=`require(${JSON.stringify(sdk)}).startMasterStudio({project:process.argv[1],port:Number(process.argv[2]),providers:{readFixture:{version:1,tool:'api',execute:()=>({pass:true,capture:{value:'SYNTHETIC_CAPTURE_PRIVATE'}})},checkFixture:{version:1,tool:'database',execute:({inputs})=>({pass:inputs.value==='SYNTHETIC_CAPTURE_PRIVATE'})}}})`;
 const base=await studio(t,p,script);
 assert.equal((await post(base,'/api/runs',{file:'graph.yml',only:['read']})).status,400);
 const plan=await post(base,'/api/plan',{file:'graph.yml'});assert.ok(plan.ok);
 const response=await post(base,'/api/runs',{file:'graph.yml'});assert.ok(response.ok);const {id}=await response.json();
 const result=await finished(base,id);assert.equal(result.state,'pass');assert.equal(result.steps.filter(s=>s.status==='pass').length,2);assert.equal(result.provenance.engine,'providers');assert.equal(result.provenance.scenarioSha256,digest);
 const history=await(await fetch(base+'/api/history')).json();assert.equal(history.runs.find(r=>r.id===id).provenance.engine,'providers');
 const html=await(await fetch(base+'/api/runs/'+id+'/report')).text();const disk=fs.readFileSync(path.join(p,'runs',id+'.json'),'utf8');
 assert.ok(!JSON.stringify([result,history,html,disk]).includes('SYNTHETIC_CAPTURE_PRIVATE'));
});

test('public programmatic file SDK performs plan and actual reviewed run without private launcher',t=>{
 const p=project(t);const digest=put(p,'ok.yml',smoke);policy(p,{'ok.yml':{sha256:digest}});
 const script=`const a=require(${JSON.stringify(sdk)});const o={project:process.argv[1],file:'ok.yml'};(async()=>{if(a.planMasterFile(o).steps.length!==2)throw Error('bad plan');if((await a.runMasterFile(o).done).state!=='pass')throw Error('bad run')})().catch(()=>process.exitCode=1)`;
 const result=spawnSync(process.execPath,['-e',script,p],{encoding:'utf8'});assert.equal(result.status,0,result.stderr);
 assert.ok(fs.readdirSync(path.join(p,'runs')).some(f=>f.endsWith('.json')));
});

test('reviewed Studio denies case and encoded route aliases before child endpoint probes or AI/tool handlers',async t=>{
 const p=project(t),digest=put(p,'ok.yml',smoke);let probes=0;
 const fake=http.createServer((_q,r)=>{probes++;r.setHeader('Content-Type','application/json');r.end('[]');});
 await new Promise(r=>fake.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>fake.close(r)));
 const manifest={reviewedExecution:{version:1,scenarios:{'ok.yml':{sha256:digest}}},tools:{api:{endpoint:'http://127.0.0.1:'+fake.address().port}},allowSchedules:true};
 fs.writeFileSync(path.join(p,'synora.master.json'),JSON.stringify(manifest));
 const base=await studio(t,p);
 const readRoutes=['/api/tools/api/items','/API/TOOLS/api/items','/api/Tools/api/items','/api/tools/API/logs','/API/TOOLS/api/logs','/api/tools/api/items/','/api/%74ools/api/items','/api/ai/identity','/API/AI/identity','/API/AI/full/run/fake/status','/api/Ai/full/run/fake/status','/API/history','/api/history/'];
 for(const route of readRoutes)for(const method of ['GET','HEAD']){
  const response=await fetch(base+route,{method});assert.ok([403,404].includes(response.status),method+' '+route+': '+response.status);
 }
 for(const route of ['/api/ai/full/run','/API/AI/full/run','/api/AI/full/list','/api/tools/api/start','/API/TOOLS/api/start','/api/schedules','/API/RUNS','/api/runs/','/api/%72uns']){
  const response=await post(base,route,{file:'ok.yml'});assert.ok([403,404].includes(response.status),route+': '+response.status);
 }
 assert.equal((await fetch(base+'/api/tools')).status,200);
 assert.equal((await fetch(base+'/api/scenarios/ok.yml')).status,200);
 assert.equal((await fetch(base+'/api/history')).status,200);
 assert.equal(probes,0,'No tool discovery, health check or dispatch allowed');
});
