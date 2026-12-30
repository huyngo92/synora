'use strict';
const DeviceLab=(()=>{
  const ctx=SynoraRunner.ctx;
  const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
  const button=(text,cls='btn ghost')=>el('button',cls,text);
  const label=(id,txt)=>{const n=el('label','f-label',txt);n.htmlFor=id;return n;};
  const labels={online:'Online',offline:'Offline',unauthorized:'Chưa cấp quyền',not_found:'Chưa kết nối',paired:'Đã ghép đôi',developer_mode_off:'Tắt Developer Mode',unconfigured:'Chưa cấu hình',unknown:'Chưa xác định',installed:'Đã cài',missing:'Thiếu driver',owned:'Studio quản lý',external:'Server ngoài',starting:'Đang khởi động',stopped:'Đã dừng',error:'Lỗi'};
  const badge=(text,tone='')=>el('span','tag'+(tone?' '+tone:''),text);
  function render(root){
    let provider='native',capacity=4,disposed=false,loading=false,logDevice='',logLoading=false,logEpoch=0,devices=new Map(),extras=new Map(),selected=new Set(),lastList=[],lastExtra=[],selectionChanges=new Map(),inventoryFresh=false,used=0,detailId='',detailTab='session';
    const page=el('div','lab-page');
    const head=el('div','page-head'),titles=el('div','lab-heading');titles.append(el('h1','page-title','Device Lab'));
    const refresh=button('Làm mới'),scanState=el('span','sr-note lab-scan-state','Đang phát hiện…'),headTools=el('div','lab-head-tools');const queueJump=button('Hàng đợi · 0'),configJump=button('Cấu hình','btn ghost');queueJump.setAttribute('aria-label','Mở hàng đợi và session');configJump.setAttribute('aria-label','Cấu hình chạy');titles.append(scanState);headTools.append(refresh,queueJump,configJump);head.append(titles,headTools);
    const stats=el('div','lab-stats');stats.setAttribute('aria-label','Tổng quan thiết bị và phiên chạy');stats.dataset.fresh='false';
    const metric=new Map();const metricSpecs=[['Thiết bị online','Sẵn sàng','Sẵn sàng'],['Đang sử dụng','Chưa cấu hình','Chưa cấu hình'],['Slot đang dùng',null,null],['Run chờ','Run đang chạy','Đang chạy']];
    for(const [key,subKey,caption] of metricSpecs){const box=el('div','panel lab-metric'),v=el('strong','lab-number','—');box.append(el('span','lab-metric-label',key),v);metric.set(key,v);
      if(subKey){const sub=el('span','lab-metric-caption'),n=el('strong','lab-metric-secondary','—');sub.append(document.createTextNode(caption+' · '),n);box.append(sub);metric.set(subKey,n);}stats.append(box);}
    const batch=el('section','panel'), batchHead=el('div','panel-hd');batchHead.append(el('h2','panel-title','Cấu hình chạy'),badge('Parallel'));const body=el('div','panel-bd');
    const controls=el('div','lab-controls lab-run-controls');const flow=el('select'),env=el('input'),dataset=el('select');dataset.id='lab-dataset';flow.id='lab-flow';env.id='lab-env';env.value='uat';env.setAttribute('list','environments');const go=button('Run trên thiết bị đã chọn','btn primary');let launching=false;
    const fw=el('div'),ew=el('div'),dw=el('div');fw.append(label(flow.id,'Flow / Suite'),flow);ew.append(label(env.id,'Environment'),env);dw.append(label(dataset.id,'Dataset'),dataset);controls.append(fw,ew,dw);
    const summary=el('p','sr-note lab-run-summary','Chọn thiết bị để chạy.');summary.setAttribute('role','status');summary.id='lab-run-status';go.setAttribute('aria-describedby',summary.id);
    const preflight=el('div','lab-preflight');preflight.setAttribute('aria-label','Kiểm tra trước khi chạy');
    const delta=el('div','lab-selection-delta');delta.hidden=true;delta.setAttribute('role','status');const deltaText=el('p','sr-note'),confirmSelection=button('Xác nhận danh sách thiết bị');delta.append(deltaText,confirmSelection);
    const launchBar=el('div','lab-launch-bar');const launchContext=el('div','lab-launch-context'),contextLabel=el('strong',null,'Chưa chọn thiết bị'),scopeLabel=el('p','lab-run-scope'),scopeName=el('span','lab-dock-suite'),scopeEnv=el('span','lab-dock-env'),scopeDataset=el('span','lab-dock-dataset'),dockHeading=el('div','lab-dock-heading'),scopeJump=button('Phạm vi','btn ghost lab-dock-jump'),deltaJump=button('Xem thay đổi','btn ghost lab-dock-jump');
    scopeJump.setAttribute('aria-label','Xem đầy đủ phạm vi chạy');deltaJump.hidden=true;deltaJump.setAttribute('aria-controls','lab-selection-delta');delta.id='lab-selection-delta';deltaText.tabIndex=-1;scopeLabel.append(scopeName,scopeEnv,scopeDataset);dockHeading.append(contextLabel,scopeJump,deltaJump);launchContext.append(dockHeading,scopeLabel,summary);launchBar.append(launchContext,go);
    const scopeDetails=el('div','lab-config-scope');scopeDetails.setAttribute('aria-label','Phạm vi chạy đã chọn');const selectedDevicesText=el('p','sr-note'),scopeDetail=el('p','sr-note');selectedDevicesText.id='lab-selected-devices';scopeDetail.id='lab-selected-scope';scopeDetails.append(selectedDevicesText,scopeDetail);const parallelHelp=el('details','mobile-help lab-parallel-help');parallelHelp.append(el('summary',null,'Giới hạn chạy song song'),el('div',null,'Suite được chạy theo device matrix và maxParallel. Backend xếp hàng khi trùng device, port hoặc slot. Các device dùng chung environment/dataset; chọn dữ liệu và tài khoản hỗ trợ chạy song song để tránh trùng thao tác.'));
    const evidence=el('input');evidence.type='checkbox';evidence.id='lab-case-evidence';evidence.checked=true;const evidenceLabel=el('label','sr-note');evidenceLabel.append(evidence,document.createTextNode(' Evidence testcase · ảnh/video đã duyệt (video cần profile local)'));const checklistHost=el('div','lab-suite-checklist');let checklist=null,accountSelect=null,checklistId='',pendingDefaultDevice='';const accountHost=el('div','lab-account-select');const checklistDetails=el('details','lab-checklist-details'),checklistHeading=el('summary',null,'Flow trong suite');checklistDetails.append(checklistHeading,checklistHost);checklistDetails.hidden=true;body.append(controls,accountHost,scopeDetails,delta,preflight,evidenceLabel,checklistDetails,parallelHelp);batch.append(batchHead,body);
    const grid=el('div','lab-grid lab-list lab-inventory-grid'),discovered=el('section','panel');discovered.hidden=true;const deviceHead=el('div','panel-hd lab-section-head');deviceHead.append(el('h2','panel-title','Device inventory'),badge('Local · không lưu preview'));
    const inventoryPanel=el('section','panel lab-inventory-panel'),inventoryHeader=el('div','lab-table-head');inventoryHeader.setAttribute('aria-hidden','true');
    for(const text of ['Thiết bị / model','Platform · OS','Kết nối','Appium','Trạng thái','Chọn'])inventoryHeader.append(el('span',null,text));grid.append(inventoryHeader);
    const discoveryBar=el('div','panel lab-discovery-bar'),search=el('input'),platformFilter=el('select'),statusFilter=el('select'),connectionFilter=el('select'),view=button('Thẻ thiết bị'),selectVisible=button('Chọn máy đang hiển thị'),clearSelection=button('Bỏ chọn'),inventoryCount=el('span','sr-note');
    search.id='lab-search';search.placeholder='Tìm profile, model, OS…';platformFilter.id='lab-platform';statusFilter.id='lab-status';connectionFilter.id='lab-connection';
    function options(select,entries){for(const [value,name] of entries){const o=el('option',null,name);o.value=value;select.append(o);}}
    options(platformFilter,[['','Tất cả nền tảng'],['android','Android'],['ios','iOS']]);
    options(statusFilter,[['','Tất cả trạng thái'],['ready','Sẵn sàng'],['busy','Đang sử dụng'],['offline','Offline'],['attention','Cần thiết lập'],['new','Chưa cấu hình']]);
    options(connectionFilter,[['','Mọi kết nối'],['usb','USB / cáp'],['wifi','Wi-Fi / network'],['virtual','Máy ảo'],['other','Khác']]);
    const filters=el('div','lab-inventory-filters'),searchWrap=el('div'),platformWrap=el('div'),statusWrap=el('div'),connectionWrap=el('div');
    searchWrap.append(label(search.id,'Tìm thiết bị'),search);platformWrap.append(label(platformFilter.id,'Nền tảng'),platformFilter);statusWrap.append(label(statusFilter.id,'Trạng thái'),statusFilter);
    connectionWrap.append(label(connectionFilter.id,'Kết nối'),connectionFilter);filters.append(searchWrap,platformWrap,statusWrap,connectionWrap,view);
    const actions=el('div','lab-inventory-actions');actions.append(inventoryCount,selectVisible,clearSelection);discoveryBar.append(filters,actions);
    const extraList=el('div','lab-grid lab-list lab-extra-grid'),extraHead=el('div','panel-hd');extraHead.append(el('h2','panel-title','Thiết bị mới phát hiện'),badge('Discover'));discovered.append(extraHead,extraList);
    const empty=el('p','panel lab-empty','Không có thiết bị phù hợp.');empty.hidden=true;
    const sessions=el('section','panel'), sh=el('div','panel-hd');const historyLink=el('a','btn ghost','Lịch sử phiên chạy');historyLink.href='#/history';sh.append(el('h2','panel-title','Hàng đợi & session'),historyLink);const sessionList=el('div','panel-bd lab-session-list');sessions.append(sh,sessionList);
    const logs=el('section','panel'),lh=el('div','panel-hd');lh.append(el('h2','panel-title','Appium Server Log'),badge('HTTP · lifecycle'));
    const lb=el('div','panel-bd'), lt=el('div','lab-controls'),ld=el('select'),filter=el('input');ld.id='lab-log-device';filter.id='lab-log-filter';filter.placeholder='Lọc HTTP, status, duration…';const dl=el('div'),fl=el('div');dl.append(label(ld.id,'Thiết bị / Appium endpoint'),ld);fl.append(label(filter.id,'Tìm trong log'),filter);lt.append(dl,fl);
    const logState=el('p','sr-note','Chọn thiết bị để xem log server.');logState.id='lab-log-state';
    const logConsole=el('div','legacy-log-console lab-log-console'),logToolbar=el('div','lab-log-toolbar'),logMeta=el('span','lab-log-meta','0 dòng'),logActions=el('div','lab-log-actions'),follow=button('Tạm dừng cuộn','btn ghost'),copy=button('Sao chép','btn ghost'),copyStatus=el('span','lab-log-copy-status');
    follow.setAttribute('aria-label','Tạm dừng cuộn log');follow.setAttribute('aria-pressed','false');copy.setAttribute('aria-label','Sao chép log đã lọc');copy.disabled=true;follow.disabled=true;copyStatus.setAttribute('role','status');
    const pre=el('div','lab-log','Chưa có log.');pre.tabIndex=0;pre.setAttribute('role','region');pre.setAttribute('aria-label','Appium server log');pre.setAttribute('aria-describedby',logState.id);
    logActions.append(follow,copy);logToolbar.append(logMeta,logActions);logConsole.append(logToolbar,pre,copyStatus);
    const logHelp=el('details','mobile-help lab-log-help');logHelp.append(el('summary',null,'Phạm vi log'),el('div',null,'Dòng [Endpoint] dùng chung; HTTP có tag thuộc session này. Nội dung request body không hiển thị. Sao chép chỉ gồm các dòng log đang lọc.'));lb.append(lt,logState,logConsole,logHelp);logs.append(lh,lb);
    const work=el('div','lab-workbench'),inventory=el('div','lab-inventory-pane'),command=el('div','lab-command-pane');batch.classList.add('lab-batch');batch.id='lab-run-configuration';configJump.setAttribute('aria-controls',batch.id);const jumpConfig=()=>{batch.scrollIntoView({block:'start',behavior:'instant'});flow.focus({preventScroll:true});};configJump.onclick=scopeJump.onclick=jumpConfig;deltaJump.onclick=()=>{delta.scrollIntoView({block:'nearest',behavior:'instant'});(confirmSelection.disabled?deltaText:confirmSelection).focus({preventScroll:true});};
    const detail=el('section','panel lab-device-detail'),detailHead=el('div','panel-hd'),detailHeading=el('h2','panel-title','Thiết bị / session'),detailTag=badge('Chưa chọn');detailHead.append(detailHeading,detailTag);
    const tabs=el('div','lab-detail-tabs');tabs.setAttribute('role','tablist');tabs.setAttribute('aria-label','Chi tiết thiết bị');
    const previewPane=el('div','lab-detail-pane lab-detail-preview'),sessionPane=el('div','lab-detail-pane lab-detail-session');const sessionInfo=el('div','lab-detail-meta'),sessionProgress=el('div','lab-detail-progress');
    const emptyPreview=el('p','sr-note lab-preview-empty','Chọn thiết bị có Live View, sau đó bấm Xem màn hình. Preview chỉ tại máy local.');emptyPreview.setAttribute('role','status');
    const previewControl=button('Xem màn hình','btn ghost lab-detail-preview-control');previewControl.disabled=true;previewControl.onclick=()=>devices.get(detailId)?.togglePreview();
    const providerControl=el('select','lab-preview-provider');providerControl.setAttribute('aria-label','Live View provider');
    const nativeOption=el('option',null,'Native (local)');nativeOption.value='native';const vysorOption=el('option',null,'Vysor (optional)');vysorOption.value='vysor';providerControl.append(nativeOption,vysorOption);
    providerControl.onchange=()=>{devices.get(detailId)?.stop();provider=providerControl.value;refreshDetail();};
    const providerRow=el('div','lab-preview-provider-row');providerRow.append(el('span','sr-note','Live View'),providerControl);
    const heldHost=el('div','lab-vysor-held');heldHost.hidden=true;deviceHead.append(heldHost);
    previewPane.append(providerRow,previewControl,emptyPreview);
    const openStudio=button('Mở Flow Studio','btn ghost lab-studio-handoff'),handoffNote=el('p','sr-note','Chọn profile sẵn sàng và không có session đang sử dụng.');openStudio.disabled=true;
    const handoff=el('div','lab-handoff');handoff.append(openStudio,handoffNote);sessionPane.append(sessionInfo,sessionProgress,handoff);
    const detailPanes=new Map([['session',sessionPane],['preview',previewPane],['log',logs],['queue',sessions]]);const tabButtons=new Map();
    for(const [id,title] of [['session','Session'],['preview','Preview'],['log','Appium log'],['queue','Hàng đợi · 0']]){
      const b=button(title,'btn ghost lab-detail-tab');b.id='lab-tab-'+id;b.setAttribute('role','tab');b.setAttribute('aria-controls','lab-pane-'+id);b.onclick=()=>selectDetail(detailId,id,true);const pane=detailPanes.get(id);pane.id='lab-pane-'+id;pane.setAttribute('role','tabpanel');pane.setAttribute('aria-labelledby',b.id);tabButtons.set(id,b);tabs.append(b);detail.append(pane);
    }
    tabs.onkeydown=e=>{const buttons=[...tabButtons.values()],index=buttons.indexOf(document.activeElement);if(index<0)return;let next;if(e.key==='ArrowRight')next=(index+1)%buttons.length;else if(e.key==='ArrowLeft')next=(index+buttons.length-1)%buttons.length;else if(e.key==='Home')next=0;else if(e.key==='End')next=buttons.length-1;else return;e.preventDefault();buttons[next].click();buttons[next].focus();};
    detail.prepend(detailHead,tabs);queueJump.onclick=()=>{selectDetail(detailId,'queue',true);tabButtons.get('queue').focus();};
    const wireless=el('details','panel lab-wireless-drawer');wireless.append(el('summary',null,'Kết nối thiết bị không dây / Android pairing'),WirelessAdb.render(()=>poll(true)));
    inventoryPanel.append(deviceHead,discoveryBar,grid,empty);inventory.append(inventoryPanel,discovered,wireless);command.append(detail);work.append(inventory,command);const launchSpace=el('div','lab-launch-space');launchSpace.setAttribute('aria-hidden','true');page.append(head,stats,work,batch,launchSpace,launchBar);root.replaceChildren(page);
    // A viewport dock is independent of the shell's desktop/mobile scroll container.
    // Reserve its measured height in the page, so the final row can always scroll above it.
    const main=root.closest('.app-main'),previousScrollPadding=main?.style.scrollPaddingBottom||'';
    const reserveLaunchSpace=()=>{const height=Math.ceil(launchBar.getBoundingClientRect().height);if(!height)return;launchSpace.style.height=height+'px';page.style.setProperty('--lab-launch-height',height+'px');if(main)main.style.scrollPaddingBottom=(height+12)+'px';};
    const launchObserver=new ResizeObserver(reserveLaunchSpace);launchObserver.observe(launchBar);reserveLaunchSpace();
    function showTab(tab){detailTab=tab;for(const [id,b] of tabButtons){const active=id===tab;b.setAttribute('aria-selected',String(active));b.tabIndex=active?0:-1;detailPanes.get(id).hidden=!active;}}
    showTab('session');
    function updateFlowOptions(){const before=flow.value;const list=ctx.S.suites.filter(s=>s.active!==false&&!s.archived);
      flow.replaceChildren();for(const s of list){const opt=el('option',null,(s.type==='flow'?'Flow · ':'Suite · ')+s.name);opt.value=s.id;flow.append(opt);}
      if(list.some(x=>x.id===before))flow.value=before;else if(list.some(x=>x.id===ctx.S.mobileLabSelection)){flow.value=ctx.S.mobileLabSelection;delete ctx.S.mobileLabSelection;}else if(list.some(x=>x.id==='smoke/login.yml'))flow.value='smoke/login.yml';configureRun();}
    const selectedSuite=()=>ctx.S.suites.find(x=>x.id===flow.value);
    function configureRun(){const s=selectedSuite(),lock=s?.type==='suite'&&s.envs?.length===1;env.disabled=!!lock;if(lock)env.value=s.envs[0];
      const previous=dataset.value, allow=s?.type==='suite'?s.datasets:undefined;const ids=(ctx.S.mobileDatasets||[]).filter(x=>x.environment===env.value.trim()&&(!allow||allow.includes(x.id))).map(x=>x.id);
      dataset.replaceChildren();options(dataset,[['',allow||s?.dataset?'Chọn dataset…':'Mặc định theo env'],...ids.map(id=>[id,id])]);if(ids.includes(previous))dataset.value=previous;else if(ids.includes(s?.dataset))dataset.value=s.dataset;
      if(checklistId!==s?.id){checklistId=s?.id||'';checklistHost.replaceChildren();accountHost.replaceChildren();checklist=null;accountSelect=null;pendingDefaultDevice='';checklistDetails.open=false;checklistDetails.hidden=true;
        const preset=ctx.S.mobileLabCases;if(preset)delete ctx.S.mobileLabCases;
        if(s?.type==='suite'){
          const ownPreset=preset?.suite===s.id?preset:null;
          if(ownPreset?.dataset&&ids.includes(ownPreset.dataset))dataset.value=ownPreset.dataset;
          checklist=MobileSuiteCases.render(s,()=>updateSelected(),ownPreset?.ids);checklistHost.append(checklist.panel);checklistDetails.hidden=checklist.panel.hidden;
          if(s.account){accountSelect=MobileSuiteAccounts.render(s,'lab-suite-user',()=>updateSelected(),ownPreset?.user,()=>dataset.value);accountHost.append(accountSelect.panel);if(!selected.size)pendingDefaultDevice=ownPreset?.device||s.devices?.[0]||'';}
          else if(ownPreset?.device)pendingDefaultDevice=ownPreset.device;
        }
      }
      accountSelect?.refresh();
      if(lastList.length||inventoryFresh)validateSelection();
    }
    const isReady=d=>d.configured&&['online','paired'].includes(d.transport)&&d.driver!=='missing';
    const canSelect=d=>isReady(d)&&(!selectedSuite()?.devices?.length||selectedSuite().devices.includes(d.id));
    const stateOf=d=>!d.configured?'new':['offline','not_found'].includes(d.transport)?'offline':d.busy?'busy':isReady(d)&&d.transport==='online'&&!['sleeping','locked'].includes(d.screen)?'ready':'attention';
    const stateLabel=d=>({new:'Chưa cấu hình',offline:'Offline',busy:d.leaseStatus==='stale'?'Lease cũ':'Đang sử dụng',ready:'Sẵn sàng',attention:'Cần thiết lập'})[stateOf(d)];
    const connectionKind=d=>/emulator|simulator|virtual/i.test(d.connection||'')?'virtual':/usb|cable|wired|cáp/i.test(d.connection||'')?'usb':/wi-fi|wifi|network|wireless|tcp|mDNS/i.test(d.connection||'')?'wifi':'other';
    function previewBlock(d){return !d?'Chọn profile thiết bị để xem màn hình.':!inventoryFresh?'Inventory chưa cập nhật. Làm mới trước khi mở preview.':!d.configured?'Profile chưa cấu hình, không thể mở preview.':!d.allowLiveView?'Live View không được bật trong profile này. Không lấy ảnh màn hình.':d.owner?.kind==='viewer'?'Đóng iframe Vysor và giải phóng lease trước khi mở Native.':!['online','paired'].includes(d.transport)?'Thiết bị chưa kết nối. Không lấy ảnh màn hình.':'';}
    function handoffBlock(d){return !d?'Chọn profile thiết bị.':recordId?'Recorder đang mở session. Kết thúc session trước khi đổi thiết bị.':recordBusy?'Recorder đang xử lý thao tác.':!inventoryFresh?'Làm mới danh sách thiết bị.':stateOf(d)!=='ready'||d.busy?'Thiết bị chưa sẵn sàng hoặc đang giữ session/lease.':!ctx.S.mobileEnvironments?.includes(env.value.trim())?'Chọn environment hợp lệ trong cấu hình chạy.':'';}
    const canHandoff=d=>!handoffBlock(d);
    openStudio.onclick=async()=>{const d=devices.get(detailId)?.data;if(!d||!canHandoff(d))return;
      const id=d.id,environment=env.value.trim();
      if(!await ctx.confirmBox('Mở Flow Studio?',ctx.esc('Chọn '+id+' · '+environment+' trong Recorder. Không mở Appium session, không chạy flow.'),'Mở Flow Studio'))return;
      const latest=devices.get(id)?.data;
      if(detailId!==id||!latest||!canHandoff(latest)||env.value.trim()!==environment){notice('Thiết bị hoặc môi trường đã thay đổi; chọn lại trước khi chuyển Studio.',true);refreshDetail();return;}
      ctx.S.mobileRecordSelection={device:id,env:environment};location.hash='#/p/record';
    };
    function match(d){const q=search.value.trim().toLowerCase();return (!platformFilter.value||d.platform===platformFilter.value)&&(!statusFilter.value||stateOf(d)===statusFilter.value)&&(!connectionFilter.value||connectionKind(d)===connectionFilter.value)&&(!q||[d.id,d.platform,d.model,d.version,d.connection,d.transport].filter(Boolean).join(' ').toLowerCase().includes(q));}
    function invalidReason(id,d){if(!d)return 'Không còn trong inventory';if(selectedSuite()?.devices?.length&&!selectedSuite().devices.includes(id))return 'Không thuộc suite hiện tại';if(!d.configured)return 'Profile chưa cấu hình';if(!['online','paired'].includes(d.transport))return labels[d.transport]||'Mất kết nối';if(d.driver==='missing')return 'Thiếu driver';return '';}
    function validateSelection(){for(const id of selected){const reason=invalidReason(id,lastList.find(d=>d.id===id));if(reason)selectionChanges.set(id,reason);}for(const id of selectionChanges.keys())if(!selected.has(id))selectionChanges.delete(id);}
    function reconcileSelection(){for(const id of selected){if(invalidReason(id,lastList.find(d=>d.id===id)))selected.delete(id);}selectionChanges.clear();for(const d of lastList)devices.get(d.id)?.update(d);updateSelected();}
    confirmSelection.onclick=()=>{if(inventoryFresh)reconcileSelection();};
    const updateSelected=()=>{
      const s=selectedSuite(),chosen=lastList.filter(d=>selected.has(d.id)),bad=chosen.filter(d=>!canSelect(d)),busy=chosen.filter(d=>d.busy),attention=chosen.filter(d=>!d.busy&&stateOf(d)!=='ready');
      const blocked=(!inventoryFresh?'Đang chờ inventory mới / thử làm mới.':null)||(selectionChanges.size?'Danh sách thiết bị thay đổi; cần xác nhận lại.':null)||accountSelect?.blocked()||(checklist?.blocked()?'Chọn ít nhất một flow hợp lệ.':null)||(!flow.value?'Chọn flow/suite.':null)||(!ctx.S.mobileEnvironments?.includes(env.value.trim())?'Chọn môi trường hợp lệ.':null)||(s?.type==='suite'&&(s.dataset||s.datasets)&&!dataset.value?'Chọn dataset hợp lệ.':null)||(!selected.size?'Chọn thiết bị để chạy.':null)||(bad.length?'Thiết bị đã chọn chưa đủ điều kiện.':null);
      go.disabled=launching||!!blocked;
      const caseSummary=checklist?.summary?.(),variantCount=checklist?.ids()?.length,caseLabel=caseSummary?caseSummary.selectedManual+' manual · '+caseSummary.selected+' variant'+(caseSummary.hidden?' · '+caseSummary.hidden+' ẩn':''):variantCount!==undefined?variantCount+' variant':'';checklistHeading.textContent='Flow trong suite'+(caseLabel?' · '+caseLabel:'');
      contextLabel.textContent=selected.size?selected.size+' thiết bị'+(caseLabel?' · '+caseLabel:''):'Chưa chọn thiết bị';
      launchBar.dataset.empty=String(!selected.size);scopeJump.hidden=!selected.size&&inventoryFresh&&!selectionChanges.size;deltaJump.hidden=!selectionChanges.size;
      scopeName.textContent=s?.name||'Chưa chọn Flow / Suite';scopeEnv.textContent=env.value.trim()||'Chưa chọn ENV';scopeDataset.textContent=dataset.value||'Dataset mặc định';scopeLabel.hidden=!selected.size;
      selectedDevicesText.textContent='Thiết bị: '+(selected.size?[...selected].join(', '):'chưa chọn')+(caseLabel?' · '+caseLabel:'');
      scopeDetail.textContent=[s?.name||'Chưa chọn Flow / Suite',env.value.trim()||'Chưa chọn ENV',dataset.value||'Dataset mặc định',accountSelect?.label()?'User: '+accountSelect.label():''].filter(Boolean).join(' · ');
      const queue=busy.length>0||used>=capacity,parallel=Math.min(selected.size,s?.maxParallel??1,capacity);
      const nextSummary=blocked||(selected.size?(s?.type==='suite'?'Một suite matrix · tối đa '+parallel+' máy song song (maxParallel).':'Chạy flow trên từng thiết bị.')+(queue?' Dự kiến xếp hàng theo slot/lease.':'')+(selected.size>1?' Dataset/env dùng chung; tránh trùng dữ liệu hoặc tài khoản.':''):'');
      if(summary.textContent!==nextSummary)summary.textContent=nextSummary;
      summary.hidden=!selected.size&&blocked==='Chọn thiết bị để chạy.';

      preflight.replaceChildren(badge(blocked?'Blocked':queue?'Queued (dự kiến)':attention.length?'Cần kiểm tra':'Ready · có thể gửi',blocked||queue||attention.length?'warn':'ok'));if(blocked||queue||attention.length)preflight.append(el('span','sr-note',blocked||(queue?'Slot hoặc thiết bị đang bận; backend quyết định thứ tự.':'Kiểm tra màn hình / kết nối theo chi tiết thiết bị.')));
      if(!blocked){if(chosen.some(d=>!d.serverReady))preflight.append(badge('Appium sẽ được kiểm tra lúc chạy',''));if(busy.length)preflight.append(badge('Bận: '+busy.length,'warn'));if(used>=capacity)preflight.append(badge('Slot đã đầy','warn'));if(chosen.some(d=>d.leaseStatus==='stale'))preflight.append(badge('Có lease cũ cần phục hồi','warn'));else if(chosen.some(d=>d.externalLease))preflight.append(badge('Lease CLI/MCP ngoài Studio','warn'));if(attention.length)preflight.append(badge('Cần kiểm tra: '+attention.length,'warn'));}
      delta.hidden=!selectionChanges.size;confirmSelection.disabled=!inventoryFresh;
      if(selectionChanges.size){const reasons=[...selectionChanges].map(([id,reason])=>id+': '+reason);const remaining=[...selected].filter(id=>!invalidReason(id,lastList.find(d=>d.id===id)));deltaText.textContent=reasons.join(' · ')+'. Sau xác nhận: '+(remaining.length?remaining.join(', '):'không còn thiết bị hợp lệ')+'. Không tự gửi run.';}
      clearSelection.disabled=!selected.size;applyFilters();
    };
    function applyFilters(){
      let visible=0,showExtras=0;for(const [id,c] of devices){c.card.hidden=!match(c.data);if(!c.card.hidden)visible++;}for(const c of extras.values()){c.card.hidden=!match(c.data);if(!c.card.hidden)showExtras++;}
      discovered.hidden=!showExtras;empty.hidden=visible>0;empty.textContent=showExtras?'Không có profile tương ứng. Thiết bị mới ở mục bên dưới.':'Không có thiết bị phù hợp.';inventoryHeader.hidden=!visible;const hiddenSelected=[...selected].filter(id=>{const d=lastList.find(x=>x.id===id);return !d||!match(d);}).length;inventoryCount.textContent=(visible+showExtras)+' / '+(lastList.length+lastExtra.length)+' thiết bị'+(hiddenSelected?' · '+hiddenSelected+' đã chọn ngoài bộ lọc':'');selectVisible.disabled=!lastList.some(d=>match(d)&&canSelect(d));
    }
    search.oninput=platformFilter.onchange=statusFilter.onchange=connectionFilter.onchange=applyFilters;
    view.setAttribute('aria-pressed','true');view.onclick=()=>{const list=grid.classList.toggle('lab-list');extraList.classList.toggle('lab-list',list);view.textContent=list?'Thẻ thiết bị':'Danh sách';view.setAttribute('aria-pressed',String(list));};
    selectVisible.onclick=()=>{for(const d of lastList)if(match(d)&&canSelect(d)){selected.add(d.id);devices.get(d.id).pick.checked=true;devices.get(d.id).card.classList.add('is-selected');}updateSelected();};
    clearSelection.onclick=()=>{selected.clear();selectionChanges.clear();for(const c of devices.values()){c.pick.checked=false;c.card.classList.remove('is-selected');}updateSelected();};
    flow.onchange=env.oninput=()=>{configureRun();for(const d of lastList)devices.get(d.id)?.update(d);applyFilters();updateSelected();refreshDetail();};dataset.onchange=()=>{accountSelect?.refresh();if(accountSelect?.blocked())accountSelect.focus?.();updateSelected();};updateFlowOptions();updateSelected();
    go.onclick=async()=>{updateSelected();if(go.disabled||launching)return;const s=ctx.S.suites.find(x=>x.id===flow.value);if(!s)return;launching=true;updateSelected();try{
      const names=[...selected];
      if([...devices.values()].some(c=>c.externalOpened)&&!await ctx.confirmBox('Đã đóng Vysor bên ngoài?',ctx.esc('Vysor Web/Desktop bên ngoài không chịu điều khiển của Synora. Đóng mọi cửa sổ Vysor trên thiết bị trước khi Run; không dùng Vysor cùng Appium.'),'Đã đóng Vysor'))return;
      // Destroy local frames and await successful lease release BEFORE sending a run.
      const closed=await Promise.all([...devices.values()].map(c=>c.closeViewer()));
      if(closed.some(v=>!v)){notice('Chưa xác nhận giải phóng lease Vysor. Đóng viewer rồi thử lại.',true);return;}
      for(const c of devices.values())c.externalOpened=false;
      const selection=s.type==='suite'?[{devices:names}]:names.map(device=>({device}));
      const results=await Promise.allSettled(selection.map(target=>ctx.startRun({[s.type]:s.id,...(checklist?.body()||{}),...(accountSelect?.body()||{}),...target,env:env.value.trim(),dataset:dataset.value||undefined,caseEvidence:evidence.checked},{suiteId:s.id,suiteName:s.name,suitePath:s.path,scope:target.device||names.join(', '),env:env.value.trim(),dataset:dataset.value||undefined})));
      const count=results.filter(x=>x.status==='fulfilled').length;notice('Đã gửi '+count+'/'+results.length+' run',count!==results.length);await poll();
    }finally{launching=false;updateSelected();}};
    let logLines=[],visibleLogRows=[],logSignature='',followTail=true,holdTail=false;
    // Backend safeAppiumLog emits only this reviewed transport grammar; never
    // display/copy an arbitrary raw Appium line even if a response is malformed.
    const safeRoute=/^(?:\/status|\/sessions|\/session|\/session\/:id(?:\/(?:elements?|element\/:id(?:\/(?:click|value|text|clear|displayed|enabled|attribute\/:name))?|execute\/sync|actions|source|screenshot|context|contexts|window\/rect|back|appium\/device\/(?:current_package|hide_keyboard)))?|\(other webdriver route\))$/;
    const safeDriver=/^Driver: (?:command or startup timeout|device authorization required|device offline or unavailable|startup or connection failed|session creation|session teardown)$/;
    const safeLifecycle=/^(?:Appium server ready; using existing server|Owned Appium server stopped|Starting local Appium server|Owned Appium server ready|Appium startup failed)$/;
    function reviewedLine(x){
      if(!x||typeof x.at!=='string'||typeof x.message!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(x.at)||!Number.isFinite(Date.parse(x.at)))return null;
      const m=x.message,tag=/ \[S:[a-f0-9]{8}\]$/.exec(m);
      if(x.scope!==(tag?'session':'endpoint'))return null;
      const bare=tag?m.slice(0,tag.index):m;
      const transport=/^(?:(?:HTTP (\d{3}|response) )?)(GET|POST|DELETE|PUT|PATCH) (.+?)(?: · (\d+) ms)?$/.exec(bare);
      if(!safeDriver.test(bare)&&!safeLifecycle.test(bare)&&!(transport&&safeRoute.test(transport[3])&&(!transport[4]||transport[1])))return null;
      if((safeDriver.test(bare)||safeLifecycle.test(bare))&&tag)return null;
      const at=new Date(x.at).toLocaleTimeString('vi-VN',{hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
      return {at,level:safeLifecycle.test(bare)?(bare==='Appium startup failed'?'ERROR':/ready/.test(bare)?'OK':'INFO'):safeDriver.test(bare)?(/timeout|failed/.test(bare)?'ERROR':/authorization|offline/.test(bare)?'WARN':'INFO'):MobileLegacyLog.classify(bare),message:(x.scope==='endpoint'?'[Endpoint] ':'')+m,search:m.toLowerCase()};
    }
    function setFollow(value){followTail=value;follow.textContent=value?'Tạm dừng cuộn':'Theo dõi mới';follow.setAttribute('aria-label',value?'Tạm dừng cuộn log':'Theo dõi log mới');follow.setAttribute('aria-pressed',String(!value));}
    pre.addEventListener('scroll',()=>{if(!holdTail)setFollow(pre.scrollHeight-pre.scrollTop-pre.clientHeight<24);});
    follow.onclick=()=>{holdTail=followTail;setFollow(!followTail);if(followTail)pre.scrollTop=pre.scrollHeight;};
    function renderLogs(){
      const q=filter.value.trim().toLowerCase();const lines=logLines.filter(x=>!q||x.search.includes(q)||String(x.level).toLowerCase().includes(q)||x.message.toLowerCase().includes(q));
      const signature=JSON.stringify(lines);visibleLogRows=lines;const count=logLines.length;
      logMeta.textContent=lines.length+' / '+count+' dòng';copy.disabled=!lines.length;follow.disabled=!lines.length;
      if(signature===logSignature)return;logSignature=signature;copyStatus.textContent='';const top=pre.scrollTop;
      pre.replaceChildren(...(lines.length?lines.map(({at,level,message})=>MobileLegacyLog.row({at,level,message})):[el('p','lab-log-empty',q?'Không có dòng log phù hợp.':'Chưa có HTTP transport log.')]));
      pre.scrollTop=followTail?pre.scrollHeight:Math.min(top,Math.max(0,pre.scrollHeight-pre.clientHeight));
    }
    filter.oninput=renderLogs;
    copy.onclick=async()=>{const snapshot=logEpoch,signature=logSignature;if(!visibleLogRows.length)return;try{const result=await MobileLegacyLog.copyText(visibleLogRows.map(x=>[x.at,x.level,x.message].join('  ')).join('\n'));if(snapshot===logEpoch&&signature===logSignature)copyStatus.textContent=result===false?'Không thể sao chép log.':'Đã sao chép log đã lọc.';}catch{if(snapshot===logEpoch&&signature===logSignature)copyStatus.textContent='Không thể sao chép log.';}};
    async function pollLogs(){if(disposed||detailTab!=='log'||!logDevice||logLoading)return;logLoading=true;const epoch=logEpoch;try{
      const result=await request('/api/lab/'+encodeURIComponent(logDevice)+'/log');if(disposed||epoch!==logEpoch)return;
      logLines=Array.isArray(result.lines)?result.lines.map(reviewedLine).filter(Boolean):[];logState.textContent=(labels[result.state]||result.state)+' · '+result.refs+' phiên sử dụng endpoint · '+(result.scope==='active-session'?'session hiện tại':result.scope==='last-session'?'session gần nhất':'endpoint chung')+'. '+(result.state==='external'?'Không đọc stdout server ngoài.':'');renderLogs();
    }catch{if(epoch===logEpoch){logState.textContent='Không đọc được log endpoint này.';logLines=[];renderLogs();}}finally{logLoading=false;}}
    function chooseLog(id){logDevice=id;ld.value=id;logEpoch++;logLines=[];holdTail=false;setFollow(true);logSignature='';logState.textContent=id?'Đang kiểm tra log local…':'Chọn thiết bị đã cấu hình để xem log server.';renderLogs();void pollLogs();}
    ld.onchange=()=>selectDetail(ld.value,'log');
    const liveRuns=new Map();
    function progressForDevice(id,owner){
      const owned=owner?.id&&liveRuns.get(owner.id);
      if(owned){const match=owned.devices.find(d=>d.id===id);if(match)return match;}
      const matches=[...liveRuns.values()].flatMap(p=>p.devices.filter(d=>d.id===id));
      return matches.find(d=>d.status==='running')||matches.find(d=>d.status==='queued')||matches[0];
    }
    async function loadLiveProgress(items){
      const snapshots=await Promise.all(items.map(async run=>{
        let progress=ctx.run(run.id)?.progress||run.progress;
        if(!MobileRunProgress.isSnapshot(progress))try{
          progress=(await request('/api/run/'+encodeURIComponent(run.id)+'/status')).progress;
        }catch{/* inventory and logs remain usable on old servers */}
        return [run.id,progress];
      }));
      liveRuns.clear();for(const [id,progress] of snapshots)if(MobileRunProgress.isSnapshot(progress))liveRuns.set(id,progress);
    }
    function refreshDetail(){
      const c=devices.get(detailId),d=c?.data;
      providerControl.disabled=!d||!inventoryFresh;vysorOption.disabled=!d?.vysor?.externalAllowed;
      if(provider==='vysor'&&vysorOption.disabled){c?.stop();provider='native';}
      providerControl.value=provider;previewPane.querySelectorAll('.lab-vysor-panel').forEach(n=>{if(n!==c?.vysorPanel)n.remove();});
      previewControl.hidden=provider==='vysor';
      if(!d){detailHeading.textContent='Thiết bị / session';detailTag.textContent='Chưa chọn';detailTag.className='tag';sessionInfo.replaceChildren(el('p','sr-note','Chọn một profile trong inventory để xem trạng thái, Appium hoặc session.'));sessionProgress.replaceChildren();previewControl.disabled=true;emptyPreview.hidden=false;emptyPreview.textContent=previewBlock();openStudio.disabled=true;handoffNote.textContent='Chọn profile sẵn sàng và không có session đang sử dụng.';return;}
      detailHeading.textContent=d.id;detailTag.textContent=inventoryFresh?stateLabel(d):'Chưa xác nhận';detailTag.className='tag '+(!inventoryFresh?'warn':stateOf(d)==='ready'?'ok':stateOf(d)==='busy'?'warn':'');
      const facts=el('dl','lab-detail-facts');
      const fact=(key,value)=>{const cell=el('div','lab-detail-fact');cell.append(el('dt',null,key),el('dd',null,value||'Chưa xác định'));facts.append(cell);};
      const ports=Object.entries(d.ports||{}).filter(([,port])=>port).map(([key,port])=>key+' '+port).join(' · ');
      fact('Kết nối',[d.connection,labels[d.transport]||d.transport].filter(Boolean).join(' · '));fact('Appium / Driver',[(labels[d.server]||d.server||'Chưa xác định')+(d.serverReady?' · Ready':''),labels[d.driver]||d.driver].filter(Boolean).join(' · '));fact('Driver ports',ports);fact('Lease / Session',[({idle:'Idle',live:'Active',stale:'Cũ',unknown:'Chưa xác định',guard:'Đang bảo vệ'})[d.leaseStatus]||(d.busy?'Đang giữ':'Chưa xác định'),({active:'Session mở',reserved:'Đang chuẩn bị',external:'Session ngoài',idle:'Chưa mở session'})[d.sessionState]||'Chưa xác định'].join(' · '));
      const warnings=el('ul','lab-detail-warnings');const notes=c.detailNotes();for(const msg of notes)warnings.append(el('li',null,msg));
      sessionInfo.replaceChildren(el('p','lab-detail-device-meta',[d.platform?.toUpperCase(),d.model,d.version].filter(Boolean).join(' · ')),facts,el('p','sr-note lab-log-count','Appium log · '+(d.logCount??0)+' dòng'),warnings);
      warnings.hidden=!notes.length;
      if(!inventoryFresh)sessionInfo.prepend(el('p','sr-note lab-stale-note','Dữ liệu inventory cũ. Làm mới trước khi mở session hoặc preview.'));
      const snapshot=progressForDevice(d.id,d.owner);sessionProgress.replaceChildren(MobileRunProgress.compact(snapshot));
      const denial=previewBlock(d);if(denial&&!c.screen.hidden)c.stop();previewControl.disabled=!!denial||c.show.disabled;previewControl.textContent=c.show.textContent;emptyPreview.hidden=!c.screen.hidden;emptyPreview.textContent=denial||c.previewFailure()||'Bấm Xem màn hình để đọc preview local; không lưu ảnh.';
      if(provider==='vysor'){emptyPreview.hidden=true;c.screen.hidden=true;if(c.vysorPanel.parentNode!==previewPane)previewPane.append(c.vysorPanel);c.vysorPanel.hidden=false;}else c.vysorPanel.hidden=true;
      openStudio.disabled=!canHandoff(d);handoffNote.textContent=handoffBlock(d)||'Chọn '+d.id+' · '+env.value.trim()+'; không mở session.';
      if(detailTab==='preview'&&provider==='native'&&c.screen.parentNode!==previewPane){previewPane.querySelectorAll('.lab-preview').forEach(n=>n.remove());previewPane.append(c.screen);}
    }
    function selectDetail(id,tab='session',reveal=false){
      if(detailId!==id||tab!=='preview')devices.get(detailId)?.stop();
      if(detailId!==id)provider='native';
      detailId=id||'';showTab(tab);
      if(tab==='log'&&(logDevice!==detailId||!logLines.length)){filter.value='';chooseLog(detailId);}
      for(const [key,c] of devices){c.card.classList.toggle('is-inspected',key===detailId);c.open.setAttribute('aria-pressed',String(key===detailId));}
      refreshDetail();if(reveal&&window.innerWidth<1101)detail.scrollIntoView({block:'nearest',behavior:'instant'});
    }
    function makeCard(id){
      const card=el('article','panel lab-device lab-profile-device'),hd=el('div','panel-hd'),title=el('div','lab-card-title');const name=el('h3','panel-title lab-device-name'),open=button(id,'lab-device-open'),model=el('span','lab-device-model');open.setAttribute('aria-label','Chi tiết '+id);open.setAttribute('aria-pressed','false');open.onclick=()=>selectDetail(id,'session',true);name.append(open,model);const status=el('span','tag lab-device-status','—');title.append(name,status);
      const pick=el('input');pick.type='checkbox';pick.setAttribute('aria-label','Chọn '+id);const pickZone=el('label','lab-device-pick');pickZone.append(pick);hd.append(title,pickZone);
      const cb=el('div','panel-bd'),meta=el('p','lab-device-meta'),tags=el('div','toolbar lab-tags'),hint=el('p','sr-note'),tools=el('div','toolbar lab-row-tools');
      const brief=el('div','lab-device-brief'),platform=el('span','lab-device-platform'),connection=el('span','lab-device-connection'),appium=el('span','lab-device-appium');brief.append(platform,connection,appium);
      const show=button('Xem màn hình'),log=button('Appium log'),sessionLog=button('Session log'),recover=button('Phục hồi lease cũ','btn ghost'),owner=el('a','btn ghost','Mở run');owner.hidden=true;
      sessionLog.hidden=true;recover.hidden=true;show.setAttribute('aria-pressed','false');tools.append(show,log,sessionLog,recover,owner);const progressSlot=el('div','lab-current-progress');const screen=el('div','lab-preview');screen.hidden=true;const img=el('img');img.alt='Màn hình '+id;const screenHint=el('p','sr-note','Đang kết nối màn hình…');screen.append(img,screenHint);cb.append(meta,brief,tags,progressSlot,hint,tools);card.append(hd,cb);grid.append(card);
      let viewing=false,url='',timer,epoch=0,controller,previewProblem='',previewRefreshRequired=false,detailNotes=[];
      let viewerToken='',iframe=null,openingViewer=false,closePending=null,viewerEpoch=0,externalBusy=false;
      const vysorPanel=el('section','lab-vysor-panel');vysorPanel.hidden=true;
      const vysorWarning=el('p','sr-note','Vysor là công cụ bên ngoài. Chỉ dùng với thiết bị test rảnh, không bật Share All Devices; đóng Web/Desktop trước khi chạy Appium. iOS cần Vysor Desktop.');
      const externalButton=button('Mở Vysor Web / Desktop'),iframeButton=button('Mở iframe Android synthetic'),closeButton=button('Đóng iframe và giải phóng lease');closeButton.hidden=true;
      const link=el('a','btn ghost','Mở Vysor trong tab mới');link.hidden=true;link.target='_blank';link.rel='noopener noreferrer';link.referrerPolicy='no-referrer';
      const vysorState=el('p','sr-note');vysorState.setAttribute('role','status');const iframeHost=el('div','lab-vysor-frame-host');
      vysorPanel.append(vysorWarning,externalButton,link,iframeButton,closeButton,vysorState,iframeHost);
      const route='/api/lab/'+encodeURIComponent(id)+'/vysor/';
      function destroyFrame(){if(iframe){iframe.remove();iframe=null;}iframeHost.replaceChildren();closeButton.hidden=!viewerToken;}
      async function closeViewer(){
        viewerEpoch++;destroyFrame();
        if(closePending)return closePending;
        if(!viewerToken)return !openingViewer;
        const token=viewerToken;
        closePending=(async()=>{try{await request(route+'viewer/close','POST',{token});if(viewerToken===token)viewerToken='';vysorState.textContent='Đã đóng iframe và giải phóng lease.';return true;}
          catch{vysorState.textContent='Không xác nhận được giải phóng lease. Sau khi đóng mọi viewer, dùng Phục hồi lease Vysor.';return false;}
          finally{closePending=null;closeButton.hidden=!viewerToken;}})();
        return closePending;
      }
      async function externalLink(){
        if(externalButton.disabled||externalBusy)return;
        externalBusy=true;externalButton.disabled=true;
        try{
          if(!await ctx.confirmBox('Mở Vysor bên ngoài?',ctx.esc('Không chia sẻ thiết bị. Vysor Web/Desktop độc lập, Synora không kiểm soát được cửa sổ bên ngoài. Với iOS dùng Desktop. Đóng Vysor trước khi Run.'),'Tiếp tục'))return;
          if(devices.get(id)?.data?.vysor?.available!==true||!inventoryFresh)return;
          const result=await request(route+'external','POST',{confirm:true});
          if(disposed||detailId!==id||provider!=='vysor'||!inventoryFresh)return;
          if(result.url!=='https://app.vysor.io/#/')throw Error('Invalid Vysor URL');
          devices.get(id).externalOpened=true;
          link.href=result.url;link.hidden=false;vysorState.textContent=result.requiresDesktop?'iOS: cài và mở Vysor Desktop riêng; Web không kết nối iOS trực tiếp.':'Mở Vysor Web trong tab mới, sau đó tự chọn thiết bị. Không bật Share All Devices.';
        }catch(e){notice(e.message,true);}finally{externalBusy=false;externalButton.disabled=!inventoryFresh||!devices.get(id)?.data?.vysor?.available;}
      }
      externalButton.onclick=externalLink;
      link.onclick=e=>{if(!inventoryFresh||!devices.get(id)?.data?.vysor?.available){e.preventDefault();link.hidden=true;link.removeAttribute('href');}};
      iframeButton.onclick=async()=>{
        if(iframeButton.disabled||openingViewer||viewerToken)return;
        if(!await ctx.confirmBox('Vysor Android · chỉ synthetic demo?',ctx.esc('Chỉ dùng app/device demo được duyệt; serial của thiết bị sẽ được cung cấp cho iframe Vysor bên thứ ba. Không mở ứng dụng ngân hàng, login/PIN/OTP hoặc Share. Viewer giữ lease độc quyền, phải đóng iframe trước khi Run.'),'Mở synthetic iframe'))return;
        if(disposed||detailId!==id||provider!=='vysor'||!inventoryFresh||!devices.get(id)?.data?.vysor?.available)return;
        openingViewer=true;iframeButton.disabled=true;const generation=++viewerEpoch;
        try{
          const result=await request(route+'viewer/open','POST',{confirmSyntheticDemo:true});
          if(!/^[a-f0-9-]{36}$/.test(result.token||''))throw Error('Invalid viewer response');
          viewerToken=result.token;
          const locationURL=new URL(result.url);
          if(locationURL.origin!=='https://app.vysor.io'||locationURL.pathname!=='/'||locationURL.search||!/^#\/device\/[A-Za-z0-9_.-]+$/.test(locationURL.hash)||disposed||generation!==viewerEpoch||detailId!==id||provider!=='vysor'||!inventoryFresh){await closeViewer();return;}
          iframe=el('iframe','lab-vysor-frame');iframe.title='Vysor Android synthetic demo';iframe.setAttribute('sandbox','allow-scripts allow-same-origin');iframe.setAttribute('allow','usb');iframe.setAttribute('referrerpolicy','no-referrer');
          // Set URL only on explicit synthetic approval, never on page load.
          iframe.src=locationURL.href;iframeHost.append(iframe);closeButton.hidden=false;vysorState.textContent='Lease viewer đang giữ thiết bị. Không tương tác Appium đồng thời. Nếu WebUSB không hoạt động, đóng iframe và dùng Native.';
        }catch(e){if(viewerToken)await closeViewer();notice(e.message,true);}
        finally{openingViewer=false;iframeButton.disabled=!!viewerToken||!inventoryFresh||!devices.get(id)?.data?.vysor?.available;}
      };
      closeButton.onclick=async()=>{await closeViewer();await poll(true);refreshDetail();};
      function stop(){void closeViewer();link.hidden=true;link.removeAttribute('href');viewing=false;epoch++;clearTimeout(timer);controller?.abort();if(url)URL.revokeObjectURL(url);url='';img.removeAttribute('src');screen.hidden=true;show.textContent='Xem màn hình';show.setAttribute('aria-pressed','false');}
      async function frame(token){if(disposed||!viewing||token!==epoch)return;if(!inventoryFresh){stop();return;}controller=new AbortController();try{
        const r=await fetch('/api/lab/'+encodeURIComponent(id)+'/frame',{cache:'no-store',signal:controller.signal});
        if(r.status===403||r.status===409){if(viewing&&token===epoch){previewProblem=r.status===403?'Preview từ chối bởi policy. Không lấy ảnh; kiểm tra lại profile.':'Session/profile đã thay đổi; chỉ mở lại preview sau khi kiểm tra. Không dùng frame cũ.';previewRefreshRequired=true;stop();show.disabled=true;refreshDetail();}return;}if(!r.ok)throw Error('Preview unavailable');const b=await r.blob();if(disposed||!viewing||token!==epoch)return;
        if(url)URL.revokeObjectURL(url);url=URL.createObjectURL(b);img.src=url;img.hidden=false;screenHint.textContent='Live · '+new Date().toLocaleTimeString()+' · không ghi lại ảnh';
      }catch{if(!viewing||token!==epoch)return;img.hidden=true;if(url)URL.revokeObjectURL(url);url='';img.removeAttribute('src');screenHint.textContent='Chưa có frame. Kiểm tra kết nối và session.';}
      finally{if(viewing&&!disposed&&token===epoch)timer=setTimeout(()=>frame(token),1100);}}
      async function togglePreview(){if(provider==='vysor'&&detailId===id){if(!await closeViewer())return;provider='native';refreshDetail();}if(viewing){stop();refreshDetail();return;}if(show.disabled||previewRefreshRequired||previewBlock(devices.get(id)?.data))return;previewProblem='';selectDetail(id,'preview',true);viewing=true;const token=++epoch;screen.hidden=false;show.textContent='Ẩn màn hình';show.setAttribute('aria-pressed','true');refreshDetail();void frame(token);}
      show.onclick=togglePreview;
      let tag;log.onclick=()=>{selectDetail(id,'log',true);filter.value='';renderLogs();};sessionLog.onclick=()=>{selectDetail(id,'log',true);filter.value='[S:'+tag+']';renderLogs();};
      let recovering=false;recover.onclick=async()=>{if(recover.disabled||recovering)return;if(!await ctx.confirmBox('Phục hồi lease cũ?',ctx.esc('Chỉ lưu backup và gỡ lock có PID đã thoát, Appium/driver port idle. Không dừng tiến trình, không chạy suite tự động.'),'Phục hồi lease'))return;recovering=true;recover.disabled=true;try{const result=await request('/api/lab/recover-lease','POST',{device:id,confirm:true});notice('Đã phục hồi '+result.reclaimed+' lease cũ. Chọn suite và Run lại.');await poll(true);}catch(e){notice(e.message,true);}finally{recovering=false;await poll();}};
      pick.onchange=()=>{if(pick.checked)selected.add(id);else{selected.delete(id);selectionChanges.delete(id);}card.classList.toggle('is-selected',pick.checked);updateSelected();};
      return {card,stop,pick,open,screen,show,togglePreview,hint,tags,vysorPanel,closeViewer,externalOpened:false,previewFailure:()=>previewProblem,detailNotes:()=>detailNotes,markStale(){stop();show.disabled=true;recover.disabled=true;},resetPreviewPolicy(){previewRefreshRequired=false;previewProblem='';},data:null,update(d){
        this.data=d;
        const available=inventoryFresh&&d.vysor?.available===true;
        externalButton.disabled=externalBusy||!available;iframeButton.hidden=d.vysor?.iframeAllowed!==true;
        iframeButton.disabled=openingViewer||!!viewerToken||!available||d.connection!=='USB';
        if(!available){link.hidden=true;link.removeAttribute('href');}
        // The server never auto releases a viewer: destroy this page's frame first,
        // then acknowledge close. Another tab's lease remains until owner recovery.
        if(viewerToken&&!openingViewer&&!closePending){
          if(!d.vysor?.viewerOpen){destroyFrame();void closeViewer().then(ok=>{if(!ok&&!devices.get(id)?.data?.vysor?.viewerOpen){viewerToken='';closeButton.hidden=true;vysorState.textContent='Viewer đã đóng; xác nhận không còn lease trong inventory.';}});}
          else if(d.vysor?.shouldClose||d.vysor?.iframeAllowed!==true||d.owner?.kind!=='viewer')void closeViewer();
        }
        pick.disabled=!canSelect(d);pick.title=invalidReason(id,d);pick.checked=selected.has(id);card.classList.toggle('is-selected',pick.checked);
        status.textContent=stateLabel(d);status.className='tag lab-device-status '+(d.busy?'warn':stateOf(d)==='ready'?'ok':'');
        meta.textContent=[d.platform?.toUpperCase(),d.model,d.version,d.connection,labels[d.transport]||d.transport].filter(Boolean).join(' · ');
        model.textContent=d.model||'';platform.textContent=[d.platform?.toUpperCase(),d.version].filter(Boolean).join(' · ')||'—';connection.textContent=[d.connection,labels[d.transport]||d.transport].filter(Boolean).join(' · ')||'—';appium.textContent=d.serverReady?'Ready · '+(labels[d.server]||d.server):labels[d.server]||d.server||'—';
        tags.replaceChildren(badge('Driver: '+(labels[d.driver]||d.driver),d.driver==='installed'?'ok':'warn'),badge('Appium: '+(labels[d.server]||d.server),d.serverReady?'ok':''),badge('Session: '+(d.sessionState==='active'?'đã mở':d.sessionState==='reserved'?'đang chuẩn bị':d.sessionState==='external'?'bên ngoài':'chưa mở'),d.sessionState==='active'?'ok':''),badge('Log: '+(d.logCount||0)));
        if(d.screen==='sleeping'||d.screen==='locked')tags.append(badge(d.screen==='sleeping'?'Màn hình đang ngủ':'Màn hình bị khóa','warn'));
        const snapshot=progressForDevice(id,d.owner);progressSlot.replaceChildren(MobileRunProgress.compact(snapshot));
        const ports=Object.entries(d.ports||{}).filter(([,x])=>x).map(([k,x])=>k+' '+x).join(' · ');
        detailNotes=[d.leaseStatus==='stale'?(d.recoveryAllowed?'Tiến trình giữ lease đã thoát. Dùng Phục hồi lease cũ (kiểm tra lại port trước khi gỡ).':'Lease cũ đang chặn. Hủy run đang chờ/chạy liên quan trước khi phục hồi.'):d.externalLease?'Đang bị CLI/MCP khác giữ hoặc lease chưa xác định được.':d.owner?'Đang được '+d.owner.kind+' sử dụng.':'',!d.allowLiveView?'Live View tắt trong profile.':'',d.screen==='sleeping'||d.screen==='locked'?'Mở khóa và giữ màn hình sáng trước khi chạy.':'',...(d.guidance||[])].filter(Boolean);hint.textContent=[ports,...detailNotes].filter(Boolean).join(' · ');
        recover.hidden=d.leaseStatus!=='stale';recover.disabled=!inventoryFresh||recovering||!d.recoveryAllowed;
        show.disabled=previewRefreshRequired||!!previewBlock(d);show.title=previewBlock(d)||previewProblem;if(show.disabled&&viewing)stop();log.disabled=!d.configured;
        tag=d.sessionTag;sessionLog.hidden=!tag;owner.hidden=!d.owner?.id&&d.owner?.kind!=='record';if(!owner.hidden){owner.textContent=d.owner?.kind==='record'?'Mở Recorder':'Mở run';owner.href=d.owner?.kind==='record'?'#/p/record':'#/run/'+encodeURIComponent(d.owner.id);}
      }};
    }
    function makeExtra(d){
      const card=el('article','panel lab-device lab-new-device'),head=el('div','panel-hd'),title=el('h3','panel-title'),state=badge('Chưa có profile','warn');head.append(title,state);
      const body=el('div','panel-bd'),meta=el('p','lab-device-meta'),hint=el('p','sr-note'),form=el('div','lab-enroll-form'),profileId=el('input'),template=el('select'),add=button('Thêm profile','btn primary');
      profileId.placeholder='Tên profile test (VD: android-02)';profileId.setAttribute('aria-label','Tên profile mới');template.setAttribute('aria-label','Profile mẫu');
      form.append(template,profileId,add);body.append(meta,hint,form);card.append(head,body);extraList.append(card);let busy=false,entry=d;
      profileId.oninput=()=>{add.disabled=!inventoryFresh||busy||!template.value||!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/.test(profileId.value.trim())||!entry.token;};
      template.onchange=profileId.oninput;
      add.onclick=async()=>{if(add.disabled)return;const id=profileId.value.trim();if(!await ctx.confirmBox('Thêm thiết bị test?',ctx.esc(id+' · '+entry.model+' · sử dụng app từ '+template.value),'Thêm profile'))return;
        busy=true;profileId.oninput();try{await request('/api/lab/enroll','POST',{token:entry.token,profileId:id,templateId:template.value});notice('Đã thêm profile '+id+' vào cấu hình local.');await ctx.loadSuites();updateFlowOptions();await poll(true);}
        catch(e){notice(e.message,true);}finally{busy=false;profileId.oninput();}};
      return {card,data:null,markStale(){profileId.oninput();},update(next){entry=next;this.data={...next,configured:false};title.textContent=next.model;meta.textContent=[next.platform.toUpperCase(),next.version,next.connection,labels[next.transport]||next.transport].filter(Boolean).join(' · ');
        const templates=lastList.filter(x=>x.configured&&x.platform===next.platform).map(x=>x.id),previous=template.value;
        if(templates.join('|')!==[...template.options].map(x=>x.value).join('|')){template.replaceChildren();for(const id of templates){const o=el('option',null,'App từ '+id);o.value=id;template.append(o);}if(templates.includes(previous))template.value=previous;}
        form.hidden=!next.token||!templates.length||!['online','paired'].includes(next.transport);
        hint.textContent=form.hidden?'Cần thiết bị sẵn sàng và profile app cùng nền tảng.':'Tạo profile local với port riêng. Live view, evidence và cấp quyền WDA tự động mặc định tắt.';
        profileId.oninput();}};
    }
    function renderSessions(items){sessionList.replaceChildren();if(!items.length){sessionList.append(el('p','sr-note','Không có run đang chạy hoặc chờ.'));return;}
      for(const r of items){const row=el('div','lab-session-row'),info=el('div'),link=el('a','lab-run-link',r.name);link.href='#/run/'+encodeURIComponent(r.id);info.append(link,el('p','sr-note',[(r.devices||[]).join(', '),r.startedAt?'Tạo lúc '+new Date(r.startedAt).toLocaleTimeString():''].filter(Boolean).join(' · ')));if(r.waitReason)info.append(el('p','sr-note',r.waitReason));const snapshot=liveRuns.get(r.id);if(snapshot)for(const d of snapshot.devices)info.append(MobileRunProgress.compact(d));row.append(info,badge(r.status==='running'?'Running':'Queued',r.status==='running'?'ok':'warn'));const stop=button('Dừng','btn danger');stop.onclick=async()=>{if(ctx.run(r.id)){await ctx.stopRun(r.id);return;}if(await ctx.confirmBox('Dừng run?',ctx.esc(r.name),'Dừng'))try{await request('/api/run/'+encodeURIComponent(r.id),'DELETE');await poll();}catch(e){notice(e.message,true);}};row.append(stop);sessionList.append(row);}
    }
    async function poll(force=false){if(disposed||loading)return;loading=true;refresh.disabled=true;if(force)refresh.textContent='Đang quét…';try{
      const data=await request('/api/lab/status'+(force?'?refresh=1':''));if(disposed)return;
      await loadLiveProgress(data.runs||[]);if(disposed)return;const list=data.devices||[];
      heldHost.replaceChildren();const held=Array.isArray(data.vysorHeld)?data.vysorHeld:[];
      heldHost.hidden=!held.length;
      for(const id of held){const recoverViewer=button('Phục hồi lease Vysor · '+id);recoverViewer.onclick=async()=>{
        if(!await ctx.confirmBox('Đã đóng TẤT CẢ viewer?',ctx.esc('Chỉ giải phóng lease sau khi đóng mọi iframe/viewer Vysor Web/Desktop của thiết bị. Synora không kiểm soát cửa sổ khác. Không tự động ngắt Vysor hoặc dừng Appium.'),'Xác nhận đã đóng'))return;
        const local=devices.get(id);if(local)await local.closeViewer();
        try{await request('/api/lab/'+encodeURIComponent(id)+'/vysor/viewer/close','POST',{confirmAllViewersClosed:true});notice('Đã giải phóng lease Vysor.');}catch{/* If local token already released its lease, nothing left. */}
        await poll(true);
      };heldHost.append(recoverViewer);}
      capacity=data.capacity||4;used=data.used||0;lastList=list;lastExtra=data.unconfigured||[];inventoryFresh=true;stats.dataset.fresh='true';
      scanState.textContent='Quét lúc '+new Date(data.checkedAt||Date.now()).toLocaleTimeString();scanState.classList.remove('lab-scan-stale');
      metric.get('Thiết bị online').textContent=[...list,...lastExtra].filter(d=>d.transport==='online').length;
      metric.get('Sẵn sàng').textContent=list.filter(d=>stateOf(d)==='ready').length;
      metric.get('Đang sử dụng').textContent=list.filter(d=>d.busy).length;
      metric.get('Chưa cấu hình').textContent=lastExtra.length+list.filter(d=>!d.configured).length;
      metric.get('Slot đang dùng').textContent=data.used+'/'+data.capacity;
      metric.get('Run đang chạy').textContent=(data.runs||[]).filter(r=>r.status==='running').length;
      metric.get('Run chờ').textContent=(data.runs||[]).filter(r=>r.status==='queued').length;
      if(pendingDefaultDevice){const candidate=list.find(d=>d.id===pendingDefaultDevice&&canSelect(d));if(candidate&&!selected.size)selected.add(candidate.id);pendingDefaultDevice='';}validateSelection();
      for(const d of list){if(!devices.has(d.id))devices.set(d.id,makeCard(d.id));const card=devices.get(d.id);if(force)card.resetPreviewPolicy();card.update(d);}
      for(const [id,c] of devices)if(!list.some(d=>d.id===id)){c.stop();c.screen.remove();c.card.remove();devices.delete(id);}
      const choices=list.filter(d=>d.configured).map(d=>d.id);if(choices.join('|')!==[...ld.options].map(o=>o.value).join('|')){ld.replaceChildren();for(const id of choices){const opt=el('option',null,id);opt.value=id;ld.append(opt);}chooseLog(choices.includes(logDevice)?logDevice:detailId&&choices.includes(detailId)?detailId:'');}
      const seen=new Set();for(const [idx,d] of lastExtra.entries()){const key=d.token||d.platform+':'+idx+':'+d.model;seen.add(key);if(!extras.has(key))extras.set(key,makeExtra(d));extras.get(key).update(d);}
      for(const [key,c] of extras)if(!seen.has(key)){c.card.remove();extras.delete(key);}
      applyFilters();
      const runs=data.runs||[];renderSessions(runs);const queued=runs.filter(r=>r.status==='queued').length;queueJump.textContent='Hàng đợi · '+queued;tabButtons.get('queue').textContent='Hàng đợi · '+queued+' / '+runs.length;
      if(!detailId&&list.length)selectDetail(list[0].id,detailTab);else refreshDetail();updateSelected();refresh.textContent='Làm mới';
    }catch{if(!disposed){inventoryFresh=false;stats.dataset.fresh='false';refresh.textContent='Thử lại';scanState.textContent='Mất kết nối inventory · số liệu cũ · thử lại';scanState.classList.add('lab-scan-stale');for(const c of devices.values())c.markStale();for(const c of extras.values())c.markStale();refreshDetail();updateSelected();}}finally{loading=false;refresh.disabled=false;}}
    const onHidden=()=>{if(document.hidden)for(const c of devices.values())void c.closeViewer();};
    const onPageHide=()=>{for(const c of devices.values())void c.closeViewer();};
    document.addEventListener('visibilitychange',onHidden);window.addEventListener('pagehide',onPageHide);
    refresh.onclick=()=>poll(true);void poll();const pollTimer=setInterval(poll,2000),logTimer=setInterval(pollLogs,1200);
    return {dispose(){disposed=true;document.removeEventListener('visibilitychange',onHidden);window.removeEventListener('pagehide',onPageHide);launchObserver.disconnect();if(main)main.style.scrollPaddingBottom=previousScrollPadding;clearInterval(pollTimer);clearInterval(logTimer);for(const c of devices.values())c.stop();}};
  }
  return {render};
})();
