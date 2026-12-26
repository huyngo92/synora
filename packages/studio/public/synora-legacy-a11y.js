'use strict';
// Opt-in Legacy accessibility adapter for existing shared runner dialogs.
// No network, no automatic confirmations, and no changes to dialog callbacks.
(()=>{
  if(!document.body.classList.contains('syn-legacy-studio'))return;
  const dialogSelector='.modal-bg > [role="dialog"]';
  const focusSelector='button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),a[href],summary,[tabindex]:not([tabindex="-1"])';
  // Skip the corporate navigation without changing the SPA's hash route.
  let skip=document.querySelector('.syn-legacy-skip-link');
  if(!skip){skip=document.createElement('a');skip.className='syn-legacy-skip-link';skip.href='#sr-main';skip.textContent='Đi tới nội dung chính';document.body.prepend(skip);}
  skip.addEventListener('click',event=>{event.preventDefault();const main=document.getElementById('sr-main');if(main){main.tabIndex=-1;main.focus();main.scrollIntoView({block:'start'});}});
  let dialogs=[],lastOutside=document.activeElement,sequence=0;
  const records=new WeakMap();
  const visible=element=>element instanceof HTMLElement&&element.isConnected&&element.getClientRects().length>0&&getComputedStyle(element).visibility!=='hidden'&&!element.closest('[hidden],[inert]');
  const focusable=dialog=>[...dialog.querySelectorAll(focusSelector)].filter(e=>visible(e)&&e.tabIndex>=0&&e.getAttribute('aria-disabled')!=='true');
  const top=()=>dialogs.at(-1);
  const focus=(element)=>{if(visible(element))element.focus({preventScroll:true});};
  function first(dialog){const nodes=focusable(dialog);if(nodes.length)return nodes[0];dialog.tabIndex=-1;return dialog;}
  function reconcile(){
    const next=[...document.querySelectorAll(dialogSelector)],previousTop=top(),nextTop=next.at(-1);
    for(const dialog of next){
      if(records.has(dialog))continue;
      const trigger=visible(document.activeElement)&&!dialog.contains(document.activeElement)?document.activeElement:lastOutside;
      records.set(dialog,{trigger});
      const heading=dialog.querySelector('h1,h2,h3,[data-dialog-title]');
      if(!dialog.hasAttribute('aria-labelledby')&&!dialog.hasAttribute('aria-label')){
        if(heading&&heading.textContent.trim()){
          if(!heading.id)heading.id='synora-legacy-dialog-title-'+(++sequence);
          dialog.setAttribute('aria-labelledby',heading.id);
        }else dialog.setAttribute('aria-label','Hộp thoại Synora Studio');
      }
    }
    dialogs=next;
    if(nextTop&&nextTop!==previousTop){
      // The first enabled item is typically Cancel in a confirmation; forms
      // focus their first field. Never synthesize Enter, click or submission.
      focus(first(nextTop));
    }else if(previousTop&&!nextTop){
      const trigger=records.get(previousTop)?.trigger;
      // Let the invoking route finish. Do not steal focus from a control the
      // callback has explicitly focused after closing the dialog.
      requestAnimationFrame(()=>{if(top())return;const active=document.activeElement;
        if(active!==document.body&&active!==document.documentElement&&visible(active))return;
        if(visible(trigger))focus(trigger);else focus(document.querySelector('.studio-top-nav [aria-current="page"]'));
      });
    }
  }
  document.addEventListener('focusin',event=>{
    const current=top();
    if(current&&!current.contains(event.target)){focus(first(current));return;}
    if(!current&&event.target instanceof HTMLElement&&!event.target.closest('.modal-bg'))lastOutside=event.target;
  },true);
  document.addEventListener('keydown',event=>{
    if(event.key!=='Tab'||event.defaultPrevented)return;
    const current=top();if(!current)return;const nodes=focusable(current);
    if(!nodes.length){event.preventDefault();focus(first(current));return;}
    const a=document.activeElement;
    if(!current.contains(a)||(event.shiftKey&&a===nodes[0])||(!event.shiftKey&&a===nodes.at(-1))){
      event.preventDefault();focus(event.shiftKey?nodes.at(-1):nodes[0]);
    }
  },true);
  new MutationObserver(reconcile).observe(document.body,{childList:true});
  reconcile();
})();
