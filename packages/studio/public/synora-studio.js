/* Opt-in full-width Studio navigation for shared runner tools. No changes to the runner
   engine, backend routes, report generation, or specific screen handlers. */
(() => {
  'use strict';
  if (!document.body.classList.contains('syn-studio')) return;
  const mount=()=>{
    const header=document.querySelector('.syn-header'),nav=header?.querySelector('.nav'),main=document.getElementById('sr-main');
    if(!header||!nav||!main||nav.classList.contains('studio-top-nav'))return false;
    nav.classList.add('studio-top-nav');
    nav.setAttribute('aria-label','Điều hướng Studio');
    const history=nav.querySelector('[data-sr-nav="history"]');if(history)nav.append(history);
    const sizeHeader=()=>document.body.style.setProperty('--studio-header-height',header.getBoundingClientRect().height+'px');
    const headerObserver=new ResizeObserver(sizeHeader);headerObserver.observe(header);sizeHeader();
    const slot=document.getElementById('sr-slot');if(slot){slot.setAttribute('role','button');slot.setAttribute('tabindex','0');slot.setAttribute('aria-label','Mở hàng đợi chạy test');slot.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();slot.click();}});}
    const updateA11y=()=>{
      if(slot)slot.setAttribute('aria-label','Mở hàng đợi chạy test · '+(slot.querySelector('#sr-slot-text')?.textContent||''));
      nav.querySelectorAll('[data-sr-nav]').forEach(a=>{if(a.classList.contains('active'))a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');});
      main.querySelectorAll('.chip[data-fenv],.chip[data-fowner],.chip[data-group],.chip[data-env],.chip[data-f]').forEach(c=>{c.setAttribute('role','button');c.setAttribute('tabindex','0');c.setAttribute('aria-pressed',String(c.classList.contains('on')));});
      main.querySelectorAll('button.icon-btn[title]:not([aria-label])').forEach(b=>b.setAttribute('aria-label',b.title));
      main.querySelectorAll('.tbl-wrap .row-actions a[title]:not([data-studio-labelled])').forEach(a=>{
        a.setAttribute('data-studio-labelled','true');a.setAttribute('aria-label',a.title);const t=document.createElement('span');t.textContent=a.title;a.append(t);
      });
      main.querySelectorAll('.tbl-wrap tbody tr[data-id]').forEach(tr=>tr.setAttribute('tabindex','0'));
      const last=main.querySelector('.tbl-wrap thead th:last-child');if(last&&!last.textContent.trim())last.textContent='Báo cáo / thao tác';
    };
    main.addEventListener('keydown',e=>{if((e.key==='Enter'||e.key===' ')&&e.target.matches?.('.chip[role="button"],.tbl-wrap tbody tr[data-id]')){e.preventDefault();e.target.click();}});
    const observer=new MutationObserver(updateA11y);observer.observe(main,{childList:true,subtree:true});observer.observe(nav,{attributes:true,attributeFilter:['class'],subtree:true});if(slot)observer.observe(slot,{childList:true,subtree:true});
    updateA11y();return true;
  };
  if(!mount()){
    const observer=new MutationObserver(()=>{if(mount())observer.disconnect();});
    observer.observe(document.body,{childList:true,subtree:true});
    window.addEventListener('load',()=>{if(mount())observer.disconnect();},{once:true});
  }
})();
