'use strict';
(function(root){
  function bounds(attrs){
    const m=/^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/.exec(attrs.bounds||'');
    const [x,y,w,h]=m?[+m[1],+m[2],+m[3]-+m[1],+m[4]-+m[2]]:['x','y','width','height'].map(k=>attrs[k]===undefined?NaN:Number(attrs[k]));
    return [x,y,w,h].every(Number.isFinite)&&w>0&&h>0?{x,y,w,h}:null;
  }
  function visibleNodes(nodes){return nodes.filter(n=>n.visible!=='false'&&n.displayed!=='false'&&n['visible-to-user']!=='false');}
  const locatorFields=[['resource-id','id:'],['content-desc','accessibilityId:'],['name','accessibilityId:']];
  function locators(node){
    return [...new Set(locatorFields.flatMap(([key,prefix])=>{
      const value=node[key];
      return typeof value==='string'&&value.trim()&&value.length<=256?[prefix+value]:[];
    }))];
  }
  function uniqueLocators(nodes){
    const counts=new Map();
    for(const n of nodes)for(const s of locators(n))counts.set(s,(counts.get(s)||0)+1);
    return counts;
  }
  const actionPriority=n=>Number(n.clickable==='true'||n.enabled==='true'&&/Button|TextField|Switch/.test(n.type||''));
  // Keyboard path: exact locators only, never invent coordinate fallback.
  // Count all visible candidates (even without bounds) so a potentially
  // ambiguous locator is not presented as unique.
  function keyboardCandidates(nodes){
    const visible=visibleNodes(nodes),counts=uniqueLocators(visible);
    return [...new Set(visible.filter(bounds).sort((a,b)=>actionPriority(b)-actionPriority(a))
      .flatMap(n=>locators(n).filter(s=>counts.get(s)===1)))];
  }
  function candidates(nodes,x,y){
    if(!Number.isFinite(x)||!Number.isFinite(y)||x<0||x>100||y<0||y>100)return [];
    const visible=visibleNodes(nodes);
    const rects=visible.map(n=>({n,b:bounds(n)})).filter(v=>v.b);
    if(!rects.length)return [];
    const right=Math.max(...rects.map(({b})=>b.x+b.w)), bottom=Math.max(...rects.map(({b})=>b.y+b.h));
    if(right<=0||bottom<=0)return [];
    const px=x/100*right,py=y/100*bottom;
    const hit=rects.filter(({b})=>px>=b.x&&px<=b.x+b.w&&py>=b.y&&py<=b.y+b.h)
      .sort((a,b)=>Number(b.n.clickable==='true'||b.n.enabled==='true'&&/Button|TextField|Switch/.test(b.n.type||''))-Number(a.n.clickable==='true'||a.n.enabled==='true'&&/Button|TextField|Switch/.test(a.n.type||''))||a.b.w*a.b.h-b.b.w*b.b.h);
    const result=[],counts=uniqueLocators(visible);
    for(const {n} of hit)for(const selector of locators(n)){
      // iOS name may be a visible label. Review before recording.
      if(counts.get(selector)===1&&!result.includes(selector))result.push(selector);
    }
    return [...result.slice(0,12),'point:'+x.toFixed(1)+','+y.toFixed(1)];
  }
  function parse(source){
    if(typeof source!=='string'||source.length>2000000||/<!DOCTYPE|<!ENTITY/i.test(source))throw new Error('Unsupported UI tree');
    const doc=new DOMParser().parseFromString(source,'application/xml');
    if(doc.querySelector('parsererror'))throw new Error('Invalid UI tree');
    const nodes=Array.from(doc.getElementsByTagName('*'));
    if(nodes.length>10000)throw new Error('UI tree too large');
    return nodes.map(n=>Object.fromEntries(Array.from(n.attributes).map(a=>[a.name,a.value])));
  }
  const api={bounds,candidates,keyboardCandidates,parse};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.MobilePicker=api;
})(globalThis);
