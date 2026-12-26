const assert=require('node:assert/strict'),test=require('node:test'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http');
const {pathToFileURL}=require('node:url');
const header='version: 1\nid: observe\nname: Synthetic visibility\n---\n';
const prefix='/session/demo-session';
const pkg='example.synthetic.demo';
const activity='.DemoActivity';
const key='element-6066-11e4-a52e-4f735466cecf';
async function fixture(t,options={}){
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'synora-observe-')));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const calls=[];let identity=pkg;
 const listener=http.createServer(async (req,res)=>{
   const chunks=[];for await(const chunk of req)chunks.push(chunk);
   const body=chunks.length?JSON.parse(Buffer.concat(chunks).toString()):null;
   calls.push({method:req.method,url:req.url,body,auth:req.headers.authorization});
   const ok=value=>{res.setHeader('content-type','application/json');res.end(JSON.stringify({value}));};
   if(req.method==='GET'&&req.url===prefix+'/appium/device/current_package')return ok(options.mismatch? 'example.other':identity);
   if(req.method==='GET'&&req.url===prefix+'/appium/device/current_activity')return ok(activity);
   if(req.method==='POST'&&req.url===prefix+'/elements'){
     if(options.redirect){res.statusCode=302;res.setHeader('Location','/unexpected');res.end();return;}
     if(options.switchAfterFind)identity='example.other';
     if(body?.using!=='accessibility id')throw Error('Unexpected selector');
     if(options.badId)return ok([{[key]:'../escape'}]);
     if(body.value==='demo-label')return ok(options.ambiguous?[{[key]:'element-one'},{[key]:'element-two'}]:[{[key]:'element-one'}]);
     if(body.value==='demo-hidden')return ok([]);
     throw Error('Selector not in fixture');
   }
   if(req.method==='GET'&&(req.url===prefix+'/element/element-one/displayed'||req.url===prefix+'/element/element-two/displayed')){if(options.switchAfterDisplayed)identity='example.other';return ok(true);}
   res.statusCode=404;res.end();
 });
 await new Promise(r=>listener.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>listener.close(r)));
 const policy={enabled:true,mode:'observe-only',platform:'android',operatorApprovedSyntheticSession:true,origin:'http://127.0.0.1:'+listener.address().port,sessionId:'demo-session',packageId:pkg,activity,accessibilityIds:['demo-label','demo-hidden'],timeoutMs:100};
 const {trial}=await import(pathToFileURL(path.resolve(__dirname,'../mcp/trial.js')).href);
 return {root,calls,policy,run:(steps,p=policy)=>trial({projectRoot:root,writeTool:'mobile_save_yaml',policy:p,draft:{file:'flows/demo.yml',yaml:header+steps}})};
}
const visible='- assertVisible:\n    accessibilityId: demo-label\n';
test('observe-only wire adapter uses local fake Appium; exact allowed paths, no device state action, no returned identifiers',async t=>{
 const {root,calls,run}=await fixture(t);
 const r=await run(visible+'- assertNotVisible:\n    accessibilityId: demo-hidden\n');
 assert.equal(r.status,'PASS');assert.equal(r.verification,'live-readonly');assert.equal(r.summary.passed,2);
 const allowed=new Set(['POST '+prefix+'/elements','GET '+prefix+'/appium/device/current_package','GET '+prefix+'/appium/device/current_activity','GET '+prefix+'/element/element-one/displayed']);
 assert.ok(calls.length>6&&calls.every(x=>allowed.has(x.method+' '+x.url)&&x.auth===undefined));
 assert.equal(calls.filter(x=>x.method==='POST').length,2);
 assert.deepEqual(calls.filter(x=>x.method==='POST').map(x=>x.body),[{using:'accessibility id',value:'demo-label'},{using:'accessibility id',value:'demo-hidden'}]);
 assert.ok(!JSON.stringify(r).includes('demo-session')&&!JSON.stringify(r).includes(pkg)&&!JSON.stringify(r).includes('element-one'));
 assert.deepEqual(fs.readdirSync(root),[]);
});
test('observe-only denies every unsupported draft and policy before connecting',async t=>{
 const {calls,run,policy}=await fixture(t);
 for(const p of [{...policy,platform:'ios'},{...policy,operatorApprovedSyntheticSession:false},{...policy,origin:'http://localhost:4723'},{...policy,origin:'http://127.0.0.1:4723/another'},{...policy,sessionId:'../other'},{...policy,auth:'secret'}])assert.equal((await run(visible,p)).status,'BLOCKED');
 for(const draft of [visible+'- tapOn:\n    accessibilityId: demo-label\n','- assertText:\n    target:\n      accessibilityId: demo-label\n    text: Hello\n','- assertVisible:\n    accessibilityId: unapproved\n','- takeScreenshot: demo\n','- launchApp: null\n','- runFlow:\n    file: demo.yml\n'])assert.equal((await run(draft)).status,'BLOCKED');
 assert.equal(calls.length,0);
});
test('observe-only refuses wrong app before issuing any element query',async t=>{
 const {calls,run}=await fixture(t,{mismatch:true});
 const r=await run(visible);assert.equal(r.status,'BLOCKED');assert.equal(r.verification,'none');
 assert.deepEqual(calls.map(x=>x.method+' '+x.url),['GET '+prefix+'/appium/device/current_package']);
});
test('observe-only refuses app changes, redirects, invalid element references',async t=>{
 for(const options of [{switchAfterFind:true},{redirect:true},{badId:true}]){
   const {calls,run}=await fixture(t,options);const r=await run(visible);
   assert.equal(r.status,'BLOCKED');assert.ok(calls.some(x=>x.url===prefix+'/elements'));
   assert.ok(!calls.some(x=>x.url.includes('/displayed')||x.url==='/unexpected'));
 }
});
test('observe-only actual runner ambiguity/visibility mismatch never results in PASS',async t=>{
 const {run}=await fixture(t,{ambiguous:true});
 const r=await run(visible);
 assert.equal(r.status,'FAIL');assert.equal(r.verification,'none');
});

test('observe-only app switches after visibility result cannot grant PASS',async t=>{
 const {calls,run}=await fixture(t,{switchAfterDisplayed:true});
 const r=await run(visible);assert.equal(r.status,'BLOCKED');assert.equal(r.verification,'none');
 assert.ok(calls.some(x=>x.url.endsWith('/displayed')));
});
