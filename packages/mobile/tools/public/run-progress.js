'use strict';
// Mobile-only live snapshot UI. Only pre-computed, safe progress metadata is displayed;
// never parse the terminal, resolved selectors, request args or page source.
const MobileRunProgress=(()=>{
  const statusLabels={queued:'Đang chờ',running:'Đang chạy',passed:'PASS',failed:'FAIL',error:'Lỗi hạ tầng / cấu hình',cancelled:'Đã huỷ','not-run':'Chưa chạy'};
  const tones={queued:'wait',running:'running',passed:'ok',failed:'err',error:'err',cancelled:'muted','not-run':'muted'};
  const terminal=new Set(['passed','failed','error','cancelled','not-run']);
  const el=(tag,cls,text)=>{const node=document.createElement(tag);if(cls)node.className=cls;if(text!==undefined)node.textContent=String(text);return node;};
  const list=value=>Array.isArray(value)?value:[];
  const safeText=(v,fallback='—')=>typeof v==='string'&&v.trim()?v.trim().slice(0,400):fallback;
  const num=v=>Number.isSafeInteger(v)&&v>=0?v:0;
  const status=v=>Object.hasOwn(statusLabels,v)?v:'queued';
  const label=v=>statusLabels[status(v)];
  const names={setup:'Setup',teardown:'Teardown'};
  function badge(value){const code=status(value);const node=el('span','mp-badge mp-tone-'+tones[code],label(code));node.dataset.status=code;return node;}
  function text(node,value){if(node.textContent!==String(value))node.textContent=String(value);}
  function setBadge(node,value){const code=status(value);if(node.dataset.status===code)return;node.className='mp-badge mp-tone-'+tones[code];node.dataset.status=code;text(node,label(code));}
  function count(x={}){const out={};for(const k of ['total','queued','running','passed','failed','error','cancelled','notRun','completed'])out[k]=num(x?.[k]);return out;}
  function duration(item){
    if(Number.isFinite(item?.durationMs)&&item.durationMs>=0)return item.durationMs<1000?Math.round(item.durationMs)+'ms':(item.durationMs/1000).toFixed(1)+'s';
    if(item?.startedAt&&(item?.endedAt||item?.status==='running')){const d=(item.endedAt?Date.parse(item.endedAt):Date.now())-Date.parse(item.startedAt);if(Number.isFinite(d)&&d>=0)return d<1000?d+'ms':(d/1000).toFixed(1)+'s';}
    return '—';
  }
  const stepOf=c=>c?.currentStep||list(c?.steps).find(s=>s?.status==='running');
  const caseName=c=>safeText(c?.name,safeText(c?.id,'Testcase'));
  const phase=c=>names[c?.phase]||'Testcase';
  const stepName=s=>safeText(s?.description,safeText(s?.command,'Chưa có step'));
  // The device may legitimately have no current case while queued, after fail-fast or
  // after a case finished. Only fall back to a queued/finished case with its own status.
  function displayedCase(d){
    const cases=list(d?.cases);
    const current=cases.find(c=>c.key===d?.currentCaseKey)||cases.find(c=>c?.status==='running');
    if(current)return current;
    if(d?.status==='queued'||d?.status==='running'){
      const next=cases.find(c=>c?.status==='queued');if(next)return next;
    }
    return cases.filter(c=>terminal.has(c?.status)).sort((a,b)=>(Date.parse(b?.endedAt)||0)-(Date.parse(a?.endedAt)||0)||(num(b.ordinal)-num(a.ordinal)))[0]||cases[0];
  }
  function meter(labelText){
    const wrap=el('div','mp-meter'),line=el('div','mp-meter-label'),caption=el('span',null,labelText),number=el('strong',null,'0 / 0');
    line.append(caption,number);const track=el('div','mp-track');track.setAttribute('role','progressbar');track.setAttribute('aria-label',labelText);track.setAttribute('aria-valuemin','0');
    const fill=el('span','mp-fill');track.append(fill);wrap.append(line,track);
    return {node:wrap,update(done,total){
      done=Math.min(num(done),num(total));total=num(total);text(number,done+' / '+total);
      track.setAttribute('aria-valuemax',String(total||1));track.setAttribute('aria-valuenow',String(done));track.setAttribute('aria-valuetext',done+' / '+total);fill.style.width=(total?done/total*100:0)+'%';
    }};
  }
  // Distinct mapped manual references are not execution counts. An unmapped
  // variant is never inferred to be a manual TC; setup/teardown are separate.
  function caseCounts(cases){
    const business=cases.filter(c=>!c.phase),lifecycle=cases.filter(c=>c.phase==='setup'||c.phase==='teardown');
    return {manual:new Set(business.map(c=>c.manualReference).filter(Boolean)).size,variants:new Set(business.map(c=>JSON.stringify([c.id,c.ordinal]))).size,executions:business.length,lifecycle:lifecycle.length,unmapped:business.filter(c=>!c.manualReference).length,
      businessDone:business.filter(c=>terminal.has(c.status)).length,lifecycleDone:lifecycle.filter(c=>terminal.has(c.status)).length};
  }
  function countsView(){
    const wrap=el('div','mp-summary'),cards=el('div','mp-metric-cards'),metricValues=[],business=meter('Lượt variant đã kết thúc / bỏ qua'),life=meter('Setup / teardown đã xử lý'),scope=el('div','mp-scope-counts'),results=el('div','mp-result-counts');
    for(const item of ['Manual mapped','Distinct variants','Device executions','Lifecycle']){
      const card=el('div','mp-metric-card'),value=el('strong','mp-metric-value','0');metricValues.push(value);card.append(el('span','mp-metric-label',item),value);cards.append(card);
    }
    wrap.append(cards,scope,business.node,life.node,results);
    return {node:wrap,update(p){const cases=list(p.devices).flatMap(d=>list(d.cases));const stats=caseCounts(cases),data=count(p.counts);
      metricValues.forEach((v,i)=>text(v,[stats.manual,stats.variants,stats.executions,stats.lifecycle][i]));
      text(scope,stats.manual+' manual TC có mapping · '+stats.variants+' variant riêng biệt · '+stats.executions+' lượt thực thi trên thiết bị'+(stats.unmapped?' · '+stats.unmapped+' lượt chưa map manual':''));
      business.update(stats.businessDone,stats.executions);life.update(stats.lifecycleDone,stats.lifecycle);life.node.hidden=!stats.lifecycle;
      results.replaceChildren(...[['passed','PASS','ok'],['failed','FAIL','err'],['error','Lỗi hạ tầng/cấu hình','err'],['cancelled','Huỷ','muted'],['notRun','Chưa chạy','muted'],['queued','Đang chờ','wait'],['running','Đang chạy','running']].filter(([k])=>data[k]||['passed','failed'].includes(k)).map(([k,name,tone])=>el('span','mp-result mp-tone-'+tone,name+' '+data[k])));
      results.setAttribute('aria-label','Kết quả tất cả lượt, gồm lifecycle');
    }};
  }
  const failure=c=>['failed','error'].includes(c?.status);
  const manualGroup=c=>c.phase?'Lifecycle · '+phase(c):c.manualReference?'Manual · '+safeText(c.manualReference):'Chưa map manual';
  const compareFailure=(a,b)=>Number(failure(b))-Number(failure(a))||num(a.ordinal)-num(b.ordinal);
  // Lifecycle rows are derived only from authoritative timestamped step events,
  // never from global Appium output or inferred start/end times.
  function lifecycleRows(s){
    const renderer=window.MobileLegacyLog;if(!renderer?.row)return [];
    const valid=at=>typeof at==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(at)&&Number.isFinite(Date.parse(at));
    const rows=[];
    if(valid(s.startedAt))rows.push(renderer.row({at:s.startedAt,level:'STEP',message:'Bắt đầu step '+num(s.index)}));
    for(const n of list(s.notices).slice(-48))if(valid(n?.at)&&typeof n?.message==='string')rows.push(renderer.row({at:n.at,level:/timed out|unavailable|required;|no code sent/.test(n.message)?'WARN':'INFO',message:safeText(n.message)}));
    if(terminal.has(s.status)&&valid(s.endedAt)){
      const level=({passed:'PASS',failed:'FAIL',error:'ERR',cancelled:'WARN','not-run':'WARN'})[s.status];
      const recordedDuration=Number.isFinite(s.durationMs)&&s.durationMs>=0?' · '+duration(s):'';
      rows.push(renderer.row({at:s.endedAt,level,message:label(s.status)+recordedDuration+(s.failureDetail?' · '+safeText(s.failureDetail):'')}));
    }
    return rows;
  }
  let pipelineSequence=0;
  function createDevice(openConsole){
    const card=el('article','mp-device'),hd=el('div','mp-device-head'),device=el('strong','mp-device-name'),platform=el('span','mp-platform'),devStatus=badge('queued');
    hd.append(device,platform,devStatus);
    const cases=meter('Lượt thực thi trên device'),focus=el('div','mp-current'),caseHd=el('div','mp-current-head'),which=el('span','mp-kicker','Testcase'),caseStatus=badge('queued');
    caseHd.append(which,caseStatus);
    const caseId=el('div','mp-case-id'),name=el('strong','mp-case-name'),group=el('p','mp-group'),manualRef=el('p','mp-group');
    const activeNote=el('p','mp-active-note'),resetFocus=el('button','btn ghost btn-sm mp-follow','Theo dõi bước đang chạy');resetFocus.type='button';focus.append(activeNote,caseHd,caseId,name,group,manualRef,resetFocus);
    const stepBox=el('div','mp-step'),stepHd=el('div','mp-current-head'),stepLabel=el('span','mp-kicker','Step'),stepStatus=badge('queued');
    stepHd.append(stepLabel,stepStatus);const desc=el('strong','mp-step-name'),command=el('p','mp-command'),manualNote=el('p','mp-step-detail'),expectedNote=el('p','mp-step-detail'),stepsMeter=meter('Các bước đã xử lý');
    const compare=el('div','mp-step-compare'),expected=el('section','mp-step-expectation'),observed=el('section','mp-step-actual'),actualNote=el('p','mp-step-detail'),evidence=el('section','mp-step-evidence'),evidenceNote=el('p','mp-step-detail');
    expected.append(el('span','mp-kicker','Manual expected'),expectedNote);observed.append(el('span','mp-kicker','Actual · runner status'),actualNote);evidence.append(el('span','mp-kicker','Evidence'),evidenceNote);compare.append(expected,observed,evidence);
    stepBox.append(stepHd,desc,command,manualNote,compare,stepsMeter.node);focus.append(stepBox);
    const details=el('details','mp-steps'),summary=el('summary',null,'Pipeline · từng bước'),stepsList=el('div','mp-steps-list'),pipelineToolbar=el('div','mp-pipeline-toolbar'),toggleAll=el('button','btn ghost btn-sm','Mở tất cả'),pipelineId='mp-pipeline-'+(++pipelineSequence);
    toggleAll.type='button';stepsList.id=pipelineId;toggleAll.setAttribute('aria-controls',pipelineId);pipelineToolbar.append(el('span','mp-pipeline-hint','Runner log đã lọc theo từng step · không phải Appium raw.'),toggleAll);details.append(summary,pipelineToolbar,stepsList);
    const tree=el('section','mp-tree'),treeHead=el('h3','panel-title','Manual → variant'),treeRows=el('div','mp-tree-list');tree.append(treeHead,treeRows);
    const focusStack=el('div','mp-focus-stack');focusStack.append(focus);card.append(hd,cases.node,details,focusStack,tree);let stepKey='',lastCaseKey='',treeKey='',chosen='',chosenStep='',lastDevice,filter='all',order=false;
    const folded=new Set(),disclosure=new Map();
    let expansionCase='';
    const isOpen=(s)=>disclosure.has(s.id)?disclosure.get(s.id):s.status==='running'||failure(s);
    toggleAll.onclick=()=>{const c=list(lastDevice?.cases).find(c=>c.key===chosen)||displayedCase(lastDevice);const steps=list(c?.steps),next=!steps.every(isOpen);for(const s of steps)disclosure.set(s.id,next);stepKey='';update(lastDevice,filter,order);};
    resetFocus.onclick=()=>{chosen='';chosenStep='';if(lastDevice)update(lastDevice,filter,order);};
    function renderTree(d){
      const cases=list(d.cases),groups=new Map();
      const visible=cases.filter(c=>filter==='all'||(filter==='failed'?failure(c):filter==='active'?['running','queued'].includes(c.status):c.status===filter));
      for(const c of order?[...visible].sort(compareFailure):visible){const key=manualGroup(c);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(c);}
      const hash=JSON.stringify([filter,order,chosen,[...folded],cases.map(c=>[c.key,c.id,c.name,c.status,c.manualReference,c.phase,c.stepIndex,c.stepTotal,c.startedAt,c.endedAt])]);
      if(treeKey===hash)return;treeKey=hash;
      const active=document.activeElement,focusKey=treeRows.contains(active)?active?.dataset?.focusKey:null;
      const result=[];
      for(const [name,items] of groups){
        const block=el('div','mp-tree-group'),toggle=el('button','mp-tree-toggle');toggle.type='button';toggle.dataset.focusKey='g:'+name;toggle.setAttribute('aria-expanded',String(!folded.has(name)));toggle.textContent=(folded.has(name)?'▸ ':'▾ ')+name+' · '+items.length;toggle.onclick=()=>{folded.has(name)?folded.delete(name):folded.add(name);renderTree(d);};block.append(toggle);
        if(!folded.has(name))for(const c of items){
          const row=el('button','mp-tree-row'+(terminal.has(c.status)&&c.status!=='not-run'?' mp-recent-row':''));row.type='button';row.dataset.focusKey='c:'+c.key;row.dataset.caseStatus=status(c.status);row.dataset.caseKey=safeText(c.key,'');row.setAttribute('aria-pressed',String(chosen===c.key||(!chosen&&displayedCase(d)?.key===c.key)));
          const content=el('span','mp-tree-title');content.append(el('strong',null,caseName(c)),el('small',null,safeText(c.id)+' · '+num(c.stepIndex)+'/'+num(c.stepTotal)+' step'));
          row.append(content,badge(c.status),el('span','mp-duration',duration(c)));row.onclick=()=>{if(chosen!==c.key)chosenStep='';chosen=c.key;update(d,filter,order);details.open=true;if(innerWidth<1200)focus.scrollIntoView({block:'nearest'});};block.append(row);
        }result.push(block);
      }
      treeRows.replaceChildren(...(result.length?result:[el('p','sr-note','Không có mục khớp bộ lọc.')]));
      if(focusKey)Array.from(treeRows.querySelectorAll('button')).find(x=>x.dataset.focusKey===focusKey)?.focus({preventScroll:true});
    }
    function update(d,whichFilter='all',failureFirst=false){lastDevice=d;filter=whichFilter;order=failureFirst;
      card.dataset.device=safeText(d.id,'Device');card.dataset.deviceId=safeText(d.id,'Device');text(device,safeText(d.id,'Device'));text(platform,safeText(d.platform,'').toUpperCase());setBadge(devStatus,d.status);
      const dc=count(d.counts);cases.update(dc.completed,dc.total);
      const live=displayedCase(d),selected=list(d.cases).find(c=>c.key===chosen);if(!selected)chosen='';const c=selected||live;
      if(c?.key!==lastCaseKey)chosenStep='';
      if(c?.key!==expansionCase){disclosure.clear();expansionCase=c?.key;details.open=list(c?.steps).some(s=>s.status==='running'||failure(s));}
      if(chosenStep&&!list(c?.steps).some(s=>s.id===chosenStep))chosenStep='';
      focus.hidden=!c;details.hidden=!c||!list(c?.steps).length;renderTree(d);resetFocus.hidden=!chosen&&!chosenStep;
      activeNote.hidden=(!chosen||chosen===live?.key)&&!chosenStep;
      text(activeNote,live?'Đang xem lựa chọn · Run hiện tại: '+caseName(live)+' · '+label(live.status)+(stepOf(live)?' · Step '+num(stepOf(live).index):''):'Đang xem mục đã chọn');
      if(!c){delete focus.dataset.caseKey;delete stepBox.dataset.stepId;stepsList.replaceChildren();stepKey='';lastCaseKey='';return;}
      const cstatus=status(c.status);const key=safeText(c.key,'');focus.dataset.caseKey=key;focus.dataset.caseStatus=cstatus;
      text(which,phase(c)+' · '+num(c.ordinal)+'/'+num(c.total)+' · '+duration(c));setBadge(caseStatus,cstatus);
      text(caseId,safeText(c.id,key||'—'));text(name,caseName(c));text(group,safeText(c.group,''));group.hidden=!safeText(c.group,'');
      text(manualRef,c.manualReference?'Manual: '+safeText(c.manualReference):'');manualRef.hidden=!c.manualReference;
      const current=list(c.steps).find(s=>s.id===chosenStep)||stepOf(c),total=num(current?.total||c.stepTotal);if(current?.id)stepBox.dataset.stepId=safeText(current.id);else delete stepBox.dataset.stepId;
      const idx=num(current?.index||c.stepIndex);stepStatus.hidden=!current;stepBox.dataset.stepIndex=String(idx);
      text(stepLabel,total?'Step '+(idx||'—')+'/'+total+(current?.status==='running'?' · '+duration(current):''):'Step');
      if(current)setBadge(stepStatus,current.status);
      text(desc,current?stepName(current):cstatus==='running'?'Chuẩn bị bước tiếp theo…':cstatus==='queued'?'Chưa bắt đầu':cstatus==='not-run'?'Không thực thi testcase':terminal.has(cstatus)?'Không còn bước đang chạy':'Chờ bước');
      const meta=current?[safeText(current.command,''),safeText(current.selectorRef,''),safeText(current.helper,'')].filter(Boolean).filter((x,i,a)=>a.indexOf(x)===i).join(' · '):'';
      text(command,meta);command.hidden=!meta;
      const manualText=current?.manualAction?((list(current.manualSteps).length?'Manual '+current.manualSteps.join(', '):'Automation-only')+' · '+safeText(current.manualAction)):'';
      text(manualNote,manualText);manualNote.hidden=!manualText;
      text(expectedNote,current?.manualExpected?'Expected: '+safeText(current.manualExpected):'Chưa có expected được map vào step này.');
      text(actualNote,current?'Runner: '+label(current.status)+(duration(current)!=='—'?' · '+duration(current):'')+(current.failureDetail?' · '+safeText(current.failureDetail):'. Giá trị quan sát không có trong snapshot.'):'Chưa có kết quả step.');
      text(evidenceNote,'Snapshot không cung cấp evidence theo step. Mở Evidence / Report để xem artifact đã lưu.');
      stepsMeter.update(list(c.steps).filter(s=>terminal.has(s?.status)).length,num(c.stepTotal||total));
      const steps=list(c.steps),fingerprint=JSON.stringify([key,chosenStep,current?.id,steps.map(s=>[s.id,s.index,s.total,s.command,s.description,s.selectorRef,s.helper,s.manualSteps,s.manualAction,s.manualExpected,s.status,s.durationMs,s.startedAt,s.endedAt,s.notices,s.failureDetail]),[...disclosure]]);
      if(stepKey!==fingerprint){
        stepKey=fingerprint;
        const focused=stepsList.contains(document.activeElement)?document.activeElement.dataset.focusKey:null;
        const next=steps.map((s,i)=>{
          const state=status(s.status),expanded=isOpen(s),block=el('div','mp-pipeline-step'),row=el('button','mp-step-row'),dot=el('span','mp-step-order',state==='passed'?'✓':failure(s)?'!':num(s.index)),content=el('span','mp-step-content'),chevron=el('span','mp-pipeline-chevron','⌄');
          block.dataset.stepStatus=state;block.classList.toggle('expanded',expanded);
          const logId=pipelineId+'-step-'+i;
          row.type='button';row.dataset.traceStep=safeText(s.id,'');row.dataset.focusKey='step:'+i;row.setAttribute('aria-pressed',String(current?.id===s.id));row.setAttribute('aria-expanded',String(expanded));row.setAttribute('aria-controls',logId);row.setAttribute('aria-label','Xem step '+num(s.index)+' · '+stepName(s)+' · '+label(s.status));
          dot.setAttribute('aria-hidden','true');chevron.setAttribute('aria-hidden','true');
          content.append(el('strong',null,stepName(s)),el('span','mp-step-detail',[safeText(s.command,''),safeText(s.id,'')].filter(Boolean).join(' · ')));
          row.append(dot,content,badge(s.status),el('span','mp-duration',duration(s)),chevron);row.dataset.stepStatus=state;
          row.onclick=()=>{disclosure.set(s.id,!expanded);chosen=c.key;chosenStep=s.id;stepKey='';update(lastDevice,filter,order);};
          const inline=el('div','mp-pipeline-logbox');inline.id=logId;inline.hidden=!expanded;
          if(expanded){
            if(s.manualAction)inline.append(el('p','mp-step-detail',(list(s.manualSteps).length?'Manual '+s.manualSteps.join(', '):'Automation-only')+' · '+safeText(s.manualAction)));
            if(s.manualExpected)inline.append(el('p','mp-step-detail','Expected: '+safeText(s.manualExpected)));
            const rows=lifecycleRows(s),consoleBox=el('section','mp-pipeline-console legacy-log-console'),toolbar=el('div','mp-pipeline-log-toolbar'),full=el('button','mp-pipeline-output','Mở Console tổng');
            full.type='button';full.dataset.focusKey='output:'+i;full.onclick=openConsole;
            toolbar.append(el('span',null,(list(s.notices).length||s.failureDetail?'Runner step · ':'Step lifecycle · ')+rows.length+' sự kiện'),full);
            consoleBox.append(toolbar,...rows);
            if(!rows.length)consoleBox.append(el('p','mp-pipeline-unavailable','Snapshot không ghi thời điểm lifecycle.'));
            consoleBox.append(el('p','mp-pipeline-unavailable',list(s.notices).length||s.failureDetail?'Thông tin từng step do Runner ghi nhận và lọc; không phải log Appium thô.':'Runner chưa cung cấp log riêng cho step/device này. Đây là trạng thái lifecycle, không phải log Appium/Output.'));
            inline.append(consoleBox);
          }
          block.append(row,inline);return block;
        });
        lastCaseKey=key;
        toggleAll.textContent=steps.every(isOpen)?'Đóng tất cả':'Mở tất cả';
        toggleAll.setAttribute('aria-expanded',String(steps.every(isOpen)));
        stepsList.replaceChildren(...next);
        if(focused)[...stepsList.querySelectorAll('button')].find(x=>x.dataset.focusKey===focused)?.focus({preventScroll:true});
      }
      text(summary,'Pipeline · '+steps.length+' step');
    }
    return {node:card,update,tick(){const c=list(lastDevice?.cases).find(c=>c.key===chosen)||displayedCase(lastDevice);if(c){text(which,phase(c)+' · '+num(c.ordinal)+'/'+num(c.total)+' · '+duration(c));const current=list(c.steps).find(s=>s.id===chosenStep)||stepOf(c);if(current?.status==='running')text(stepLabel,'Step '+num(current.index)+'/'+num(current.total||c.stepTotal)+' · '+duration(current));}}};
  }
  const isSnapshot=p=>p?.version===1&&Array.isArray(p.devices)&&p.counts&&typeof p.counts==='object';
  function create(runId,initial){
    const panel=el('section','panel mobile-progress'),heading=el('div','panel-hd mp-head'),title=el('div');
    panel.id='mobile-run-progress';panel.dataset.runId=runId;title.append(el('h2','panel-title','Execution Trace'),el('p','sr-note','Manual, variant và step trên từng thiết bị.'));
    const freshness=el('span','mp-freshness','Đang tải tiến độ…'),healthAnnouncement=el('span','mp-health-announcement');healthAnnouncement.setAttribute('role','status');heading.append(title,freshness,healthAnnouncement);panel.append(heading);
    const body=el('div','panel-bd'),empty=el('div','mp-empty','Đang chờ thông tin từ runner…'),metrics=countsView(),workbench=el('div','mp-workbench'),left=el('div','mp-main'),right=el('aside','mp-side');
    const filters=el('div','mp-filterbar'),filterLabel=el('label',null,'Trạng thái '),filter=el('select');filter.setAttribute('aria-label','Lọc trạng thái variant và lifecycle');
    for(const [v,n] of [['all','Tất cả'],['active','Đang chạy / chờ'],['failed','FAIL / lỗi hạ tầng'],['passed','PASS'],['cancelled','Đã huỷ'],['not-run','Chưa chạy']]){const o=el('option',null,n);o.value=v;filter.append(o);}filterLabel.append(filter);
    const sortLabel=el('label','mp-sort'),sort=el('input');sort.type='checkbox';sortLabel.append(sort,document.createTextNode(' Lỗi trước'));filters.append(filterLabel,sortLabel);
    const devices=el('div','mp-devices'),tabs=el('div','mp-side-tabs'),consoleTab=el('button','btn ghost','Console'),evidenceTab=el('button','btn ghost','Evidence / Report'),consolePanel=el('div','mp-console'),evidencePanel=el('div','mp-evidence');
    consoleTab.type=evidenceTab.type='button';tabs.setAttribute('aria-label','Chi tiết run');tabs.append(consoleTab,evidenceTab);
    function chooseTab(which){const consoleOpen=which==='console';consoleTab.setAttribute('aria-pressed',String(consoleOpen));evidenceTab.setAttribute('aria-pressed',String(!consoleOpen));consolePanel.hidden=!consoleOpen;evidencePanel.hidden=consoleOpen;}
    consoleTab.onclick=()=>chooseTab('console');evidenceTab.onclick=()=>chooseTab('evidence');chooseTab('console');
    evidencePanel.append(el('p','sr-note','Chỉ hiện báo cáo đã được runner xác nhận.'));
    const evidenceHelp=el('details','mobile-help'),evidenceSummary=el('summary',null,'Evidence & quyền riêng tư');evidenceHelp.append(evidenceSummary,el('p','sr-note','Ảnh/video nếu đã lưu thuộc case trong báo cáo tổng. Snapshot không chứa preview nhạy cảm hay giá trị quan sát.'));evidencePanel.append(evidenceHelp);
    const reportLinks=el('div','mp-report-links');evidencePanel.append(reportLinks);
    right.append(tabs,consolePanel,evidencePanel);left.append(filters,devices);workbench.append(left,right);body.append(empty,metrics.node,workbench);panel.append(body);
    const cards=new Map();let lastRun=initial,lastHealth,lastFingerprint='';
    function renderLinks(run){const links=list(run?.links).filter(l=>typeof l?.href==='string'&&/^\/reports\/[0-9a-f-]{36}\/(?:allure|report)\.html$/i.test(l.href)&&l.href.split('/')[2]===runId);const key=links.map(l=>l.href).join('|');if(reportLinks.dataset.links===key)return;reportLinks.dataset.links=key;
      reportLinks.replaceChildren(...(links.length?links.map(l=>{const a=el('a','btn ghost',l.href.endsWith('allure.html')?'Mở Allure 3 tổng':'Mở HTML report');a.href=l.href;a.target='_blank';a.rel='noopener';return a;}):[el('p','sr-note','Chưa có báo cáo tổng khả dụng.') ]));}
    function refreshFreshness(run,health){const p=run?.progress,active=['queued','running'].includes(run?.status),event=Date.parse(p?.updatedAt||''),received=health?.receivedAt,stale=active&&received&&Date.now()-received>5000;
      const disconnected=active&&(health?.state==='reconnecting'||stale);const state=active?(disconnected?'Đang kết nối lại · snapshot cũ':health?.state==='polling'?'Đang cập nhật qua polling':received?'Đang nhận trạng thái':'Đang kết nối'):'Snapshot cuối';
      text(healthAnnouncement,state);text(freshness,state+(received&&active?' · Nhận '+new Date(received).toLocaleTimeString('vi-VN'):'')+(Number.isFinite(event)?' · Event '+new Date(event).toLocaleTimeString('vi-VN'):'')+(health?.logState==='polling'&&active?' · Console: polling':''));freshness.classList.toggle('live',active&&!disconnected&&!!received);freshness.classList.toggle('mp-stale',!!disconnected);}
    function render(run,health,force=false){lastRun=run;lastHealth=health;const p=run?.progress,runStatus=run?.status;refreshFreshness(run,health);renderLinks(run);
      if(!isSnapshot(p)||!p.devices.length){empty.hidden=false;text(empty,runStatus==='queued'?'Run đang chờ; chưa nhận kế hoạch.':runStatus==='running'?'Runner đang chuẩn bị snapshot.':'Run cũ không có trace · xem Output hoặc báo cáo đã lưu.');
        left.hidden=true;workbench.classList.add('mp-without-trace');metrics.node.hidden=filters.hidden=devices.hidden=true;lastFingerprint='';return;}
      empty.hidden=true;left.hidden=false;workbench.classList.remove('mp-without-trace');metrics.node.hidden=filters.hidden=devices.hidden=false;
      const fingerprint=JSON.stringify([p,filter.value,sort.checked]);if(!force&&lastFingerprint===fingerprint)return;lastFingerprint=fingerprint;metrics.update(p);
      const seen=new Set();for(const d of p.devices){if(typeof d?.id!=='string'||!d.id||seen.has(d.id))continue;seen.add(d.id);let card=cards.get(d.id);if(!card){card=createDevice(()=>{chooseTab('console');consoleTab.focus({preventScroll:true});consolePanel.scrollIntoView({block:'nearest'});});cards.set(d.id,card);devices.append(card.node);}card.update(d,filter.value,sort.checked);}
      for(const [id,card] of cards)if(!seen.has(id)){card.node.remove();cards.delete(id);}
    }
    filter.onchange=sort.onchange=()=>render(lastRun,lastHealth,true);
    render(initial,undefined);return {node:panel,consolePanel,update:(run,health)=>render(run,health),tick:()=>{refreshFreshness(lastRun,lastHealth);for(const card of cards.values())card.tick();}};
  }
  function compact(d){
    const node=el('div','mp-lab-compact');if(!d)return node;node.dataset.deviceId=safeText(d.id,'Device');
    const c=displayedCase(d),s=stepOf(c),dc=count(d.counts),head=el('div','mp-lab-status');
    head.append(badge(d.status),el('span',null,dc.completed+'/'+dc.total+' lượt thực thi'));node.append(head);
    if(c){
      node.dataset.caseKey=safeText(c.key,'');
      node.append(el('strong','mp-lab-case',phase(c)+' '+num(c.ordinal)+'/'+num(c.total)+' · '+safeText(c.id)+' · '+caseName(c)));
      const t=s?'Step '+num(s.index)+'/'+num(s.total||c.stepTotal)+' · '+stepName(s):c.status==='queued'?'Chờ bắt đầu testcase':c.status==='running'?'Chuẩn bị step':'Kết quả: '+label(c.status);
      node.append(el('span','mp-lab-step',t));
    }
    return node;
  }
  return {create,compact,isSnapshot,displayedCase};
})();
