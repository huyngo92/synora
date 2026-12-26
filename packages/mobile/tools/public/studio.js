'use strict';
const byId=id=>document.getElementById(id);
const value=id=>byId(id).value;
let recordId,recordDevice,recordEnv,nodes=[],baseline="",reviewDigest,savedFile;
async function request(url,method='GET',body){
  const r=await fetch(url,{method,...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
  if(!r.ok)throw new Error((await r.json().catch(()=>({}))).error||'Request failed');
  return r.json();
}
const notice=(msg,error=false)=>{byId('notice').textContent=msg;SynoraRunner.ctx.toast(msg,error?'err':undefined);};
let recordBusy=false,pickedArgument,pickedTarget,pendingRecording,loadedSource,flowSources=[],flowMode='draft';
let stepCount=0,inputAttempted=false;
const noArgumentCommands=new Set(['launchApp','stopApp','back','hideKeyboard']);
const variableRef=/^\$\{(?:SECRET:)?[A-Za-z_][A-Za-z0-9_]*\}$/;
const recordControls=new Set(['start','inspect','end','action','draft','validate-draft','save','replay','all-candidates','use-candidate','source-open','source-run','apply-recording']);
let feedbackEntries=[];
function syncFeedbackCount(){byId('feedback-count').textContent=feedbackEntries.length+' dòng log';byId('copy-feedback').disabled=feedbackEntries.length===0;}
function feedback(level,message){
  // Fixed status summaries only; do not include selectors, arguments, values, XML or errors.
  const log=byId('flow-log'),follow=log.scrollHeight-log.clientHeight-log.scrollTop<=4;
  const entry={at:new Date().toLocaleTimeString('en-GB'),level:level==='ERROR'?'ERR':level,message};
  if(!feedbackEntries.length)log.replaceChildren();
  feedbackEntries.push(entry);log.append(MobileLegacyLog.row(entry));
  while(feedbackEntries.length>100){feedbackEntries.shift();log.firstElementChild.remove();}
  syncFeedbackCount();if(follow)log.scrollTop=log.scrollHeight;
}
function wire(id,fn){byId(id).onclick=async()=>{
  const owns=recordControls.has(id);
  if(owns&&recordBusy){notice('Finish the current recorder/editor operation first');return;}
  if(StudioWorkspace.pending.has(id))return;
  StudioWorkspace.pending.add(id);if(owns)recordBusy=true;StudioWorkspace.sync();
  try{await fn();}catch(e){feedback('ERROR','Operation failed or was blocked.');notice(e.message,true);}finally{StudioWorkspace.pending.delete(id);if(owns)recordBusy=false;StudioWorkspace.sync();}
};}
function option(select,val,label){const o=document.createElement('option');o.value=val;o.textContent=label;select.append(o);}
function setPreviewStatus(text){byId('flow-preview-state').textContent=text;}
function setRecordingStatus(text){byId('recording-status').textContent=text;}
function setPendingRecording(yaml){
  pendingRecording=yaml;byId('recording-pending').hidden=yaml===undefined;byId('recorded-preview').value=yaml??'';
  byId('accept-recording-replace').checked=false;byId('apply-recording').disabled=true;
}
function markEditor(){const n=value('yaml').length?value('yaml').split('\n').length:0;byId('yaml-info').textContent=n+' lines';}
function selectMode(mode){
  flowMode=mode;byId('draft-panel').hidden=mode!=='draft';byId('source-panel').hidden=mode!=='source';
  byId('draft-tab').setAttribute('aria-pressed',String(mode==='draft'));byId('source-tab').setAttribute('aria-pressed',String(mode==='source'));
}
byId('draft-tab').onclick=()=>selectMode('draft');byId('source-tab').onclick=()=>selectMode('source');
function renderSourceChoices(){
  const select=byId('source-flow'),prev=select.value,q=value('source-filter').trim().toLocaleLowerCase();
  const matched=flowSources.filter(s=>(s.name+' '+s.id).toLocaleLowerCase().includes(q));
  select.replaceChildren();option(select,'',matched.length?'Chọn flow…':'Không có flow phù hợp');
  for(const s of matched)option(select,s.id,s.id+' · '+s.name);
  // Filtering is not a selection change unless the selected option is no longer visible.
  select.value=matched.some(s=>s.id===prev)?prev:'';
  if(!select.value||select.value!==loadedSource?.id){loadedSource=undefined;byId('source-yaml').value='';byId('source-state').textContent='Mở source có sẵn để xem YAML.';}
}
function setFlowStudioSources(flows){
  flowSources=Array.isArray(flows)?flows.filter(s=>s&&typeof s.id==='string'&&typeof s.name==='string'):[];
  renderSourceChoices();
}
byId('source-filter').oninput=()=>{renderSourceChoices();StudioWorkspace.sync();};
byId('source-flow').onchange=()=>{loadedSource=undefined;byId('source-yaml').value='';byId('source-state').textContent='Mở source có sẵn để xem YAML.';StudioWorkspace.sync();};
wire('source-open',async()=>{
  const id=value('source-flow');if(!flowSources.some(s=>s.id===id))throw new Error('Select a discovered source flow');
  loadedSource=undefined;byId('source-yaml').value='';byId('source-state').textContent='Đang mở source…';
  try{
    const r=await request('/api/flows/source?'+new URLSearchParams({flow:id}));
    if(id!==value('source-flow')||r.file!=='flows/'+id||r.editable!==false||typeof r.yaml!=='string')throw new Error('Source response invalid or selection changed');
    loadedSource={id,file:r.file};byId('source-yaml').value=r.yaml;byId('source-state').textContent=r.file+' · Read only';
    feedback('INFO','Source flow opened read-only. Existing draft unchanged.');
  }catch(e){byId('source-state').textContent='Chưa mở được source · kiểm tra cấu hình/chính sách.';throw e;}
});
wire('source-run',()=>{
  if(recordId)throw new Error('End recorder session before selecting source');
  if(!loadedSource||!flowSources.some(s=>s.id===loadedSource.id)||loadedSource.id!==value('source-flow'))throw new Error('Open a discovered source first');
  notice('Flow selected. Review device/environment and click Run.');location.hash='#/suite/'+encodeURIComponent(loadedSource.id);
});
wire('start',async()=>{
  if(recordId)throw new Error('End the current session first');
  const device=value('device'),env=value('env').trim();const r=await request('/api/record/start','POST',{device,env:env||undefined});
  recordId=r.id;recordDevice=device;recordEnv=env;inputAttempted=false;stepCount=0;byId('step-count').textContent='0 bước';clearEvidence();
  // Never discard YAML left from a previous session or any unsaved edits.
  baseline='';savedFile=undefined;setPendingRecording(undefined);invalidateReview();markEditor();
  setRecordingStatus(value('yaml').trim()?'Draft cũ được giữ; recording mới sẽ xuất hiện riêng.':'Session mở · lệnh thành công sẽ thêm vào draft.');
  feedback('OK','Recorder session opened.');notice('Recorder session opened');
});
function recordPath(){if(!recordId)throw new Error('Start session first');return '/api/record/'+recordId;}
let keyboardLocators=[];
function renderLocators(items,{filter=false}={}){
  const select=byId('candidate'),previous=filter?select.value:'';
  const search=filter?value('locator-search').trim().toLocaleLowerCase():'';
  const matches=search?items.filter(x=>x.toLocaleLowerCase().includes(search)):items;
  const shown=matches.slice(0,200);
  select.replaceChildren();option(select,'',shown.length?'Chọn locator…':'Không có locator phù hợp');
  for(const candidate of shown)option(select,candidate,candidate);
  select.value=shown.includes(previous)?previous:'';
  byId('picker-count').textContent=shown.length+' / '+matches.length+' locator'+(shown.length<matches.length?' · Thu hẹp bằng ô tìm kiếm.':'');
}
function listLocators(){renderLocators(keyboardLocators,{filter:true});}
function clearEvidence(){
  if(pickedArgument!==undefined&&pickedArgument===value('argument'))byId('argument').value='';
  if(pickedTarget!==undefined&&pickedTarget===value('input-target'))byId('input-target').value='';
  pickedArgument=undefined;pickedTarget=undefined;nodes=[];keyboardLocators=[];byId('locator-search').value='';
  byId('candidate').replaceChildren();option(byId('candidate'),'','Chọn locator…');byId('candidate').value='';byId('picker-count').textContent='';
  byId('screenshot').hidden=true;byId('screenshot').removeAttribute('src');byId('tree').textContent='Evidence cleared';
}
wire('inspect',async()=>{
  clearEvidence();if(recordEnv!=='synthetic')throw new Error('Inspection disabled by evidence policy');
  const r=await request(recordPath()+'/inspect');
  // Backend remains the authority: approved synthetic profile only; it denies after sensitive input.
  nodes=MobilePicker.parse(r.source);keyboardLocators=MobilePicker.keyboardCandidates(nodes);
  if(typeof r.screenshot!=='string'||r.screenshot.length>12000000||!/^[A-Za-z0-9+/]+={0,2}$/.test(r.screenshot))throw new Error('Invalid preview payload');
  byId('screenshot').src='data:image/png;base64,'+r.screenshot;byId('screenshot').hidden=false;
  byId('tree').textContent=r.source;listLocators();feedback('OK','Synthetic preview refreshed.');
});
wire('all-candidates',()=>{if(byId('screenshot').hidden)throw new Error('Inspect trước khi chọn locator');byId('locator-search').value='';listLocators();byId('candidate').focus();});
byId('locator-search').oninput=()=>{if(!byId('screenshot').hidden&&!recordBusy){listLocators();StudioWorkspace.sync();}};
byId('screenshot').onclick=e=>{
  if(recordBusy||byId('screenshot').hidden)return;
  const rect=e.target.getBoundingClientRect();
  byId('locator-search').value='';renderLocators(MobilePicker.candidates(nodes,(e.clientX-rect.left)/rect.width*100,(e.clientY-rect.top)/rect.height*100));
  StudioWorkspace.sync();
};
wire('use-candidate',()=>{
  const picked=value('candidate');if(!picked||byId('screenshot').hidden)throw new Error('Select a locator');
  // Keep the currently selected command when it takes a selector; otherwise choose tapOn.
  if(value('command')==='inputText'){byId('input-target').value=picked;pickedTarget=picked;}
  else{if(noArgumentCommands.has(value('command'))||value('command')==='swipe')byId('command').value='tapOn';byId('argument').value=picked;pickedArgument=picked;}
});
function selector(arg){if(arg.startsWith('point:')){const [x,y]=arg.slice(6).split(',').map(Number);return {point:{x,y}};}if(arg.startsWith('rn:'))return {reactNative:arg.slice(3)};if(arg.startsWith('legacy:'))return {legacy:arg.slice(7)};if(arg.startsWith('text:'))return {text:arg.slice(5)};if(arg.startsWith('id:'))return {id:arg.slice(3)};if(arg.startsWith('accessibilityId:'))return {accessibilityId:arg.slice(16)};return {ref:arg};}
let previousCommand='tapOn';
function changeCommand(next){
  if(previousCommand===next)return;
  if(next==='inputText'&&previousCommand!=='swipe'&&!noArgumentCommands.has(previousCommand)){
    const from=value('argument');if(from){byId('input-target').value=from;if(from===pickedArgument)pickedTarget=from;}
    byId('argument').value='';pickedArgument=undefined;
  }else if(previousCommand==='inputText'){
    const from=value('input-target');byId('argument').value=next==='swipe'||noArgumentCommands.has(next)?'':from;
    pickedArgument=from===pickedTarget?from:undefined;byId('input-target').value='';pickedTarget=undefined;
  }else if(next==='swipe'||noArgumentCommands.has(next)||previousCommand==='swipe'||noArgumentCommands.has(previousCommand)){
    byId('argument').value='';pickedArgument=undefined;
  }
  previousCommand=next;
}
byId('command').addEventListener('change',()=>{changeCommand(value('command'));StudioWorkspace.sync();});
for(const button of document.querySelectorAll('[data-flow-command]'))button.onclick=()=>{
  if(recordBusy)return;byId('command').value=button.dataset.flowCommand;changeCommand(value('command'));StudioWorkspace.sync();
};
function updateCommandPreview(){
  const cmd=value('command'),arg=value('argument'),target=cmd==='inputText'?value('input-target'):noArgumentCommands.has(cmd)||cmd==='swipe'?'':arg;
  const exact=nodes.length&&target&&keyboardLocators.includes(target);
  byId('target-ref').textContent=target||'Chưa chọn selector';
  byId('target-meta').textContent=exact?'Duy nhất trong snapshot · xác minh khi chạy.':target.startsWith('point:')?'Tọa độ fallback · kiểm tra trước khi chạy.':target?'Backend xác minh khi chạy.':'Nhập catalog ref đã xác minh.';
  // Source preview is intentionally redacted for text/expected payloads. Actual exact refs stay in the editable form.
  byId('command-preview').textContent=cmd==='inputText'?'- inputText:\n    text: '+(variableRef.test(arg)?arg:'<variable reference>')+'\n    sensitive: true'+(target?'\n    target: <selector>':''):cmd==='assertText'?'- assertText:\n    target: <selector>\n    text: <expected text>':cmd==='swipe'?'- swipe: '+(['up','down','left','right'].includes(arg)?arg:'<direction>'):noArgumentCommands.has(cmd)?'- '+cmd:'- '+cmd+': <selector>';
  for(const b of document.querySelectorAll('[data-flow-command]'))b.setAttribute('aria-pressed',String(b.dataset.flowCommand===cmd));
}
const metadata=()=>({version:1,id:value('id'),name:value('name'),tags:['recorded']});
function invalidateReview(){reviewDigest=undefined;byId('reviewed').checked=false;byId('save').disabled=true;byId('diff').textContent='Review required';}
for(const id of ['yaml','file'])byId(id).addEventListener('input',()=>{invalidateReview();markEditor();byId('accept-recording-replace').checked=false;if(pendingRecording)setRecordingStatus('Draft đã sửa · recording vẫn giữ riêng.');});
for(const id of ['argument','input-target','expected'])byId(id).addEventListener('input',()=>{updateCommandPreview();StudioWorkspace.sync();});
byId('reviewed').addEventListener('change',()=>{byId('save').disabled=!reviewDigest||!byId('reviewed').checked;});
byId('accept-recording-replace').addEventListener('change',()=>StudioWorkspace.sync());
function updateDraftFromRecording(yaml){
  if(typeof yaml!=='string')throw new Error('Invalid recording response');
  if(value('yaml')!==baseline){setPendingRecording(yaml);setRecordingStatus('Đã ghi lệnh · draft giữ nguyên, review recording mới.');return false;}
  baseline=yaml;byId('yaml').value=yaml;setPendingRecording(undefined);invalidateReview();markEditor();setRecordingStatus('Đã đồng bộ · Validate & review trước khi lưu.');return true;
}
async function previewRecording(){const r=await request(recordPath()+'/draft','POST',metadata());updateDraftFromRecording(r.yaml);}
wire('action',async()=>{
  const cmd=value('command'),arg=value('argument');let payload;
  if(cmd==='inputText'){
    if(!variableRef.test(arg))throw new Error('Interactive input requires a variable reference');
    payload={text:arg,sensitive:true,...(value('input-target')?{target:selector(value('input-target'))}:{})};inputAttempted=true;
  }else if(cmd==='swipe')payload={direction:arg};
  else if(cmd==='assertText')payload={target:selector(arg),text:value('expected')};
  else if(noArgumentCommands.has(cmd))payload=null;
  else payload=selector(arg);
  clearEvidence();
  const r=await request(recordPath()+'/action','POST',{[cmd]:payload});
  if(!Number.isInteger(r.steps)||r.steps<1)throw new Error('Invalid recorder response');
  stepCount=r.steps;invalidateReview();byId('step-count').textContent=r.steps+' bước';
  feedback('OK','Command '+cmd+' executed · '+r.steps+' recorded step(s).');
  // The action is real, not simulated. If preview refresh fails, preserve both the recorded steps and draft.
  try{await previewRecording();}catch{setRecordingStatus('Lệnh đã ghi; chưa thể đồng bộ draft. Dùng Preview recording để thử lại (không chạy lại lệnh).');feedback('WARN','Recording preview unavailable. Recorded steps retained.');}
  notice('Recorded '+r.steps+' step(s)');
});
wire('draft',async()=>{await previewRecording();});
wire('apply-recording',()=>{
  if(pendingRecording===undefined||!byId('accept-recording-replace').checked)throw new Error('Confirm replacing draft first');
  baseline=pendingRecording;byId('yaml').value=baseline;setPendingRecording(undefined);invalidateReview();markEditor();setRecordingStatus('Đã thay draft theo xác nhận.');feedback('INFO','Draft replaced with recording after confirmation.');
});
function diff(before,after){
  const a=before.split('\n'),b=after.split('\n');let start=0,endA=a.length,endB=b.length;
  while(start<endA&&start<endB&&a[start]===b[start])start++;
  while(endA>start&&endB>start&&a[endA-1]===b[endB-1]){endA--;endB--;}
  if(start===endA&&start===endB)return 'No changes from recorded preview';
  return ['Changed block at line '+(start+1),...a.slice(start,endA).map(x=>'- '+x),...b.slice(start,endB).map(x=>'+ '+x)].join('\n');
}
wire('validate-draft',async()=>{invalidateReview();const file=value('file'),yaml=value('yaml');const r=await request('/api/draft/validate','POST',{file,yaml});if(file!==value('file')||yaml!==value('yaml'))throw new Error('Draft changed during validation');reviewDigest=r.digest;byId('diff').textContent=diff(baseline,yaml);byId('draft-review-details').open=true;feedback('OK','Draft validated. Review before saving.');notice('Valid YAML · '+r.steps+' top-level steps · review before saving');});
wire('save',async()=>{if(!reviewDigest||!byId('reviewed').checked)throw new Error('Validate and review current draft first');const r=await request('/api/draft/save','POST',{file:value('file'),yaml:value('yaml'),digest:reviewDigest});savedFile=r.file;invalidateReview();byId('replay').disabled=false;feedback('OK','New flow saved. Explicit run still required.');notice('Saved '+r.file);await SynoraRunner.ctx.loadSuites();});
wire('replay',()=>{if(recordId)throw new Error('End recorder session before replay');if(!savedFile)throw new Error('Save a new flow first');notice('Flow selected. Review device/environment and click Run to replay.');location.hash='#/suite/'+encodeURIComponent(savedFile);});
wire('end',async()=>{await request(recordPath(),'DELETE');recordId=undefined;recordDevice=undefined;recordEnv=undefined;inputAttempted=false;clearEvidence();feedback('OK','Recorder session closed.');notice('Session closed');});
byId('clear-feedback').onclick=()=>{feedbackEntries=[];byId('flow-log').replaceChildren();syncFeedbackCount();};
byId('copy-feedback').onclick=async()=>{
  if(!feedbackEntries.length)return;
  try{const copied=await MobileLegacyLog.copyText(feedbackEntries.map(e=>`${e.at}  ${e.level.padEnd(4)}  ${e.message}`).join('\n'));if(copied===false)throw new Error('Copy unavailable');notice('Execution output copied');}catch{notice('Không thể sao chép log.',true);}
};
function syncFlowStudio(){
  const busy=recordBusy,session=!!recordId;
  // Shared workspace owns device locks and session button state. This is an additional evidence-policy guard.
  if(session&&recordEnv!=='synthetic')byId('inspect').disabled=true;
  setPreviewStatus(!session?'Idle':recordEnv!=='synthetic'?'Preview unavailable':inputAttempted?'Evidence sealed':byId('screenshot').hidden?'Ready to inspect':'Synthetic');
  byId('source-open').disabled=busy||!value('source-flow');
  byId('source-run').disabled=busy||!loadedSource||loadedSource.id!==value('source-flow');
  byId('source-flow').disabled=busy;byId('source-filter').disabled=busy;
  byId('apply-recording').disabled=busy||pendingRecording===undefined||!byId('accept-recording-replace').checked;
  byId('accept-recording-replace').disabled=busy;
  for(const id of ['yaml','file','id','name','argument','input-target','expected','command','candidate','locator-search'])byId(id).disabled=busy;
  for(const b of document.querySelectorAll('[data-flow-command]'))b.disabled=busy;
  // Keep the actionable safety hints visible; general selector syntax is disclosed on demand.
  const cmd=value('command');
  const blockedHint=byId('record-hint').textContent;
  byId('record-hint').textContent=/cấu hình|chưa cấu hình/i.test(blockedHint)&&!session?'Device profile chưa cấu hình.':busy?'Đang thực hiện thao tác…':byId('start').disabled&&!session?'Device đang bận · chọn device khác hoặc chờ run.':'Chỉ ghi lệnh Execute & append.';
  byId('command-hint').hidden=cmd!=='inputText'&&cmd!=='swipe';
  if(cmd==='inputText')byId('command-hint').textContent='Chỉ dùng tham chiếu biến; không nhập dữ liệu thật.';
  if(cmd==='swipe')byId('command-hint').textContent='up / down / left / right';
  byId('selector-help').hidden=cmd==='inputText'||cmd==='swipe'||noArgumentCommands.has(cmd);
  updateCommandPreview();markEditor();
}
StudioWorkspace.init().catch(e=>notice(e.message,true));
