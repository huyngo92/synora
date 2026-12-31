import {studioAssets} from '../studio-assets';
import fs from 'node:fs';
import path from 'node:path';
import {ROOT} from '../paths';
import {manualAlias,manualTraceSchema,manualPlanSchema} from '../schema/manual';
import type {Summary,StepResult,SuiteCaseReport} from './report';

const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const esc=(v:unknown)=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
const statuses:Record<string,[string,string]>={passed:['pass','Pass'],failed:['fail','Fail'],error:['error','Lỗi'],cancelled:['cancelled','Đã hủy'],notrun:['skip','Chưa chạy'],queued:['none','Đang chờ'],running:['none','Đang chạy']};
const pill=(status:string)=>{const [cls,label]=statuses[status]??statuses.notrun;return '<span class="pill '+cls+'">'+label+'</span>';};
const duration=(ms:unknown)=>typeof ms==='number'&&Number.isFinite(ms)&&ms>=0?(ms<1000?Math.round(ms)+' ms':(ms/1000).toFixed(2)+' s'):'—';
const elapsed=(s:Summary)=>s.endedAt?Date.parse(s.endedAt)-Date.parse(s.startedAt):NaN;
const timestamp=(v:unknown)=>typeof v==='string'&&Number.isFinite(Date.parse(v))?new Date(v).toISOString().replace('T',' ').replace(/\.\d{3}Z$/,' UTC'):'—';
const count=(n:unknown,fallback:number)=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=fallback?n:fallback;
const link=(id:string,file:string,label:string)=>uuid.test(id)?'<a href="/reports/'+id+'/'+file+'" class="report-link">'+esc(label)+'</a>':'';
const note=(v:unknown)=>typeof v==='string'?v.slice(0,2000):'';
const evidence=(s:Summary)=>s.caseEvidence?'<div class="evidence-line">Evidence · Screenshot: '+esc(s.caseEvidence.screenshot)+' · Recording: '+esc(s.caseEvidence.video)+' <span class="dim">(mở Allure để xem tệp đã được duyệt)</span></div>':'';
const manualFor=(s:Summary)=>{const m=manualTraceSchema.safeParse(s.manual);return m.success?m.data:undefined;};
const manualRef=(s:Summary)=>{const m=manualFor(s);return m?'<span class="tag env">'+esc(manualAlias(m.caseNo))+'</span> <span class="dim">Sheet '+esc(m.sheet)+' · Row '+m.row+' · No. '+m.caseNo+'</span>':'';};
let assets:{css:string;logo:string;theme:string;font:string}|undefined;
function brand(){
 if(assets)return assets;
 const dir=studioAssets();
 const read=(name:string)=>{try{return fs.readFileSync(path.join(dir,name));}catch{return Buffer.alloc(0);}};
 assets={css:read('synora-report.css').toString(),logo:read('synora-logo.svg').toString('base64'),theme:read('synora-theme.js').toString(),font:read('fonts/inter-variable.woff2').toString('base64')};
 return assets;
}
const STYLE=`
@font-face{font-family:ReportInter;src:url(data:font/woff2;base64,FONT_DATA) format('woff2');font-weight:100 900;font-display:swap}
:root{--font-sans:ReportInter,system-ui,-apple-system,sans-serif;--ok:#1D7133;--err:#B42318;--warn:#9A4B0A}
:root.dark{--ok:#70CA83;--err:#FF8A84;--warn:#FFB66E}
.page{max-width:1480px}.detail-head,.detail-head.st-pass,.detail-head.st-fail,.detail-head.st-error,.detail-head.st-cancelled{border:1px solid var(--border)}
.detail-head .main{min-width:0}.detail-head h1,.cell-name,.meta-line{overflow-wrap:anywhere}
.stat .v{font-size:26px}.panel-title small{letter-spacing:0}.result-table{table-layout:fixed}.result-table th{white-space:normal}
.result-table td{vertical-align:top;overflow-wrap:anywhere}.result-table th:first-child{width:52px}.result-table th:nth-child(3){width:108px}.result-table th:nth-child(4){width:98px}
.cell-name{font-weight:650}.cell-sub{font:11px/1.5 var(--font-mono);color:var(--dim);margin-top:3px}
.cell-meta{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-top:6px}.report-link{font-weight:600;font-size:12px}
.run-note{white-space:pre-wrap;overflow-wrap:anywhere;color:var(--err);margin-top:8px;font-size:12px}
.manual-box{border:1px solid var(--border);background:var(--surface-2);border-radius:6px;padding:12px;margin:10px 0}
.manual-box h3{font-size:13px;margin:0 0 5px}.manual-box p,.manual-box li{white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px}
.manual-box ul,.manual-box ol{padding-left:20px;margin:4px 0 9px}.manual-box .dim{font-size:11px}
.case-detail{margin-top:8px}.case-detail summary{cursor:pointer;font-weight:600;font-size:12px;color:var(--brand)}.case-detail[open] summary{margin-bottom:7px}
.step-list{display:grid;gap:5px}.step-line{border:1px solid var(--border);border-radius:4px;padding:7px 9px;overflow-wrap:anywhere}
.step-line .step-head{display:flex;flex-wrap:wrap;align-items:center;gap:7px}.step-line .step-note{font-size:11px;margin-top:3px;white-space:pre-wrap}
.evidence-line{font-size:11px;margin-top:7px;overflow-wrap:anywhere}.foot{padding:4px 0}
.btn[hidden]{display:none!important}.result-table tr[hidden]{display:none}.result-table .is-fail>td:first-child{box-shadow:none}
.btn:focus-visible,summary:focus-visible,input:focus-visible,a:focus-visible{outline:2px solid var(--brand);outline-offset:2px}
@media(max-width:720px){.page{padding:14px 10px 30px}.syn-header{padding:10px;gap:8px}.syn-header-right{min-width:0}.detail-actions{width:100%}.result-table{min-width:620px}.stats{gap:8px}.stat{padding:10px}.panel-hd,.panel-bd{padding:10px}.seg{flex-wrap:wrap}.seg button{min-height:36px}}
@page{size:A4 portrait;margin:13mm 11mm}
@media print{
 :root,:root.dark,:root:not(.light){--bg:#fff;--bg-2:#eee;--surface:#fff;--surface-2:#f7f8fa;--ink:#231f20;--ink-2:#39363a;--muted:#50505a;--dim:#606069;--border:#d4d7db;--rule:#e3e5e7;--brand:#0066b3;--ok:#1d7133;--err:#b42318;--warn:#9a4b0a;--ok-soft:#e8f5ea;--err-soft:#fce8e9;--warn-soft:#fdefe2;--brand-soft:#e6f0f8;--fail-row:#fff;color-scheme:light}
 body{font-size:10px;print-color-adjust:exact;-webkit-print-color-adjust:exact}.page{max-width:none;padding:4px 0 0}.syn-header{min-height:0;padding:5px 0;border-bottom:1px solid var(--border)}.syn-logo{width:29px;height:29px}.syn-title{font-size:15px}.syn-sub{font-size:8px;display:block}
 .detail-head{padding:9px;margin-bottom:7px;break-inside:avoid}.detail-head h1{font-size:14px}.meta-line{font-size:9px;gap:4px 10px}.stats{grid-template-columns:repeat(3,minmax(0,1fr));gap:5px;margin-bottom:8px;break-inside:avoid}.stat{padding:7px}.stat .k{font-size:8px}.stat .v{font-size:18px}.stat .s{font-size:9px}
 .page>section+section,.panel+.panel{margin-top:8px}.panel{overflow:visible;box-shadow:none}.panel-hd{padding:7px 9px;break-after:avoid}.panel-title{font-size:11px}.panel-bd{padding:7px 9px}.tbl-scroll{overflow:visible}.result-table{min-width:0;font-size:9px}.result-table th{font-size:8px;padding:5px;white-space:normal}.result-table td{padding:5px}.result-table th:first-child{width:30px}.result-table th:nth-child(3){width:65px}.result-table th:nth-child(4){width:62px}.result-table thead{display:table-header-group}
 .result-table tr[hidden]{display:table-row!important}.result-table tr{break-inside:auto}.cell-sub,.step-line .step-note,.evidence-line,.manual-box .dim,.report-link{font-size:8px}.pill,.tag{font-size:8px;white-space:normal}.manual-box{padding:7px;margin:6px 0}.manual-box h3{font-size:10px;break-after:avoid}.manual-box p,.manual-box li,.case-detail summary{font-size:9px}.step-line{break-inside:avoid;padding:5px}.step-list{display:block}.step-line+.step-line{margin-top:3px}.foot{font-size:8px}.no-print{display:none!important}
}
`;
function manualBlock(s:Summary){
 const m=manualFor(s);if(!m)return '';
 return '<section class="manual-box"><h3>Manual TestPlan · '+esc(manualAlias(m.caseNo))+' · '+esc(m.title)+'</h3><p class="dim">'+esc(m.workbook)+' · Sheet '+esc(m.sheet)+' · Row '+m.row+' · No. '+m.caseNo+(m.sourceId?' · Source ID '+esc(m.sourceId):'')+'</p><p><b>Precondition:</b> '+esc(m.precondition)+'</p><h3>Manual steps</h3><ol>'+m.steps.map(t=>'<li>'+esc(t)+'</li>').join('')+'</ol><h3>Expected results</h3><ul>'+m.expected.map(t=>'<li>'+esc(t)+'</li>').join('')+'</ul><p><b>Variant:</b> '+esc(m.variant.scope)+' · '+esc(m.variant.coverage)+'</p><ul>'+m.variant.limitations.map(t=>'<li>'+esc(t)+'</li>').join('')+'</ul></section>';
}
function planBlock(s:Summary){
 const p=manualPlanSchema.safeParse(s.manualPlan);if(!p.success)return '';
 const m=p.data;return '<section class="panel"><div class="panel-hd"><h2 class="panel-title">Manual plan scope</h2></div><div class="panel-bd"><p>'+esc(m.workbook)+' · Sheet '+esc(m.sheet)+' · '+(m.sourceCaseCount-m.excluded.length)+'/'+m.sourceCaseCount+' manual cases trong scope</p><p>'+esc(m.scope)+'</p>'+(m.excluded.length?'<div class="manual-box"><h3>Ngoài scope</h3><ul>'+m.excluded.map(x=>'<li>'+esc(manualAlias(x.caseNo))+' · Row '+x.row+' · '+esc(x.reason)+'</li>').join('')+'</ul></div>':'')+'</div></section>';
}
function stepInfo(mapping:Map<string,NonNullable<ReturnType<typeof manualFor>>['mapping'][number]>,t:StepResult){
 const m=mapping.get(t.id);
 return '<div class="step-head"><span class="mono dim">'+esc(t.id)+'</span>'+pill(t.status)+'<b>'+esc(t.command)+'</b><span class="dim">'+duration(t.durationMs)+'</span></div>'+(t.selectorRef?'<div class="step-note dim">Element: '+esc(t.selectorRef)+'</div>':'')+(m?'<div class="step-note"><b>'+esc(m.comment)+'</b><br>Expected: '+esc(m.expected)+'</div>':'')+(t.error?'<div class="run-note">'+esc(note(t.error))+'</div>':'');
}
function row(id:string,name:string,status:string,ms:number|undefined,extra:string,detail:string){
 return '<tr class="res-row" data-status="'+esc(status)+'"><td class="idx">'+esc(id)+'</td><td><div class="cell-name">'+esc(name)+'</div>'+extra+detail+'</td><td>'+pill(status)+'</td><td class="num">'+duration(ms)+'</td></tr>';
}
export function renderMobileReport(s:Summary,children:Summary[]=[],opts:{print?:boolean;allureAvailable?:boolean}={}):string{
 const a=brand(),suite=s.flowId==='suite',rows:{status:string;html:string}[]=[];
 const childByKey=new Map(children.filter(c=>c.suiteRunId===s.runId&&typeof c.suiteCaseKey==='string').map(c=>[c.suiteCaseKey!,c]));
 const stepByKey=new Map(s.steps.map(t=>[t.id,t])),ownMapping=new Map(manualFor(s)?.mapping.map(m=>[m.automationStep,m])??[]);
 if(suite&&Array.isArray(s.suiteChildren)&&s.suiteChildren.length){
   for(const c of s.suiteChildren){
     const t=stepByKey.get(c.key),child=childByKey.get(c.key),owned=child&&child.runId===c.runId&&child.device===c.device&&child.flowId===c.flowId?child:undefined;
     const status=c.completed?c.status:'notrun',kind=c.phase==='setup'?'Setup':c.phase==='teardown'?'Teardown':'Business case';
     const meta='<div class="cell-sub">'+esc(c.flowId)+' · '+esc(c.device)+'</div><div class="cell-meta"><span class="tag">'+kind+'</span>'+ (owned?manualRef(owned):'')+'</div>';
     const links=c.completed?link(c.runId,'report.html','Case diagnostics'):'';
     const mapping=new Map(owned?manualFor(owned)?.mapping.map(m=>[m.automationStep,m])??[]:[]);
     const details=owned&&c.completed?'<details class="case-detail" '+(opts.print?'open':'')+'><summary>Chi tiết bước ('+owned.steps.length+')</summary>'+manualBlock(owned)+evidence(owned)+'<div class="step-list">'+owned.steps.map(t=>'<div class="step-line">'+stepInfo(mapping,t)+'</div>').join('')+'</div></details>':'';
     rows.push({status,html:row(c.key,owned?.name||c.flowId,status,t?.durationMs,meta+(links?'<div class="cell-meta">'+links+'</div>':'')+(t?.error?'<div class="run-note">'+esc(note(t.error))+'</div>':''),details)});
   }
 }else for(const t of s.steps){
   const m=ownMapping.get(t.id);
   rows.push({status:t.status,html:row(t.id,t.command,t.status,t.durationMs,t.selectorRef?'<div class="cell-sub">'+esc(t.selectorRef)+'</div>':'',(m?'<div class="step-note">'+esc(m.comment)+'<br><b>Expected:</b> '+esc(m.expected)+'</div>':'')+(t.error?'<div class="run-note">'+esc(note(t.error))+'</div>':''))});
 }
 const completed=rows.filter(r=>r.status!=='notrun').length,planned=count(suite?s.matrix?.planned:s.plannedSteps,rows.length);
 const pass=rows.filter(r=>r.status==='passed').length,fail=rows.filter(r=>r.status==='failed').length,err=rows.filter(r=>r.status==='error').length,cancel=rows.filter(r=>r.status==='cancelled').length,notRun=Math.max(0,planned-completed);
 const stats=[['Kế hoạch',planned,completed+' đã thực hiện','brand'],['Pass',pass,planned?Math.round(pass/planned*100)+'% kế hoạch':'—','ok'],['Fail',fail,'Assertion','bad'],['Lỗi',err,'Infrastructure / blocked','bad'],['Hủy / chưa chạy',cancel+notRun,cancel+' hủy · '+notRun+' chưa chạy','warn'],['Thời gian',duration(elapsed(s)),'Wall clock','']];
 const allure=s.suiteRunId?link(s.suiteRunId,'allure.html','Allure suite'):opts.allureAvailable!==false?link(s.runId,'allure.html','Allure 3'):'';
 const parent=s.suiteRunId?link(s.suiteRunId,'report.html','Suite summary'):'';
 const ctx=[['Engine',s.engine?s.engine.name+'@'+s.engine.version+' · '+s.engine.mode:'Unknown'],['Environment',s.environment],['Dataset',s.dataset],['Device',s.selection?.devices?.join(', ')||s.device],['Platform',s.platform],['Role',s.selection?.role],['Core',s.selection?.core],['Bắt đầu',timestamp(s.startedAt)],['Kết thúc',timestamp(s.endedAt)]].filter(x=>x[1]).map(([k,v])=>'<span><b>'+esc(k)+':</b> '+esc(v)+'</span>').join('');
 return '<!doctype html><html lang="vi"'+(opts.print?' class="light"':'')+'><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; font-src data:; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'"><title>Synora Mobile · '+esc(s.name)+'</title><style>'+a.css+'\n'+STYLE.replace('FONT_DATA',a.font)+'</style>'+(opts.print?'':'<script>'+a.theme+'</script>')+'</head><body><div class="syn-accent"></div><header class="syn-header">'+(a.logo?'<img class="syn-logo" alt="Synora" src="data:image/svg+xml;base64,'+a.logo+'">':'')+'<div class="syn-brand-text"><div class="syn-title">Synora <em>Mobile Studio</em></div><div class="syn-sub">Appium · Execution report</div></div><div class="syn-header-right"><button class="syn-theme-btn" data-syn-theme aria-label="Đổi giao diện"></button></div></header><main class="page"><div class="crumb">Reports <span class="sep">/</span> '+esc(s.runId)+'</div><section class="detail-head"><div class="main"><h1>'+esc(s.name)+' '+pill(s.status)+'</h1><div class="meta-line">'+ctx+'</div>'+(s.error?'<p class="run-note">'+esc(note(s.error))+'</p>':'')+(parent?'<div class="cell-meta">'+parent+'</div>':'')+'</div><div class="detail-actions">'+allure+(uuid.test(s.runId)?'<a id="pdf-download" class="btn primary" href="/reports/'+s.runId+'/report.pdf" download>Tải PDF</a>':'')+'<button class="btn ghost" type="button" id="print-report">In / PDF</button></div></section><section class="stats">'+stats.map(([title,val,sub,cls])=>'<div class="stat '+cls+'"><div class="k">'+esc(title)+'</div><div class="v">'+esc(val)+'</div><div class="s">'+esc(sub)+'</div></div>').join('')+'</section>'+planBlock(s)+(suite?'':manualBlock(s)+evidence(s))+'<section class="panel"><div class="panel-hd"><h2 class="panel-title">'+(suite?'Kết quả theo case / device':'Kết quả từng bước')+'<small id="shown">'+rows.length+' mục</small></h2><div class="panel-tools"><input id="q" type="search" placeholder="Tìm case / bước…" aria-label="Tìm kết quả"><div class="seg" role="group" aria-label="Lọc trạng thái">'+[['all','Tất cả'],['passed','Pass'],['failed','Fail'],['error','Lỗi'],['cancelled','Hủy'],['notrun','Chưa chạy']].map(([v,l])=>'<button type="button" data-filter="'+v+'" aria-pressed="'+(v==='all')+'" class="'+(v==='all'?'on':'')+'">'+l+'</button>').join('')+'</div><button type="button" class="btn ghost btn-sm" id="expand">Mở tất cả</button></div></div><div class="tbl-scroll"><table class="result-table"><thead><tr><th>#</th><th>'+ (suite?'Case / Device / Chi tiết':'Command / Chi tiết')+'</th><th>Kết quả</th><th>Thời gian</th></tr></thead><tbody>'+ (rows.map(r=>r.html).join('')||'<tr class="empty-row"><td colspan="4">Không có bước thực hiện</td></tr>')+'</tbody></table></div></section><p class="foot">Synora Mobile Studio · Evidence screenshot/video giữ trong Allure · PDF bao gồm toàn bộ kết quả, không chỉ bộ lọc hiện tại.</p></main>'+(opts.print?'':'<script>'+SCRIPT+'</script>')+'</body></html>';
}
const SCRIPT=`(()=>{const rows=[...document.querySelectorAll('tr[data-status]')],q=document.getElementById('q'),buttons=[...document.querySelectorAll('[data-filter]')],details=[...document.querySelectorAll('details.case-detail')];let filter='all',snapshot;function apply(){const term=q.value.toLowerCase().trim();let n=0;for(const r of rows){r.hidden=!(filter==='all'||r.dataset.status===filter)||!r.textContent.toLowerCase().includes(term);if(!r.hidden)n++}document.getElementById('shown').textContent=n+' / '+rows.length+' mục'}q.addEventListener('input',apply);buttons.forEach(b=>b.addEventListener('click',()=>{filter=b.dataset.filter;buttons.forEach(x=>{x.classList.toggle('on',x===b);x.setAttribute('aria-pressed',String(x===b))});apply()}));const expand=document.getElementById('expand');expand.hidden=!details.length;expand.onclick=()=>{const open=details.some(d=>!d.open);details.forEach(d=>d.open=open);expand.textContent=open?'Thu gọn tất cả':'Mở tất cả'};document.getElementById('print-report').onclick=()=>window.print();if(location.protocol==='file:'){const d=document.getElementById('pdf-download');if(d)d.hidden=true}window.addEventListener('beforeprint',()=>{snapshot=details.map(d=>d.open);details.forEach(d=>d.open=true)});window.addEventListener('afterprint',()=>{if(snapshot)details.forEach((d,i)=>d.open=snapshot[i]);snapshot=undefined});})();`;
