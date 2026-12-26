'use strict';
// One checklist instance per screen. Never mutate the suite or share selection across suites.
const MobileSuiteCases=(()=>{
  const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e;};
  const button=(label,cls='btn ghost btn-sm')=>{const b=el('button',cls,label);b.type='button';return b;};
  function render(s,onChange=()=>{},initial){
    const panel=el('section','mobile-suite-cases');panel.setAttribute('aria-label','Các flow trong suite');
    const known=Array.isArray(s?.cases), allCases=known?s.cases:[];
    const isE2E=(s?.tags||[]).some(t=>(typeof t==='string'?t:t?.t)==='end-to-end');
    const cases=isE2E?allCases.filter(c=>String(c.manualType||'').trim().toLowerCase()==='end to end'):allCases;
    const outside=allCases.length-cases.length;
    const enabled=cases.filter(c=>c.enabled===true&&s.active!==false&&!s.archived);
    const allowed=new Set(enabled.map(c=>c.id)),selected=new Set(Array.isArray(initial)?initial.filter(x=>allowed.has(x)):allowed);
    const manualKey=c=>c.manualNo!=null?'manual:'+String(c.manualNo):null;
    const manualCount=rows=>new Set(rows.map(manualKey).filter(Boolean)).size;
    const groups=new Map();
    for(const c of cases){const key=manualKey(c)||'flow:'+String(c.group||'Flow độc lập');if(!groups.has(key))groups.set(key,[]);groups.get(key).push(c);}
    if(!known){panel.hidden=true;return {panel,blocked:()=>false,ids:()=>undefined,body:()=>({}),summary:()=>null};}
    const head=el('div','msc-head'),title=el('h3','panel-title','Testplan · manual → flow'),count=el('span','msc-count');
    count.setAttribute('aria-live','polite');head.append(title,count);
    const note=el('details','mobile-help msc-help'),summaryNote=el('summary',null,'Cách chọn flow');note.append(summaryNote,el('p','sr-note','Chọn manual testcase hoặc variant. Setup/logout luôn chạy riêng, không tính là business variant; flow tạm tắt và manual-only không thể chọn.'));
    const toolbar=el('div','msc-toolbar'), search=el('input'), filter=el('select');
    search.type='search';search.placeholder='Tìm mã case, flow, nhóm…';search.setAttribute('aria-label','Lọc flow');
    filter.setAttribute('aria-label','Lọc trạng thái flow');
    for(const [key,label] of [['all','Tất cả'],['enabled','Có thể chạy'],['disabled','Chưa thể chạy'],['selected','Đã chọn']]){const option=el('option',null,label);option.value=key;filter.append(option);}
    const all=button('Chọn tất cả'),none=button('Bỏ chọn'),globalAll=button('Chọn toàn bộ'),globalNone=button('Bỏ chọn toàn bộ');
    toolbar.append(search,filter,all,none,globalAll,globalNone);
    const list=el('div','msc-list');list.setAttribute('role','group');list.setAttribute('aria-label','Checklist flow');
    const lifecycle=el('div','msc-lifecycle'),teardown=el('div','msc-lifecycle msc-teardown');
    const hooks=s.lifecycle||{};
    for(const [key,text] of [['setup','Setup / login'],['teardown','Teardown / logout']]){
      if(hooks[key]){const fixed=el('div','msc-fixed');const check=el('input');check.type='checkbox';check.checked=true;check.disabled=true;check.setAttribute('aria-label',text+' (bắt buộc)');const locked=el('span','tag ok msc-locked','LOCKED'),detail=el('span',null,text+' · tự động');fixed.append(check,locked,detail);(key==='teardown'?teardown:lifecycle).append(fixed);}
    }
    if(!lifecycle.childNodes.length&&!teardown.childNodes.length)lifecycle.append(el('p','sr-note','Setup/teardown được cấu hình trong suite (nếu có) luôn chạy cho mỗi thiết bị, không cần tick.'));
    panel.append(head,note);
    if(outside)panel.append(el('p','sr-note msc-outside',outside+' mục ngoài phạm vi End to End · xem Full manual plan.'));
    if(!lifecycle.childNodes.length)lifecycle.hidden=true;if(!teardown.childNodes.length)teardown.hidden=true;panel.append(toolbar,lifecycle,list,teardown);
    const collapsed=new Set(),rowControls=new Map(),groupControls=[];
    function filtered(){const q=search.value.trim().toLowerCase();return cases.filter(c=>{const can=allowed.has(c.id);return (!q||[c.manualNo,c.manualType,c.name,c.flowId,c.file,c.group,c.disabledReason].join(' ').toLowerCase().includes(q))&&(filter.value==='all'||filter.value==='enabled'&&can||filter.value==='disabled'&&!can||filter.value==='selected'&&selected.has(c.id));});}
    const filterActive=()=>!!search.value.trim()||filter.value!=='all';
    function summary(){
      const shown=new Set(filtered().map(c=>c.id)),picked=cases.filter(c=>selected.has(c.id));
      return {manual:manualCount(cases),selectedManual:manualCount(picked),total:cases.length,variants:cases.filter(c=>!!c.flowId||!!c.file||c.enabled===true).length,enabled:enabled.length,selected:selected.size,hidden:[...selected].filter(id=>!shown.has(id)).length,blocked:cases.length-enabled.length,lifecycle:Number(!!hooks.setup)+Number(!!hooks.teardown)};
    }
    function update(){
      const rows=filtered(),ids=rows.filter(c=>allowed.has(c.id)).map(c=>c.id),scoped=filterActive(),n=summary();
      count.textContent=(n.manual?n.manual+' manual TC · ':'')+n.selected+' / '+n.enabled+' variant có thể chạy · '+n.variants+' tổng · '+n.hidden+' đã chọn ngoài bộ lọc'+(n.blocked?' · '+n.blocked+' chưa chạy được':'');
      all.textContent=scoped?'Chọn '+ids.length+' đang lọc':'Chọn tất cả';
      none.textContent=scoped?'Bỏ chọn đang lọc':'Bỏ chọn';
      all.disabled=!ids.some(id=>!selected.has(id));none.disabled=!ids.some(id=>selected.has(id));
      globalAll.hidden=globalNone.hidden=!scoped;globalAll.textContent='Chọn toàn bộ '+enabled.length;globalAll.disabled=selected.size===enabled.length;globalNone.disabled=!selected.size;
      for(const [id,c] of rowControls)c.checked=selected.has(id);
      for(const g of groupControls){const selectedCount=g.all.filter(id=>selected.has(id)).length,shownCount=g.visible.filter(id=>selected.has(id)).length;g.check.disabled=!g.visible.length;g.check.checked=!!g.visible.length&&shownCount===g.visible.length;g.check.indeterminate=shownCount>0&&shownCount<g.visible.length;g.counter.textContent=selectedCount+'/'+g.all.length+' đã chọn'+(scoped?' · '+shownCount+'/'+g.visible.length+' đang lọc':'');}
    }
    function changed(){if(filter.value==='selected')paint(false);else update();onChange();}
    function setIds(ids,value){for(const id of ids){if(value)selected.add(id);else selected.delete(id);}changed();}
    function paint(notify=true){
      const shown=filtered(),shownIds=new Set(shown.map(c=>c.id));
      list.replaceChildren();rowControls.clear();groupControls.length=0;
      let serial=0;
      for(const [key,groupCases] of groups){
        const subset=groupCases.filter(c=>shownIds.has(c.id));if(!subset.length)continue;
        const group=el('section','msc-manual-group'),header=el('div','msc-group'),first=subset[0],check=el('input'),toggle=button('','msc-toggle'),counter=el('span','msc-group-count'),content=el('div','msc-variants');
        const title=manualKey(first)?'Manual TC '+String(first.manualNo).padStart(2,'0')+(first.manualType?' · '+first.manualType:''):first.group||'Flow độc lập';
        const ids=groupCases.filter(c=>allowed.has(c.id)).map(c=>c.id),visible=subset.filter(c=>allowed.has(c.id)).map(c=>c.id);
        check.type='checkbox';check.setAttribute('aria-label','Chọn nhóm '+title+' trong bộ lọc');check.onchange=()=>setIds(visible,check.checked);
        content.id='msc-group-'+(++serial)+'-'+(panel.dataset.instance||''); // panel instance set below
        toggle.setAttribute('aria-controls',content.id);
        const setOpen=open=>{content.hidden=!open;toggle.setAttribute('aria-expanded',String(open));toggle.textContent=(open?'▾ ':'▸ ')+title;};
        setOpen(filterActive()||!collapsed.has(key));toggle.onclick=()=>{const open=content.hidden;if(open)collapsed.delete(key);else collapsed.add(key);setOpen(open);};
        const checkLabel=el('label','msc-group-check');checkLabel.append(check);header.append(checkLabel,toggle,counter);group.append(header,content);groupControls.push({check,counter,all:ids,visible});
        for(const c of subset){
          const row=el('label','msc-row');row.dataset.caseId=String(c.id);const box=el('input');box.type='checkbox';box.disabled=!allowed.has(c.id);box.checked=selected.has(c.id);box.setAttribute('aria-label','Chọn '+(c.flowId||(c.manualNo!=null?'Manual '+c.manualNo:c.name)));rowControls.set(c.id,box);
          const body=el('span','msc-main');body.append(el('strong',null,c.name||c.flowId||'Manual case'));
          const meta=el('span','msc-meta',[c.manualNo!=null?'TC '+c.manualNo:null,c.manualRow!=null?'dòng '+c.manualRow:null,c.flowId||null,c.file||null].filter(Boolean).join(' · '));body.append(meta);
          if(box.disabled)body.append(el('span','msc-reason',c.disabledReason||(s.archived?'Suite lưu trữ':s.active===false?'Suite đang tạm tắt':'Không chạy tự động')));
          const type=el('span','tag',c.manualType||(box.disabled?'Chưa sẵn sàng':'Flow'));
          row.append(box,body,type);content.append(row);box.onchange=()=>setIds([c.id],box.checked);
        }
        list.append(group);
      }
      if(!shown.length)list.append(el('p','sr-note msc-empty','Không có flow khớp bộ lọc. Thử đổi bộ lọc.'));
      update();if(notify)onChange();
    }
    panel.dataset.instance='case-'+(++render.instance);
    all.onclick=()=>setIds(filtered().filter(c=>allowed.has(c.id)).map(c=>c.id),true);
    none.onclick=()=>setIds(filtered().filter(c=>allowed.has(c.id)).map(c=>c.id),false);
    globalAll.onclick=()=>setIds([...allowed],true);globalNone.onclick=()=>setIds([...allowed],false);
    search.oninput=()=>paint();filter.onchange=()=>paint();
    paint(false);
    return {panel,blocked:()=>!selected.size,summary,ids:()=>cases.filter(c=>selected.has(c.id)).map(c=>c.id),body:()=>({selectedCaseIds:cases.filter(c=>selected.has(c.id)).map(c=>c.id)})};
  }
  render.instance=0;
  return {render};
})();

// Local suite account metadata only. Account identifier values never persist to localStorage.
const MobileSuiteAccounts=(()=>{
  const element=(tag,cls,txt)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(txt!==undefined)n.textContent=txt;return n;};
  function render(s,id,onChange=()=>{},preferred,dataset=()=>undefined){
    const panel=element('div','mobile-suite-account');panel.hidden=!s?.account;
    if(!s?.account)return {panel,blocked:()=>false,body:()=>({}),id:()=>undefined,label:()=>undefined};
    const scope=s.account,users=Array.isArray(s.users)?s.users:[];
    const belongs=u=>u.role===scope.role;
    const fitsDataset=u=>!Array.isArray(u.datasetIds)||!!dataset()&&u.datasetIds.includes(dataset());
    const eligible=u=>u.ready===true&&belongs(u)&&fitsDataset(u);
    let allowed=new Map(users.filter(eligible).map(u=>[u.id,u]));
    const label=element('label','f-label','User test · '+scope.role+' · '+scope.core);label.htmlFor=id;
    const select=element('select');select.id=id;select.setAttribute('aria-label','User test của suite');select.setAttribute('aria-describedby',id+'-status');
    const status=element('p','sr-note');status.id=id+'-status';status.setAttribute('aria-live','polite');
    const choose=element('button','btn ghost btn-sm msc-account-choose','Chọn lại user');choose.type='button';choose.onclick=()=>select.focus();
    const placeholder=element('option',null,'Chọn user '+scope.role+'…');placeholder.value='';select.append(placeholder);
    for(const u of users){if(!belongs(u))continue;const opt=element('option',null,'');opt.value=u.id;opt.disabled=!allowed.has(u.id);select.append(opt);}
    if(preferred!==undefined&&users.some(u=>belongs(u)&&u.id===preferred))select.value=preferred;
    else if(users.some(u=>belongs(u)&&u.id===scope.defaultUser))select.value=scope.defaultUser;
    else select.value='';
    function issue(){const u=users.find(u=>u.id===select.value&&belongs(u));
      if(!allowed.size||!allowed.has(select.value))return (u?.ready&&!fitsDataset(u)?'User chưa có fixture/dataset đúng lựa chọn hiện tại.':u?.disabledReason)||scope.message||scope.disabledReason||(!users.length?'Không có catalog/user đúng '+scope.role+' · '+scope.core+' của suite.':!allowed.size?'Không có user sẵn sàng. Kiểm tra credential và fixture local.':'Chọn user đủ điều kiện của suite.');
      return null;
    }
    function update(){allowed=new Map(users.filter(eligible).map(u=>[u.id,u]));const chosen=select.value;
      for(const u of users.filter(belongs)){const opt=[...select.options].find(o=>o.value===u.id);if(opt){opt.disabled=!allowed.has(u.id);opt.textContent=(u.label||u.id)+(u.id===scope.defaultUser?' · mặc định':'')+(allowed.has(u.id)?'':u.ready&&!fitsDataset(u)?' · khác dataset':' · chưa sẵn sàng');}}
      select.disabled=!allowed.size;if(chosen)select.value=chosen;
      const problem=issue();select.setAttribute('aria-invalid',String(!!problem));choose.hidden=!problem||!allowed.size;
      status.textContent=problem||(allowed.size+'/'+users.filter(belongs).length+' user phù hợp dataset · credential local.');
      status.className=problem?'sr-note mobile-account-blocked':'sr-note';
    }
    select.onchange=()=>{update();onChange();};update();panel.append(label,select,status,choose);
    return {panel,refresh:update,focus:()=>select.focus(),blocked:issue,id:()=>allowed.has(select.value)?select.value:undefined,label:()=>allowed.get(select.value)?.label,body:()=>allowed.has(select.value)?{selectedUser:select.value}:{}};
  }
  return {render};
})();
