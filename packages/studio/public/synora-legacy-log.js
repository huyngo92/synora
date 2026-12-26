'use strict';
// Opt-in shared renderer for approved QC OneHub Legacy pipeline-logs style.
// The input has already passed the application's existing log privacy rules.
// Never load hidden logs, synthesize times, or alter the runner's source/filter.
(() => {
  if(!document.body.classList.contains('syn-legacy-studio'))return;
  const LABELS=new Set(['INFO','OK','PASS','WARN','ERR','FAIL','DEBUG','STEP','TRACE','LOG']);
  const rawRows=new WeakMap();
  const normalize=level=>{const v=String(level||'').trim().toUpperCase();const n=({ERROR:'ERR',WARNING:'WARN',PASSED:'PASS',FAILED:'FAIL',SUCCESS:'OK'})[v]||v;return LABELS.has(n)?n:'';};
  const tone=level=>['OK','PASS'].includes(level)?'ok':['ERR','FAIL'].includes(level)?'err':level==='WARN'?'warn':['INFO','STEP','TRACE','DEBUG'].includes(level)?'info':'neutral';
  function classify(message){
    const s=String(message||'').trim();
    const m=s.match(/^(?:\[(?:INFO|OK|PASS(?:ED)?|WARN(?:ING)?|ERR(?:OR)?|FAIL(?:ED)?|DEBUG|STEP|TRACE|LOG|SUCCESS)\]|(?:INFO|OK|PASS(?:ED)?|WARN(?:ING)?|ERR(?:OR)?|FAIL(?:ED)?|DEBUG|STEP|TRACE|LOG|SUCCESS)\b)/i);
    if(m)return normalize(m[0].replace(/[\[\]]/g,''));
    // Explicit numeric HTTP response status. Unknown transport lines remain neutral.
    const http=s.match(/^(?:\[Endpoint\]\s*)?HTTP\s+([1-5]\d\d)\b/i);
    if(http){const code=Number(http[1]);return code>=400?'ERR':code>=300?'WARN':code>=200?'OK':'INFO';}
    return '';
  }
  function timeText(at){
    if(typeof at!=='string'||!at.trim())return '';
    const v=at.trim();if(/^\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?$/.test(v))return v;
    if(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(v)){
      const d=new Date(v);if(Number.isFinite(d.getTime()))return d.toLocaleTimeString('en-GB',{hour12:false});
    }
    return '';
  }
  function parse(raw){
    let rest=String(raw??''),at='';
    const clock=rest.match(/^\[?(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})|\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?)\]?\s+/);
    if(clock){at=clock[1];rest=rest.slice(clock[0].length);}
    const explicit=rest.match(/^(?:\[(INFO|OK|PASS(?:ED)?|WARN(?:ING)?|ERR(?:OR)?|FAIL(?:ED)?|DEBUG|STEP|TRACE|LOG|SUCCESS)\]|(INFO|OK|PASS(?:ED)?|WARN(?:ING)?|ERR(?:OR)?|FAIL(?:ED)?|DEBUG|STEP|TRACE|LOG|SUCCESS)(?=[\s:]))[ \t:]+/i);
    const level=explicit?normalize(explicit[1]||explicit[2]):classify(rest);
    const message=explicit?rest.slice(explicit[0].length):rest;
    return {at,level,message,raw:String(raw??'')};
  }
  function renderInto(node,{at,level,message,raw}){
    const timestamp=timeText(at),label=normalize(level),msg=String(message??'');
    node.classList.add('legacy-log-row','legacy-log-'+tone(label));
    const stamp=document.createElement('span');stamp.className='legacy-log-ts';stamp.textContent=timestamp||'—';if(!timestamp)stamp.setAttribute('title','Không có timestamp trong log');
    const badge=document.createElement('span');badge.className='legacy-log-level';badge.textContent=label||'—';if(!label)badge.setAttribute('title','Không có mức log xác định');
    const content=document.createElement('span');content.className='legacy-log-message';content.textContent=msg;
    // Real spaces preserve the readable text across columns and search/a11y text.
    node.replaceChildren(stamp,document.createTextNode(' '),badge,document.createTextNode(' '),content);
    rawRows.set(node,typeof raw==='string'?raw:[timestamp,label,msg].filter(Boolean).join('  '));
    return node;
  }
  function row(data){return renderInto(document.createElement('div'),data||{});}
  function visibleText(container){return [...container.querySelectorAll('.legacy-log-row')].map(n=>rawRows.get(n)??n.textContent??'').join('\n');}
  async function copyText(value){
    if(typeof value!=='string'||!value||!navigator.clipboard?.writeText)return false;
    try{await navigator.clipboard.writeText(value);return true;}catch{return false;}
  }
  window.SynoraLegacyLog=Object.freeze({row,classify,copyText,visibleText,parse});
  // Shared runner writes actual filtered strings as direct div children.
  // Keep S.lines, search, error-only filter, and renderer fully unchanged.
  let observed, observer, count, copy;
  function decorate(){
    if(!observed?.isConnected)return;
    const bottom=observed.scrollHeight-observed.scrollTop-observed.clientHeight<45;
    for(const line of observed.children)if(line.tagName==='DIV'&&!line.classList.contains('legacy-log-row')){
      const parsed=parse(line.textContent);
      // The existing tool classifier is also a legitimate source of severity;
      // preserve its classification when there is no explicit prefix.
      if(!parsed.level){for(const [cls,level] of Object.entries({'line-pass':'PASS','line-fail':'FAIL','line-err':'ERR','line-warn':'WARN','line-info':'INFO'}))if(line.classList.contains(cls)){parsed.level=level;break;}}
      renderInto(line,parsed);
    }
    const n=observed.querySelectorAll('.legacy-log-row').length;
    if(count)count.textContent=n+' dòng';
    if(copy)copy.disabled=n===0;
    if(bottom)observed.scrollTop=observed.scrollHeight;
  }
  function bind(){
    const term=document.getElementById('sr-terminal');if(term===observed)return;
    observer?.disconnect();observed=term;count=copy=null;if(!term)return;
    term.classList.add('legacy-log-console');term.tabIndex=0;term.setAttribute('aria-label','Console log · có thể cuộn');
    const toolbar=term.closest('.term-wrap')?.querySelector('.term-hd');
    if(toolbar){
      count=document.createElement('span');count.className='legacy-log-count';count.textContent='0 dòng';
      toolbar.append(count);
      // Shared runners may display original local execution output. Copy is not
      // enabled unless a tool explicitly certifies its lines as sanitized.
      if(document.body.dataset.legacyLogCopy!=='sanitized'){decorate();observer=new MutationObserver(decorate);observer.observe(term,{childList:true});return;}
      copy=document.createElement('button');copy.type='button';copy.className='legacy-log-copy';copy.setAttribute('aria-label','Sao chép các dòng log đang hiển thị');copy.title='Chỉ sao chép log đang hiển thị';
      // Static SVG, no external asset URL or user-controlled markup.
      copy.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg><span>Copy</span>';
      copy.onclick=async()=>{const ok=await copyText(visibleText(term));window.SynoraRunner?.ctx?.toast(ok?'Đã sao chép log hiển thị.':'Không sao chép được log.',ok?undefined:'err');};
      toolbar.append(copy);
    }
    decorate();
    observer=new MutationObserver(decorate);observer.observe(term,{childList:true});
  }
  // Rebind on route changes and panel replacement; ignore unrelated inner mutations.
  new MutationObserver(records=>{
    if(observed&&!observed.isConnected){bind();return;}
    if(records.some(r=>[...r.addedNodes].some(n=>n instanceof HTMLElement&&(n.id==='sr-terminal'||n.querySelector('#sr-terminal'))))){bind();}
  }).observe(document.body,{childList:true,subtree:true});
  bind();
})();
