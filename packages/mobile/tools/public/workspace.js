'use strict';
// Mobile is an adapter inside exactly the same renderer as Web / API / DB Testing.
const StudioWorkspace=(()=>{
  const $=id=>document.getElementById(id),ctx=SynoraRunner.ctx,pending=new Set();
  const stateLabels={online:'online',offline:'offline',unauthorized:'chưa cấp quyền',not_found:'không tìm thấy',paired:'đã ghép đôi',developer_mode_off:'tắt Developer Mode',unconfigured:'chưa cấu hình',unknown:'chưa xác định',installed:'đã cài',missing:'thiếu',ready:'sẵn sàng'};
  const readLabels=stateLabels,initial='Kiểm tra không mở session; runner xác minh kết nối khi thực thi.';
  let devices=[],activeItem=null,checking=false,readyVersion=0,accountSelect=null,readyTimer,readySnapshot=null,readyFailed=false,activeRunUpdate,activeChecklist;
  const currentEnv=()=>value('env').trim();
  const allowedDevices=()=>activeItem?.type==='suite'&&activeItem.devices?.length?devices.filter(d=>activeItem.devices.includes(d.id)):devices;
  function populateDevices(preferred=value('device')){const list=allowedDevices();$('device').replaceChildren();for(const d of list)option($('device'),d.id,d.id+' · '+d.platform+(d.configured?'':' (chưa cấu hình)'));if(list.some(d=>d.id===preferred))$('device').value=preferred;}
  function populateAccount(preferred){
    const slot=$('mobile-account-slot');slot.replaceChildren();accountSelect=null;slot.hidden=!activeItem?.account;
    if(activeItem?.account){accountSelect=MobileSuiteAccounts.render(activeItem,'suite-user',()=>{resetReady();},preferred,()=>value('dataset'));slot.append(accountSelect.panel);}
  }
  function populateDatasets(preferred=value('dataset')){const s=activeItem;const env=currentEnv();const locked=s?.type==='suite'&&s.envs?.length===1;const allow=s?.type==='suite'?s.datasets:undefined;const ids=(ctx.S.mobileDatasets||[]).filter(d=>d.environment===env&&(!allow||allow.includes(d.id))).map(d=>d.id);$('dataset-field').hidden=!s;const select=$('dataset');select.replaceChildren();option(select,'',allow||s?.dataset?'Chọn dataset…':'Dữ liệu mặc định của environment');for(const id of ids)option(select,id,id);if(ids.includes(preferred))select.value=preferred;else if(ids.includes(s?.dataset))select.value=s.dataset;else select.value='';$('dataset-note').textContent=locked?'Env cố định · chỉ dataset cùng env.':'Dataset chỉ theo env; không hiển thị giá trị.';}
  const configured=()=>!!devices.find(d=>d.id===value('device'))?.configured;
  const hasRun=()=>Array.from(ctx.S.runs.values()).some(r=>ctx.isActive(r)&&String(r.scope||'').split(',').map(x=>x.trim()).includes(value('device')));
  const park=node=>$('mobile-storage').append(node);
  function badge(id,label,tone){const e=$(id);e.textContent=label;e.className='tag'+(tone==='warn'?' warn':tone==='ok'?' ok':'');}
  const shellScope=()=>activeItem?.type==='suite';
  const requiredDataset=()=>shellScope()&&(activeItem.dataset||activeItem.datasets);
  const validEnv=()=>ctx.S.mobileEnvironments?.includes(currentEnv());
  function readinessBlock(){
    if(!readySnapshot)return null;
    if(readySnapshot.profile===false)return 'Device profile chưa cấu hình.';
    if(['offline','unauthorized','not_found','developer_mode_off','unconfigured'].includes(readySnapshot.transport))return 'Thiết bị: '+(readLabels[readySnapshot.transport]||readLabels.unknown)+'. Xử lý kết nối rồi kiểm tra lại.';
    if(readySnapshot.driver==='missing')return 'Thiếu Appium driver cho thiết bị. Cài driver rồi kiểm tra lại.';
    return null;
  }
  function scopeIssues(){
    const problems=[];
    if(activeItem?.active===false||activeItem?.archived)problems.push('Suite/flow đang tạm tắt hoặc lưu trữ; cần nghiệm thu trước khi chạy.');
    if(!validEnv())problems.push('Chọn môi trường đã cấu hình.');
    if(requiredDataset()&&!value('dataset'))problems.push('Chọn dataset được cho phép trong environment.');
    if(accountSelect?.blocked())problems.push(accountSelect.blocked());
    if(recordBusy||(recordId&&recordDevice===value('device')))problems.push('Kết thúc phiên Record trên device này hoặc chọn device khác.');
    if(!configured())problems.push('Cấu hình device profile trước khi chạy.');
    if(shellScope()&&readinessBlock())problems.push(readinessBlock());
    if(activeChecklist?.blocked())problems.push('Chọn ít nhất một flow có thể chạy.');
    return problems;
  }
  function paintPreflight(){
    const state=$('mobile-preflight-state'),list=$('mobile-preflight-problems');if(!state)return;state.hidden=!shellScope();if(state.hidden){if(list){list.hidden=true;list.replaceChildren();delete list.dataset.problems;}return;}
    const problems=scopeIssues();
    if(list){const key=problems.join(' | ');list.hidden=!problems.length;if(list.dataset.problems!==key){list.dataset.problems=key;list.replaceChildren(...problems.map(problem=>{const item=document.createElement('li');item.textContent=problem;return item;}));}}
    if(problems.length){badge('mobile-preflight-state','Preflight · Chưa sẵn sàng · '+problems.length+' vấn đề','warn');state.title=problems.join(' ');}
    else if(hasRun()){badge('mobile-preflight-state','Preflight · Device đang có run, sẽ xếp hàng','warn');state.removeAttribute('title');}
    else if(Array.from(ctx.S.runs.values()).filter(r=>r.status==='running').length>=ctx.S.maxParallel){badge('mobile-preflight-state','Preflight · Đủ slot, sẽ xếp hàng','warn');state.removeAttribute('title');}
    else if(checking){badge('mobile-preflight-state','Preflight · Đang kiểm tra');state.removeAttribute('title');}
    else if(readyFailed||!readySnapshot){badge('mobile-preflight-state','Preflight · Chưa xác minh','warn');state.removeAttribute('title');}
    else if(!['online','paired'].includes(readySnapshot.transport)||readySnapshot.driver!=='installed'){badge('mobile-preflight-state','Preflight · Kết nối cần runner xác minh','warn');state.removeAttribute('title');}
    else{badge('mobile-preflight-state','Preflight · Có thể gửi run · backend còn xác minh lease/port','ok');state.removeAttribute('title');}
  }
  function clearReady(){
    clearTimeout(readyTimer);readyTimer=undefined;readyVersion++;checking=false;readySnapshot=null;readyFailed=false;
  }
  function resetReady(){
    clearReady();$('mobile-readiness').hidden=!shellScope();
    for(const [id,label] of [['profile','Profile'],['transport','Thiết bị'],['driver','Driver'],['appium','Appium'],['credential','Credential'],['totp','TOTP']])badge(id+'-status',label+': chưa kiểm tra');
    $('setup-hint').textContent=initial;
    if(shellScope()&&activeItem?.active!==false&&!activeItem?.archived&&configured()&&validEnv())readyTimer=setTimeout(()=>void checkReady(),180);
    sync();
  }
  async function checkReady(){
    clearTimeout(readyTimer);readyTimer=undefined;
    const version=++readyVersion;checking=true;readySnapshot=null;readyFailed=false;$('mobile-readiness').hidden=false;sync();$('setup-hint').textContent='Đang kiểm tra cấu hình và kết nối…';
    try{
      const r=await request('/api/readiness?'+new URLSearchParams({device:value('device'),env:value('env').trim()}));
      if(version!==readyVersion)return;
      const localConfigured=devices.find(d=>d.id===value('device'))?.configured;
      readySnapshot={profile:typeof r.profile==='boolean'?r.profile:undefined,transport:r.transport,driver:r.driver,appium:r.appium};
      badge('profile-status','Profile: '+(r.profile&&localConfigured?'đã cấu hình':r.profile===false?'chưa cấu hình':'chưa xác định'),r.profile&&localConfigured?'ok':'warn');
      badge('transport-status','Thiết bị: '+(readLabels[r.transport]||readLabels.unknown),r.transport==='online'||r.transport==='paired'?'ok':'warn');
      badge('driver-status','Driver: '+(readLabels[r.driver]||readLabels.unknown),r.driver==='installed'?'ok':'warn');
      badge('appium-status','Appium: '+(r.appium?'đang phản hồi':'sẽ tự khởi động nếu cần'),r.appium?'ok':'warn');
      if(activeItem?.account){badge('credential-status',accountSelect?.id()?'User catalog: đủ điều kiện':'User catalog: chưa sẵn sàng',accountSelect?.id()?'ok':'warn');badge('totp-status','TOTP: kiểm tra khi run');}
      else{badge('credential-status','Credential: '+(readLabels[r.credentials]||readLabels.unknown),r.credentials==='ready'?'ok':'warn');badge('totp-status','TOTP: '+(r.totp==='ready'?'sẵn sàng':'nhập thủ công'),r.totp==='ready'?'ok':'warn');}
      $('setup-hint').textContent=[...(Array.isArray(r.guidance)?r.guidance.filter(x=>typeof x==='string'):[]),initial].join(' ');
    }catch(e){if(version===readyVersion){readyFailed=true;$('setup-hint').textContent='Không thể kiểm tra kết nối. Thử lại; runner xác minh cấu hình trước khi mở session.';}}
    finally{if(version===readyVersion){checking=false;sync();}}
  }

  function sync(){
    const session=!!recordId,busy=recordBusy;
    const disabled=(id,state)=>{$(id).disabled=!!state;};
    const editingRecord=ctx.S.route.name==='page'&&ctx.S.route.id==='record';
    disabled('device',(session&&editingRecord)||busy);disabled('env',(session&&editingRecord)||busy||(activeItem?.type==='suite'&&activeItem.envs?.length===1));disabled('check-setup',checking||!value('device')||!value('env').trim());
    disabled('start',!configured()||session||hasRun()||busy);for(const id of ['inspect','end','action','draft'])disabled(id,!session||busy);
    disabled('validate-draft',!value('yaml').trim()||busy);disabled('save',!reviewDigest||!$('reviewed').checked||busy);disabled('replay',!savedFile||busy);disabled('reviewed',!reviewDigest||busy);
    const evidence=!$('screenshot').hidden;
    $('picker-fields').hidden=!evidence;$('screen-placeholder').hidden=evidence;disabled('use-candidate',!evidence||!value('candidate')||busy);
    const command=value('command');$('input-target-field').hidden=command!=='inputText';$('expected-field').hidden=command!=='assertText';
    const noArgument=['back','launchApp','stopApp','hideKeyboard'].includes(command);
    $('argument-field').hidden=noArgument;$('command-hint').hidden=noArgument;
    $('argument-label').textContent=command==='inputText'?'Biến dữ liệu':command==='swipe'?'Hướng':'Selector';
    $('argument').placeholder=command==='inputText'?'Biến dữ liệu trong environment':command==='swipe'?'up / down / left / right':'auth.home / id:resource-id / text:nhãn';
    $('command-hint').textContent=command==='inputText'?'Chỉ dùng tham chiếu biến, không dùng thông tin đăng nhập thật.':command==='swipe'?'Chọn một trong bốn hướng.':'Dùng catalog ref hoặc tiền tố id:, accessibilityId:, rn:, legacy:, text:, point:.';
    badge('record-state',session?'Session đang mở · '+recordDevice:'Session chưa mở',session?'ok':'idle');

    badge('draft-state',reviewDigest?'YAML hợp lệ':'Chưa duyệt',reviewDigest?'ok':'');
    $('record-hint').textContent=!configured()?'Cấu hình device profile rồi kiểm tra kết nối trước khi mở session.':'Recorder chỉ ghi lệnh Execute & append. Chạm trực tiếp trên điện thoại không tự tạo bước YAML.';
    if(typeof syncFlowStudio==='function')syncFlowStudio();
    paintPreflight();activeRunUpdate?.();
    if(ctx.S.route.name==='suite'&&ctx.S.screen)ctx.refreshHint();
  }
  function recordPage(el){
    activeItem=null;activeRunUpdate=undefined;activeChecklist=undefined;clearReady();populateAccount();$('case-evidence-setting').hidden=true;populateDevices();populateDatasets();
    const recorder=$('mobile-recorder'),form=$('mobile-config');
    const requested=ctx.S.mobileRecordSelection;delete ctx.S.mobileRecordSelection;
    if(recordId&&recordDevice){$('device').value=recordDevice;$('env').value=recordEnv||'';}
    else if(!recordBusy&&requested&&devices.some(d=>d.id===requested.device&&d.configured)&&ctx.S.mobileEnvironments?.includes(requested.env)){
      $('device').value=requested.device;$('env').value=requested.env;populateDatasets();
    }
    el.replaceChildren(recorder);$('record-config-slot').append($('record-config'));$('record-device-slot').append(form);resetReady();
    return {dispose(){park(form);park(recorder);}};
  }
  async function loadSuites(){
    const [suites,flows,profiles,envs,datasets]=await Promise.all(['/api/suites?includeArchived=true','/api/flows','/api/devices','/api/environments','/api/datasets'].map(p=>request(p)));ctx.S.mobileDatasets=datasets;ctx.S.mobileEnvironments=envs;
    if(typeof setFlowStudioSources==='function')setFlowStudioSources(flows);
    const prev=value('device');devices=profiles;populateDevices(prev);$('environments').replaceChildren();
    envs.forEach(e=>option($('environments'),e,e));if(profiles.some(d=>d.id===prev))$('device').value=prev;
    populateDatasets();if(prev!==value('device'))resetReady();
    const suiteGroup=x=>x.env?.length?x.env[0].toUpperCase():'Chưa gán môi trường';
    const entries=(items,type)=>items.map(x=>({id:x.id,name:x.name,type,path:type==='suite'?x.relativePath:'flows/'+x.relativePath,group:type==='suite'?suiteGroup(x):(x.relativePath.split('/').length>1?x.relativePath.split('/')[0]:'Mobile'),active:x.active!==false&&!x.archived,hidden:type==='flow'||!!x.archived,archived:!!x.archived,account:x.account,users:x.users,cases:x.cases,lifecycle:x.lifecycle,tags:[...(type==='flow'?[{t:'flow'}]:x.archived?[{t:'Archived'}]:[]),...(x.tags||[]).map(t=>({t}))],search:type+' '+x.relativePath,envs:x.env||[],dataset:x.dataset,datasets:x.datasets,devices:x.devices,maxParallel:x.maxParallel,flowDatasets:x.flowDatasets||[],owners:x.owner||[]}));
    sync();return [...entries(suites,'suite'),...entries(flows,'flow')];
  }
  function runScreen(s,el){
    const form=$('mobile-config'),prevEnv=value('env'),prevDevice=value('device');activeItem=s;
    if(s.type==='suite'&&s.envs?.length===1)$('env').value=s.envs[0];
    populateDevices(s.type==='suite'&&s.devices?.length?s.devices[0]:undefined);populateDatasets('');populateAccount();$('case-evidence-setting').hidden=false;el.replaceChildren(form);
    const layout=el.closest('.run-layout'),cta=layout?.querySelector('.run-cta');layout?.classList.add('mobile-launch-workbench');
    const resizeCta=cta&&layout?new ResizeObserver(()=>layout.style.setProperty('--mobile-cta-height',Math.ceil(cta.getBoundingClientRect().height)+'px')):null;if(resizeCta)resizeCta.observe(cta);
    const launchSummary=document.createElement('div');launchSummary.id='mobile-selection-summary';launchSummary.className='mobile-selection-summary';launchSummary.setAttribute('aria-live','polite');if(cta)cta.prepend(launchSummary);
    const checklist=s.type==='suite'?MobileSuiteCases.render(s,()=>{paintPreflight();activeRunUpdate?.();ctx.refreshHint();}):null;activeChecklist=checklist;
    // One desktop workbench with separate testplan and configuration panes.
    // Move (never clone) the exact runner form and checklist so guards, IDs and
    // selectedCaseIds keep their original source of truth.
    let metrics,metricValues=[];
    if(checklist&&!checklist.panel.hidden){
      const node=(tag,cls,txt)=>{const n=document.createElement(tag);n.className=cls;if(txt!==undefined)n.textContent=txt;return n;};
      metrics=node('div','mobile-suite-metrics');metrics.setAttribute('aria-label','Tổng quan kế hoạch và phạm vi chạy');
      for(const [name,sub] of [['Manual plan','Manual TC đã chọn / tổng'],['Selected variants','Đã chọn / có thể chạy'],['Device scope','Đã chọn / đã cấu hình'],['Lifecycle','Setup / teardown bắt buộc']]){
        const card=node('div','mobile-suite-metric'),v=node('strong','mobile-suite-metric-value','—');metricValues.push(v);
        card.append(node('span','mobile-suite-metric-label',name),v,node('small','mobile-suite-metric-sub',sub));metrics.append(card);
      }
      const grid=node('div','mobile-suite-launch-grid'),cfg=node('section','mobile-suite-config-panel'),head=node('div','mobile-suite-pane-head');
      head.append(node('h2','panel-title','Run configuration'),node('span','mobile-suite-pane-meta','Scope · preflight'));
      cfg.append(head,form);
      const parallel=node('div','mobile-suite-parallel');
      parallel.append(node('span','mobile-suite-metric-label','Parallel strategy'),node('strong','mobile-suite-parallel-title','Matrix · full selection per device'),node('p','sr-note','Chọn nhiều device tại Device Lab; không chia tự động case.'));
      const parallelHelp=node('details','mobile-help');parallelHelp.append(node('summary',null,'Cách chạy matrix'),node('p','sr-note','Mỗi device dùng cùng subset đã chọn, environment, dataset và quyền user. Không tự chia case giữa thiết bị.'));parallel.append(parallelHelp);
      cfg.append(parallel);grid.append(checklist.panel,cfg);el.replaceChildren(metrics,grid);
      const tag=(x,t)=>(x.tags||[]).some(a=>(typeof a==='string'?a:a?.t)===t);
      const current=tag(s,'end-to-end')?'end-to-end':tag(s,'manual-plan-full')?'manual-plan-full':null;
      if(current){
        const siblings=ctx.S.suites.filter(x=>x.type==='suite'&&!x.archived&&x.group===s.group&&x.account?.role===s.account?.role&&x.account?.core===s.account?.core&&JSON.stringify([...(x.envs||[])].sort())===JSON.stringify([...(s.envs||[])].sort()));
        const choices=node('div','msc-plan-choices'),linkFor=(name,tone)=>{
          const matches=siblings.filter(x=>tag(x,tone)),target=tone===current?s:matches.length===1?matches[0]:null;
          const a=node(target?'a':'span','btn ghost btn-sm'+(tone===current?' selected':''),name);
          if(target){a.href='#/suite/'+encodeURIComponent(target.id);if(tone===current)a.setAttribute('aria-current','page');}
          else{a.setAttribute('aria-disabled','true');a.title='Không có suite tương ứng duy nhất trong cùng scope';}
          return a;
        };choices.setAttribute('aria-label','Loại test plan trong cùng scope');choices.append(linkFor('End to End','end-to-end'),linkFor('Full Plan','manual-plan-full'));
        checklist.panel.querySelector('.msc-head')?.append(choices);
      }
    }else if(checklist)el.append(checklist.panel);
    let matrix;
    function matrixIssue(){
      if(s.active===false||s.archived)return 'Suite tạm tắt hoặc lưu trữ.';
      if(checklist?.blocked())return 'Chọn ít nhất một flow có thể chạy.';
      if(!validEnv()||requiredDataset()&&!value('dataset'))return 'Chọn environment/dataset hợp lệ.';
      return accountSelect?.blocked()||null;
    }
    if(s.type==='suite'&&s.devices?.length>1){
      matrix=document.createElement('a');matrix.className='btn ghost mobile-launch-matrix';matrix.href='#/p/device-lab';matrix.textContent='Chạy suite trên nhiều thiết bị (Device Lab)';
      matrix.onclick=e=>{if(matrixIssue()){e.preventDefault();return;}ctx.S.mobileLabSelection=s.id;ctx.S.mobileLabCases={suite:s.id,ids:checklist?.ids(),user:accountSelect?.id(),device:value('device'),dataset:value('dataset')};};
      if(cta)cta.insertBefore(matrix,cta.querySelector('#sr-btn-run'));else el.append(matrix);
    }
    activeRunUpdate=()=>{
      const m=checklist?.summary();
      launchSummary.textContent=m?(m.manual?m.selectedManual+'/'+m.manual+' manual TC · ':'')+m.selected+'/'+m.enabled+' variants đã chọn'+(m.hidden?' · '+m.hidden+' ngoài bộ lọc':'')+(m.lifecycle?' · '+m.lifecycle+' lifecycle tự động':''):(s.type==='suite'?'Suite · chưa có checklist variant':'Flow execution');
      if(m&&metricValues.length){const vals=[m.manual?m.selectedManual+'/'+m.manual:String(m.manual),m.selected+'/'+m.enabled,(configured()?'1':'0')+'/'+allowedDevices().filter(d=>d.configured).length,String(m.lifecycle)];metricValues.forEach((v,i)=>{v.textContent=vals[i];});}
      if(matrix){const issue=matrixIssue();matrix.setAttribute('aria-disabled',String(!!issue));matrix.title=issue||'Giữ nguyên subset, user và dataset để chọn nhiều thiết bị.';}
    };
    resetReady();
    const hint=()=>{
      const problems=scopeIssues();
      if(problems.length)return {block:ctx.esc(problems[0])+(problems.length>1?' · +'+(problems.length-1)+' vấn đề cần xử lý':'')};
      const context='Env: <b>'+ctx.esc(currentEnv())+'</b>'+(s.account?' · Core/role: <b>'+ctx.esc(s.account.core+' / '+s.account.role)+'</b>':'')+' · Dataset: <b>'+ctx.esc(value('dataset')||'Mặc định')+'</b>'+(accountSelect?.label()?' · User: <b>'+ctx.esc(accountSelect.label())+'</b>':'')+' · Device: <b>'+ctx.esc(value('device'))+'</b>';
      return {html:context,slotHint:hasRun()?'Device đang có run · phiên sẽ xếp hàng.':checking?'Đang kiểm tra kết nối; runner xác minh lease/port trước khi chạy.':'Runner xác minh lease/port và slot trước khi chạy; nếu bận sẽ xếp hàng.'};
    };
    return {hint,openDetail:true,getBody(debug){const h=hint();if(h.block)throw Error(h.block);return {[s.type]:s.id,...(checklist?.body()||{}),...(accountSelect?.body()||{}),device:value('device'),env:currentEnv(),dataset:value('dataset')||undefined,debug:debug==='debug',caseEvidence:debug!=='debug'&&$('case-evidence').checked};},
      runLabel:checklist&&!checklist.panel.hidden?'Run selection':(s.type==='suite'?'Run suite':undefined),
      buttons:s.type==='flow'?[{label:'Debug',icon:'bug',value:'debug',openDetail:true}]:[],meta:body=>({env:body.env,scope:body.device,dataset:body.dataset}),dispose:()=>{resizeCta?.disconnect();activeRunUpdate=undefined;activeChecklist=undefined;activeItem=null;clearReady();populateAccount();$('env').value=prevEnv;populateDevices(prevDevice);populateDatasets();park(form);}};
  }
  function norm(raw){
    const id=raw.id||raw.runId,previous=ctx.run(id),sum=raw.summary||{},isSuite=raw.kind==='suite'||sum.flowId==='suite'||Array.isArray(sum.summaries),steps=isSuite?(sum.summaries||sum.steps||[]):(sum.steps||[]),planned=isSuite?(sum.matrix?.planned??sum.planned??steps.length):steps.length;
    const saved=ctx.S.suites.find(s=>s.id===raw.name||s.name===raw.name),name=saved?.name||sum.name||raw.name||previous?.suiteName||'Mobile run';
    const path=saved?.id||previous?.suiteId||raw.name||'',links=[];
    // Only use execution-time scope snapshots. Never infer role/core from a suite
    // that may have been edited since this run or resolve a login from the catalog.
    const select=raw.selection||sum.selection,old=previous?.historyScope||{};
    const deviceIds=v=>(Array.isArray(v)?v:typeof v==='string'?v.split(',').map(x=>x.trim()):[]).filter(d=>typeof d==='string'&&/^[A-Za-z0-9_.-]{1,200}$/.test(d)&&d!=='matrix');
    const historyScope={
      role:select?(/^[A-Z][A-Z0-9_-]{0,31}$/.test(select.role||'')?select.role:undefined):old.role,
      core:select?(typeof select.core==='string'?select.core:undefined):old.core,
      selectedUser:select?(/^user-[a-f0-9]{32}$/.test(select.selectedUser||'')?select.selectedUser:undefined):old.selectedUser,
      devices:select?deviceIds(select.devices):(old.devices?.length?old.devices:deviceIds(raw.device||sum.device))
    };
    const allure=raw.allureReportPath||sum.allureReportPath;
    if(typeof allure==='string'&&/^\/reports\/[\da-f-]{36}\/allure\.html$/i.test(allure))links.push({label:'Allure 3',href:allure,primary:true});
    if(typeof raw.reportHtmlPath==='string' && /^\/reports\/[\da-f-]{36}\/report\.html$/i.test(raw.reportHtmlPath)){links.push({label:'HTML report',href:raw.reportHtmlPath,primary:!links.length});links.push({label:'PDF',href:raw.reportHtmlPath.replace(/report\.html$/,'report.pdf'),download:true});}
    return {id,historyScope,historyKind:raw.kind||previous?.historyKind||(isSuite?'suite':'flow'),status:raw.status==='passed'||raw.status==='failed'?'done':raw.status,failed:raw.status==='failed',cancelled:raw.status==='cancelled',suiteId:path,suiteName:name,suitePath:saved?.path||previous?.suitePath||'',scope:raw.device||sum.device||previous?.scope||'',env:raw.env||sum.environment||previous?.env||'',dataset:raw.dataset||sum.dataset||previous?.dataset||'',queuedAt:raw.startedAt||sum.startedAt||previous?.queuedAt,startedAt:raw.startedAt||sum.startedAt||previous?.startedAt,endedAt:sum.endedAt||raw.endedAt||previous?.endedAt,links,waitReason:typeof raw.waitReason==='string'?raw.waitReason:undefined,progress:MobileRunProgress.isSnapshot(raw.progress)?raw.progress:previous?.progress,summary:steps.length||planned?{total:Math.max(planned,steps.length),pass:steps.filter(s=>s.status==='passed').length,fail:steps.filter(s=>s.status==='failed').length,error:steps.filter(s=>s.status==='error').length}:previous?.summary};
  }
  // Only a valid authoritative status response can end a run. Transient SSE/
  // polling failures retain the last snapshot; do not report a false failure.
  const pollHealth=new Map();
  function attach(id,h){
    const base='/api/run/'+encodeURIComponent(id),es=new EventSource(base+'/stream');
    const health={state:'connecting',logState:'stream',receivedAt:0};pollHealth.set(id,health);
    let closed=false,inFlight=false,again=false,timer,nextAt=0,controller,logController,failures=0;
    const repaintHealth=()=>{if(ctx.S.route.name==='run'&&ctx.S.route.id===id)ctx.S.detail?.update?.(ctx.run(id));};
    const dispose=()=>{if(closed)return;closed=true;clearTimeout(timer);controller?.abort();logController?.abort();es.close();pollHealth.delete(id);};
    function schedule(delay=900){if(closed)return;if(inFlight){again=true;return;}const when=Date.now()+delay;if(timer&&nextAt<=when)return;clearTimeout(timer);nextAt=when;timer=setTimeout(()=>{timer=undefined;void poll();},delay);}
    async function boundedRead(url,isLog=false){const abort=new AbortController();if(isLog)logController=abort;else controller=abort;const cutoff=setTimeout(()=>abort.abort(),5000);
      try{const response=await fetch(url,{cache:'no-store',signal:abort.signal});if(!response.ok)throw Error('Status unavailable');return await response.json();}finally{clearTimeout(cutoff);}}
    // SSE has no event IDs and replays its buffer after reconnect. If it drops,
    // reconcile the same already-sanitized log endpoint by suffix/prefix
    // overlap (not a Set: identical log lines may be meaningful repetitions).
    let fetchingLog=false;
    async function catchUpLog(){if(closed||health.logState!=='polling'||fetchingLog)return;fetchingLog=true;try{
      const payload=await boundedRead(base+'/log',true);if(closed||!Array.isArray(payload.lines)||payload.lines.some(l=>typeof l!=='string'))return;
      const next=payload.lines,prior=ctx.lines(id);let overlap=Math.min(prior.length,next.length);while(overlap>0&&(prior[prior.length-overlap]!==next[0]||!next.slice(0,overlap).every((line,i)=>line===prior[prior.length-overlap+i])))overlap--;
      for(const line of next.slice(overlap))h.line(line);
    }catch{/* Status remains independent of console availability. */}finally{fetchingLog=false;}}
    async function poll(){if(closed||inFlight)return;inFlight=true;let terminal=false;try{
      const raw=await boundedRead(base+'/status');if(closed)return;
      if(!raw||!['queued','running','passed','failed','error','cancelled'].includes(raw.status))throw Error('Invalid run status');
      failures=0;health.receivedAt=Date.now();health.state=health.logState==='polling'?'polling':'live';
      if(!['queued','running'].includes(raw.status)){terminal=true;await catchUpLog();if(closed)return;dispose();h.done(raw);sync();}
      else{h.status(raw);sync();void catchUpLog();}
    }catch{if(!closed){failures++;health.state='reconnecting';repaintHealth();}}finally{
      inFlight=false;if(!closed&&!terminal){const delay=failures?Math.min(10000,900*(2**Math.min(failures,4))):(again?220:900);again=false;schedule(delay);}
    }}
    es.onmessage=e=>{if(closed||health.logState!=='stream')return;try{h.line(String(JSON.parse(e.data)));}catch{h.line(String(e.data));}};
    es.addEventListener('progress',()=>{if(!failures)schedule(220);});
    es.addEventListener('done',()=>{es.close();if(!failures)schedule(0);});
    es.onerror=()=>{if(closed)return;es.close();health.logState='polling';repaintHealth();if(!failures)schedule(0);};
    void poll();return dispose;
  }
  function renderDetail(r,el){
    const base='/api/run/'+encodeURIComponent(r.id);let disposed=false;
    const queueReason=document.createElement('p');queueReason.className='hint-warn';queueReason.id='mobile-queue-reason';el.append(queueReason);
    function queueHint(run){queueReason.hidden=run?.status!=='queued';queueReason.textContent=queueReason.hidden?'':run.waitReason||'Đang chờ điều kiện runner; chưa xác nhận thời điểm bắt đầu.';}queueHint(r);
    const progress=MobileRunProgress.create(r.id,r);el.append(progress.node);
    const terminalPanel=el.parentElement?.querySelector(':scope > .term-wrap');if(terminalPanel)progress.consolePanel.append(terminalPanel);else progress.consolePanel.textContent='Không có console cho run này.';
    progress.update(r,pollHealth.get(r.id));
    const traceMeta=document.createElement('div');traceMeta.className='mobile-trace-meta toolbar';
    if(r.dataset){const data=document.createElement('span');data.className='sr-note';data.textContent='Dataset: '+r.dataset;traceMeta.append(data);}
    const labLink=document.createElement('a');labLink.className='btn ghost btn-sm';labLink.href='#/p/device-lab';labLink.textContent='Device Lab · màn hình & log';traceMeta.append(labLink);el.insertBefore(traceMeta,progress.node);
    const row=document.createElement('div');row.className='toolbar mobile-debug-controls';el.insertBefore(row,progress.node);
    let painting=false,actionPending=false;
    for(const [action,label] of [['next','Next step'],['continue','Continue run']]){
      const b=document.createElement('button');b.type='button';b.className='btn ghost';b.textContent=label;b.disabled=true;
      b.onclick=async()=>{if(disposed||actionPending)return;actionPending=true;row.querySelectorAll('button').forEach(x=>x.disabled=true);try{await request(base+'/debug/'+action,'POST',{});}catch(e){notice(e.message,true);}finally{actionPending=false;await paint();}};row.append(b);
    }
    const hint=document.createElement('span');hint.className='sr-note';hint.setAttribute('role','status');row.prepend(hint);
    async function paint(){if(disposed||painting)return;if(!ctx.isActive(ctx.run(r.id))){row.hidden=true;return;}
      painting=true;try{const d=await request(base+'/debug/state');if(disposed)return;row.hidden=!d.paused;hint.textContent=d.paused?'Debug paused · Step '+d.paused.id+' · '+d.paused.command:'';row.querySelectorAll('button').forEach(b=>b.disabled=actionPending||!d.paused);}catch{row.hidden=true;}finally{painting=false;}}
    row.hidden=true;void paint();const interval=setInterval(()=>{progress.tick();void paint();},900);
    return {update(next){queueHint(next);progress.update(next,pollHealth.get(r.id));},dispose(){disposed=true;clearInterval(interval);}};
  }
  async function showCaseReports(parent){
    const btn=$('mobile-case-history');if(btn)btn.disabled=true;
    if(!parent||parent.historyKind!=='suite'||!/^[0-9a-f-]{36}$/i.test(parent.id))return;
    try{
      const rows=await request('/api/runs?includeCaseReports=true&suiteRunId='+encodeURIComponent(parent.id));
      const cases=rows.filter(r=>r.kind==='suite-case'&&r.suiteRunId===parent.id);
      const safeLink=(p,kind)=>typeof p==='string'&&new RegExp('^/reports/[0-9a-f-]{36}/'+kind+'[.]html$','i').test(p),link=(p,kind,label)=>safeLink(p,kind)?'<a class="btn ghost btn-sm" target="_blank" rel="noopener" href="'+ctx.esc(p)+'">'+ctx.esc(label)+'</a>':'';
      const table=cases.map(r=>'<tr><td>'+ctx.esc(r.startedAt||'')+'</td><td>'+ctx.esc(r.name||r.id)+'</td><td>'+ctx.esc(r.device||'')+'</td><td>'+ctx.esc(r.status)+'</td><td>'+link(r.reportHtmlPath,'report','Case HTML')+link(r.allureReportPath,'allure','Legacy Allure')+'</td></tr>').join('');
      const parentLink=parent.links.find(l=>l.label==='Allure 3')||parent.links.find(l=>l.label==='HTML report');
      await ctx.modal({title:'Case diagnostics / legacy reports',sub:parent.suiteName+' · '+cases.length+' báo cáo con được liên kết; không tính lại vào lịch sử chính.',wide:true,html:(parentLink?'<p><a class="btn ghost btn-sm" target="_blank" rel="noopener" href="'+ctx.esc(parentLink.href)+'">Mở report tổng</a></p>':'')+(cases.length?'<div class="tbl-wrap" style="max-height:60vh;overflow:auto"><table><thead><tr><th>Thời gian</th><th>Case</th><th>Device</th><th>Trạng thái</th><th>Chi tiết lưu local</th></tr></thead><tbody>'+table+'</tbody></table></div>':'<p>Chưa có báo cáo con được liên kết với lượt suite này.</p>'),buttons:[{label:'Đóng',value:true}]});
    }catch(e){ctx.toast('Không tải được case diagnostics: '+e.message,'err');}finally{if(btn)btn.disabled=false;}
  }
  // Live Run is a real run chooser, not an autoplay demo or an inferred
  // device/session. Each link goes to an exact run ID already returned by the runner.
  function livePage(el){
    const node=(tag,cls,txt)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(txt!==undefined)n.textContent=txt;return n;};
    const head=node('div','page-head'),title=node('div'),tools=node('div','toolbar'),body=node('section','panel mobile-live-chooser'),rows=node('div','mobile-live-rows');
    title.append(node('h1','page-title','Live Run'),node('p','page-sub','Chọn đúng phiên đang chạy hoặc chờ để mở Execution Trace.'));
    const history=node('a','btn ghost','Lịch sử run');history.href='#/history';tools.append(history);head.append(title,tools);
    const heading=node('div','panel-hd'),kicker=node('h2','panel-title','Active execution'),count=node('span','tag');heading.append(kicker,count);body.append(heading,rows);el.replaceChildren(head,body);
    let fingerprint='';
    function paint(){
      const active=[...ctx.S.runs.values()].filter(r=>ctx.isActive(r));
      const key=JSON.stringify(active.map(r=>[r.id,r.status,r.suiteName,r.env,r.scope,r.waitReason,r.summary?.total,r.summary?.pass,r.summary?.fail,r.summary?.error]));
      if(key===fingerprint)return;fingerprint=key;count.textContent=active.length+' đang chạy/chờ';
      const prior=rows.contains(document.activeElement)?document.activeElement.dataset.liveRun:null;
      const next=active.map(r=>{
        const item=node('article','mobile-live-run-row'),main=node('div','mobile-live-run-main'),link=node('a','btn primary','Mở trace');
        link.href='#/run/'+encodeURIComponent(r.id);link.dataset.liveRun=r.id;link.setAttribute('aria-label','Mở trace '+(r.suiteName||'Mobile run'));
        main.append(node('strong',null,r.suiteName||'Mobile run'),node('small',null,[r.env,r.scope,r.dataset].filter(Boolean).join(' · ')||'Không ghi nhận scope'));
        if(r.status==='queued')main.append(node('p','sr-note',r.waitReason||'Đang chờ runner phân bổ'));
        const label=node('span','tag '+(r.status==='running'?'ok':'warn'),r.status==='running'?'Đang chạy':'Đang chờ');
        item.append(main,label,link);return item;
      });
      if(!next.length){const empty=node('div','empty mobile-live-empty'),actions=node('div','toolbar');empty.append(node('b',null,'Không có run đang chạy hoặc chờ'),node('span',null,'Chọn phạm vi chạy hoặc mở báo cáo đã lưu.'));for(const [label,href] of [['Chọn suite','#/'],['Mở Device Lab','#/p/device-lab']]){const a=node('a','btn ghost',label);a.href=href;actions.append(a);}empty.append(actions);next.push(empty);}
      rows.replaceChildren(...next);if(prior)[...rows.querySelectorAll('a[data-live-run]')].find(a=>a.dataset.liveRun===prior)?.focus({preventScroll:true});
    }
    paint();const timer=setInterval(paint,1000);return {dispose(){clearInterval(timer);}};
  }
  // Keep the actual shared nav in the top header. The main workspace uses
  // the full viewport; no additional sidebar or duplicate route structure.
  function mountWorkbench(){
    const header=document.querySelector('.syn-header'),nav=header?.querySelector('.nav'),main=$('sr-main');
    if(!header||!nav||!main||nav.classList.contains('studio-top-nav'))return;
    nav.classList.add('studio-top-nav');nav.setAttribute('aria-label','Điều hướng Studio');
    for(const key of ['p:record','suites','p:device-lab','p:live','history']){const item=nav.querySelector('[data-sr-nav="'+key+'"]');if(item)nav.append(item);}
    const sizeHeader=()=>document.body.style.setProperty('--studio-header-height',header.getBoundingClientRect().height+'px');
    const headerObserver=new ResizeObserver(sizeHeader);headerObserver.observe(header);sizeHeader();
    const slot=$('sr-slot');if(slot){slot.setAttribute('role','button');slot.setAttribute('tabindex','0');slot.setAttribute('aria-label','Mở hàng đợi chạy test');slot.addEventListener('keydown',e=>{if(e.key==='Escape'&&slot.getAttribute('aria-expanded')==='true'){e.preventDefault();slot.click();slot.focus();}else if(slot.tagName!=='BUTTON'&&(e.key==='Enter'||e.key===' ')){e.preventDefault();slot.click();}});}
    const updateA11y=()=>{
      if(slot)slot.setAttribute('aria-label','Mở hàng đợi chạy test · '+(slot.querySelector('#sr-slot-text')?.textContent||''));
      nav.querySelectorAll('[data-sr-nav]').forEach(a=>{if(a.classList.contains('active'))a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');});
      // Shared filter chips are span-based. Add semantics and keyboard activation
      // only in Mobile without replacing the shared event delegation.
      main.querySelectorAll('.chip[data-fenv],.chip[data-fowner],.chip[data-group]').forEach(c=>{c.setAttribute('role','button');c.setAttribute('tabindex','0');c.setAttribute('aria-pressed',String(c.classList.contains('on')));});
      main.querySelectorAll('button.icon-btn[title]:not([aria-label])').forEach(b=>b.setAttribute('aria-label',b.title));
      // History is read-only in Mobile. Give reports visible labels (not only an
      // ambiguous external-link icon) and keep row navigation keyboard accessible.
      main.querySelectorAll('.tbl-wrap .row-actions a[title]:not([data-studio-labelled])').forEach(a=>{
        a.setAttribute('data-studio-labelled','true');a.setAttribute('aria-label',a.title);const t=document.createElement('span');t.textContent=a.title;a.append(t);
      });
      main.querySelectorAll('.tbl-wrap tbody tr[data-id]').forEach(tr=>tr.setAttribute('tabindex','0'));
      const last=main.querySelector('.tbl-wrap thead th:last-child');if(last&&!last.textContent.trim())last.textContent='Báo cáo';
      const hist=main.querySelector('.mobile-history-workbench'),scope=hist?.querySelector('.history-scope-panel');
      const histTable=hist?.querySelector('.tbl-wrap');if(histTable&&!histTable.hasAttribute('tabindex')){histTable.setAttribute('tabindex','0');histTable.setAttribute('role','region');histTable.setAttribute('aria-label','Bảng lịch sử run · cuộn ngang nếu cần');}

      const row=ctx.S.histSelectedRun&&ctx.run(ctx.S.histSelectedRun);
      if(scope&&row&&!scope.querySelector('.mobile-history-run-summary')){
        const wrap=document.createElement('section');wrap.className='mobile-history-run-summary';wrap.setAttribute('aria-label','Tổng hợp lượt chạy đã chọn');
        const title=document.createElement('h3');title.className='panel-title';title.textContent=row.historyKind==='suite'?'Suite report · Allure 3':'Flow report';wrap.append(title);
        const counts=row.summary;
        const note=document.createElement('p');note.className='sr-note';
        if(counts&&Number.isFinite(counts.total)&&counts.total>0){
          const strip=document.createElement('div');strip.className='mobile-history-mini-stats';
          for(const [label,count] of [['PASS',counts.pass],['FAIL',counts.fail],['ERROR',counts.error],['TOTAL',counts.total]]){
            const cell=document.createElement('div'),k=document.createElement('span'),v=document.createElement('strong');k.textContent=label;v.textContent=Number.isFinite(count)?String(count):'—';cell.append(k,v);strip.append(cell);
          }
          wrap.append(strip);note.textContent=row.historyKind==='suite'?'Lượt variant + lifecycle, không phải số manual TC.':'Step thực tế do runner ghi nhận.';
        }else note.textContent='Chưa có số liệu thực thi được ghi nhận cho lượt này.';
        wrap.append(note);
        const artifacts=document.createElement('p');artifacts.className='sr-note';artifacts.textContent=row.links?.some(l=>l.label==='Allure 3')?'Allure 3 tổng chứa log/evidence nếu đã lưu.':'Chưa có Allure 3 tổng · evidence chưa xác nhận.';
        wrap.append(artifacts);scope.append(wrap);
      }
    };
    main.addEventListener('keydown',e=>{if((e.key==='Enter'||e.key===' ')&&e.target.matches?.('.chip[role="button"],.tbl-wrap tbody tr[data-id]')){e.preventDefault();e.target.click();}});
    const observer=new MutationObserver(updateA11y);observer.observe(main,{childList:true,subtree:true});observer.observe(nav,{attributes:true,attributeFilter:['class'],subtree:true});if(slot)observer.observe(slot,{childList:true,subtree:true});
    updateA11y();
  }
  async function init(){
    const setting=$('case-evidence-setting'),policy=setting?.querySelector('p.sr-note');
    if(policy&&!setting.querySelector('.mobile-help')){
      const concise=document.createElement('p');concise.className='sr-note mobile-evidence-summary';concise.textContent='Chỉ màn hình đã duyệt; video cần allowCaseRecording. Bỏ qua login/PIN/OTP.';
      const help=document.createElement('details');help.className='mobile-help';const summary=document.createElement('summary');summary.textContent='Điều kiện lưu evidence';
      policy.before(concise,help);help.append(summary,policy);
    }
    for(const id of ['command','candidate','yaml','reviewed'])$(id).addEventListener('input',sync);
    $('device').addEventListener('change',resetReady);$('env').addEventListener('input',()=>{populateDatasets('');accountSelect?.refresh();resetReady();});$('dataset').addEventListener('change',()=>{accountSelect?.refresh();resetReady();});$('check-setup').onclick=checkReady;
    ctx.S.maxParallel=4;
    if(location.hash==='#/record')history.replaceState(null,'','#/p/record');
    if(location.hash==='#/run')history.replaceState(null,'','#/');
    const recIcon='<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="12" r="6"/></svg>';
    await SynoraRunner.init({noun:{suite:'Suite',suites:'Suites',unit:'mục chạy',units:'mục chạy'},subtitle:'Test explorer · chọn suite hoặc flow để cấu hình phiên chạy',historyHint:'1 báo cáo/lượt suite; số mục gồm case và lifecycle (flow lẻ: step)',historyWorkbench:true,queueWorkbench:true,historyDiagnostics:showCaseReports,hiddenLabel:'flow lẻ / suite lưu trữ',groupSuites:false,suiteMeta:{editEnv:false,editOwner:true,canEditOwner:s=>s.type==='suite',save:async(s,p,ctx)=>({owners:(await ctx.api('PATCH','/api/suite-meta',{id:s.id,owner:p.owner,expectedOwner:s.owners||[]})).owner})},
      endpoints:{history:'/api/runs'},loadSuites,norm,runScreen,attach,renderDetail,suiteFacts:async s=>[{k:'Loại',v:s.type==='suite'?'Suite':'Flow'},...(s.type==='suite'?[{k:'Environment',v:s.envs?.join(', ')||'Chưa gán'},{k:'Dataset mặc định',v:s.dataset||'Mặc định theo env'},{k:'Parallel limit',v:Math.min(s.maxParallel??1,4)+' / 4 slot Studio'},...(s.flowDatasets?.length?[{k:'Dataset theo flow',v:s.flowDatasets.map(f=>f.dataset+' · '+f.flow).join(', ')}]:[])]:[])],pages:[{id:'device-lab',label:'Device Lab',icon:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="4" y="3" width="7" height="17" rx="1.5"/><rect x="13" y="6" width="7" height="14" rx="1.5"/><path d="M7 17h1m9 0h1"/></svg>',render:DeviceLab.render},{id:'record',label:'Flow Studio',icon:recIcon,render:recordPage},{id:'live',label:'Live Run',icon:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M2 12h5l3-7 4 14 3-7h5"/></svg>',render:livePage}]});
    mountWorkbench();resetReady();
  }
  return {init,pending,sync};
})();
