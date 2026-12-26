import {Catalog,Selector,Platform} from '../schema/model';
import {DataContext} from '../data/resolve';

function targetSelector(s:Selector,platform:Platform,catalog:Catalog):Selector{
  if(!('ref' in s))return s;
  const record=Object.hasOwn(catalog,s.ref)?catalog[s.ref]:undefined;
  const selected=record?.[platform]??record?.common;
  if(!selected)throw new Error('Missing selector ref: '+s.ref);
  if('ref' in selected||'point' in selected)throw new Error('Invalid catalog selector');
  return selected;
}
export function concrete(s:Selector,platform:Platform,catalog:Catalog,data:DataContext):Selector{
  const target=targetSelector(s,platform,catalog);
  // Classify before interpolation: a dynamic label that looks like XPath must stay a label.
  if('legacy' in target)return resolveLegacy(target.legacy,platform,data);
  return data.resolve(target);
}
export function concreteStrategies(s:Selector,p:Platform,catalog:Catalog,data:DataContext):string[]{
  const target=targetSelector(s,p,catalog),resolved=concrete(target,p,catalog,data);
  return 'legacy' in target&&'xpath' in resolved?legacyXPathStrategies(resolved.xpath,p):strategies(resolved,p);
}
export function xpathLiteral(text:string):string{
  if(!text.includes("'"))return "'"+text+"'";
  if(!text.includes('"'))return '"'+text+'"';
  return 'concat('+text.split("'").map(v=>"'"+v+"'").join(', "\'", ')+')';
}
function variable(data:DataContext,key:string):string{
  return data.resolve('${'+key+'}');
}
function literalArgs(template:string,data:DataContext):string{
  // Validate template fragments before replacing; argument contents are always data, never grammar.
  const marker=/\{\{arg:([A-Za-z_][A-Za-z0-9_]*)\}\}/g;
  if(/\{\{|\}\}/.test(template.replace(marker,'')))throw new Error('Invalid legacy argument marker');
  return template.replace(marker,(_,key:string)=>variable(data,key));
}
function xpathTemplate(template:string,data:DataContext):string{
  const parts=/'[^']*'|"[^"]*"|\{\{[^{}]*\}\}/g;
  let out='',end=0;
  for(const match of template.matchAll(parts)){
    const start=match.index!;
    const prefix=template.slice(end,start);
    if(/\{\{|\}\}/.test(prefix))throw new Error('Invalid legacy XPath marker');
    out+=prefix;const token=match[0];
    if(token[0]==="'"||token[0]==='"'){
      out+=/\{\{|\}\}/.test(token)?xpathLiteral(literalArgs(token.slice(1,-1),data)):token;
    }else{
      const index=/^\{\{index:([A-Za-z_][A-Za-z0-9_]*)\}\}$/.exec(token);
      if(!index)throw new Error('Legacy XPath argument must be inside a quoted literal');
      const value=variable(data,index[1]);
      if(!/^[1-9]\d{0,3}$/.test(value))throw new Error('Legacy XPath index must be a positive integer below 10000');
      out+=value;
    }
    end=start+token.length;
  }
  const suffix=template.slice(end);
  if(/\{\{|\}\}/.test(suffix))throw new Error('Invalid legacy XPath marker');
  return out+suffix;
}
/** BaseMobiPage.elementAttribute compatibility, scoped to the explicitly requested legacy type. */
export function resolveLegacy(value:string,p:Platform,data=new DataContext({})):Selector{
  if(value.includes('${')||value.includes('%s'))throw new Error('Use typed legacy argument markers instead of raw interpolation');
  // Single-root selectors also occur in the old iOS catalog; never reinterpret them as accessibility IDs.
  if(/^\s*(?:\/|\(\s*(?:\/|\())/.test(value)){
    if(p==='android'&&/\/XCUIElementType[A-Za-z]*/.test(value))throw new Error('iOS XPath unsupported on Android');
    if(p==='ios'&&/\/android\.(?:widget|view)\./.test(value))throw new Error('Android XPath unsupported on iOS');
    // Keep any explicit position/last() from source. Do not append [last()] to all iOS XPath.
    return {xpath:xpathTemplate(value,data)};
  }
  if(/^id\//i.test(value)||/^[A-Za-z0-9_.]+:id\//.test(value)){
    if(p!=='android')throw new Error('Android legacy resource ID unsupported on iOS; use an accessibility ID instead');
    const id=literalArgs(value.replace(/^id\//i,''),data);
    if(!id)throw new Error('Empty legacy resource ID');
    return {id};
  }
  if(/^\.text(?:Contains|StartsWith|Matches)?\s*\(/.test(value)){
    if(p!=='android')throw new Error('Android UiSelector unsupported on iOS');
    // Parse one literal-based historical shorthand, not a free-form Java method chain.
    const m=/^\.(text(?:Contains|StartsWith|Matches)?)\(\s*(['"])([\s\S]*)\2\s*\)$/.exec(value.trim());
    if(!m)throw new Error('Unsupported legacy UiSelector shorthand');
    const arg=literalArgs(m[3],data);
    return {androidUiAutomator:'new UiSelector().'+m[1]+'('+JSON.stringify(arg)+')'};
  }
  const label=literalArgs(value,data);
  if(!label)throw new Error('Empty legacy accessibility label');
  return {reactNative:label};
}
/** Common RN legacy patterns use a single class + attribute. Compile equivalent
 * exact native queries first, keeping the original XPath as a bounded fallback.
 * Never optimize hierarchy, contains(), ordinal, union or other XPath semantics. */
function legacyXPathStrategies(xpath:string,p:Platform):string[]{
  const match=/^\/\/([A-Za-z][A-Za-z0-9_.]*|\*)\[\s*@([A-Za-z-]+)\s*=\s*(['"])([^'"]*)\3\s*\]$/.exec(xpath);
  if(!match)return [xpath];
  const [,type,attr,,value]=match;
  if(/["'\\\u0000-\u001f]/.test(value))return [xpath];
  const quoted=JSON.stringify(value);
  if(p==='android'){
    const method=attr==='text'?'text':attr==='content-desc'?'description':attr==='resource-id'?'resourceId':undefined;
    if(!method||(type!=='*'&&!/^android\.(?:widget|view)\./.test(type)))return [xpath];
    return ['android=new UiSelector()'+(type==='*'?'':'.className('+JSON.stringify(type)+')')+'.'+method+'('+quoted+')',xpath];
  }
  if(!['name','label'].includes(attr)||(type!=='*'&&!/^XCUIElementType[A-Za-z]+$/.test(type)))return [xpath];
  return ['-ios predicate string:'+(type==='*'?'':'type == '+JSON.stringify(type)+' AND ')+attr+' == '+quoted,xpath];
}
/** RN testIDs are exposed as accessibility IDs on iOS and often resource IDs on Android.
 * Exact native text/label is a bounded fallback after no visible primary match.
 * For arbitrary punctuation use XPath string quoting rather than native grammar interpolation.
 */
export function strategies(s:Selector,p:Platform):string[]{
  if('legacy' in s){const resolved=resolveLegacy(s.legacy,p);return 'xpath' in resolved?legacyXPathStrategies(resolved.xpath,p):strategies(resolved,p);}
  if('reactNative' in s){
    const label=s.reactNative;
    if(!label)throw new Error('Empty React Native accessibility label');
    const result=['~'+label];
    if(p==='android'){
      if(/^(?:[A-Za-z0-9_.]+:id\/)?[A-Za-z_][A-Za-z0-9_.-]*$/.test(label))result.push('id='+label);
      result.push(/["'\\\u0000-\u001f]/.test(label)?'//*[@text='+xpathLiteral(label)+']':'android=new UiSelector().text('+JSON.stringify(label)+')');
    }else result.push(/["'\\\u0000-\u001f]/.test(label)?'//*[@label='+xpathLiteral(label)+' or @name='+xpathLiteral(label)+']':'-ios predicate string:name == '+JSON.stringify(label)+' OR label == '+JSON.stringify(label));
    return result;
  }
  if('accessibilityId' in s)return ['~'+s.accessibilityId];
  if('id' in s)return ['id='+s.id];
  if('xpath' in s)return [s.xpath];
  if('text' in s){const value=xpathLiteral(s.text);return [p==='android'?'//*[@text='+value+']':'//*[@label='+value+' or @name='+value+']'];}
  if('androidUiAutomator' in s&&p==='android')return ['android='+s.androidUiAutomator];
  if('iosPredicate' in s&&p==='ios')return ['-ios predicate string:'+s.iosPredicate];
  if('iosClassChain' in s&&p==='ios')return ['-ios class chain:'+s.iosClassChain];
  throw new Error('Selector strategy unsupported on selected platform');
}
/** First strategy for callers that need an individual WebDriver query. Execution uses strategies(). */
export function strategy(s:Selector,p:Platform):string{return strategies(s,p)[0];}

/** AI authoring retains its original static strategy scope; new compatibility and RN
 * fallback locators are human-authored test inputs, not AI exploration candidates. */
export function isStaticAiSelector(s:Selector|undefined):boolean{
  return !!s&&!('legacy' in s)&&!('reactNative' in s)&&!('ref' in s)&&!('point' in s)&&!/\$\{|\{\{/.test(JSON.stringify(s));
}
