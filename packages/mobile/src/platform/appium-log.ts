import {createHash} from 'node:crypto';
export const sessionTag=(id:string)=>createHash('sha256').update(id).digest('hex').slice(0,8);
// Appium request bodies and arbitrary driver messages can contain credentials or customer data.
// Convert only known HTTP transport metadata into an allowlisted diagnostic, never raw lines.
export function safeAppiumLog(line:string):string|undefined{
  const clean=line.replace(/\x1b\[[0-9;]*m/g,'');
  const match=clean.match(/^\s*(?:\[[A-Za-z0-9@._:-]+\]\s*)*\[HTTP\]\s+(-->|<--)\s+(GET|POST|DELETE|PUT|PATCH)\s+(\S+)(?:\s+(\d{3})\s+(\d+)\s*ms)?/);
  if(!match){
    // A few driver/lifecycle signals help diagnose device startup without forwarding error strings.
    if(!/^\s*\[(?:Appium|AppiumDriver[^\]]*|AndroidUiautomator2Driver[^\]]*|XCUITestDriver[^\]]*|ADB|WDA)\]/.test(clean))return;
    if(/timed out|timeout exceeded/i.test(clean))return 'Driver: command or startup timeout';
    if(/not authorized|unauthorized/i.test(clean))return 'Driver: device authorization required';
    if(/device.*offline|device.*not found/i.test(clean))return 'Driver: device offline or unavailable';
    if(/failed to (?:start|launch|connect)/i.test(clean))return 'Driver: startup or connection failed';
    if(/creating new.*session|new.*session created/i.test(clean))return 'Driver: session creation';
    if(/delete.*session|session.*deleted/i.test(clean))return 'Driver: session teardown';
    return;
  }
  const [,direction,method,url,status,ms]=match;
  const path=url.split('?')[0].replace(/^\/wd\/hub(?=\/)/,'');
  const rawSession=/^\/session\/([^/]+)/.exec(path)?.[1];
  const tag=rawSession?' [S:'+sessionTag(rawSession)+']':'';
  const tail=path.replace(/^\/session\/[^/]+/,'/session/:id').replace(/\/element\/[^/]+/g,'/element/:id');
  const known=/^(?:\/status|\/sessions|\/session|\/session\/:id(?:\/(?:elements?|element\/:id(?:\/(?:click|value|text|clear|displayed|enabled|attribute\/[A-Za-z-]+))?|execute\/sync|actions|source|screenshot|context|contexts|window\/rect|back|appium\/device\/(?:current_package|hide_keyboard)))?)$/;
  // Attributes may carry application-defined names: show only their category.
  const route=known.test(tail)?tail.replace(/\/attribute\/[A-Za-z-]+$/,'/attribute/:name'):'(other webdriver route)';
  return (direction==='-->'?method+' '+route:'HTTP '+(status||'response')+' '+method+' '+route+(ms?' · '+ms+' ms':''))+tag;
}
export function appiumLogReader(onLine:(safe:string)=>void){
  let pending='',discard=false;
  return (chunk:Buffer|string)=>{
    for(const part of String(chunk).split(/(?<=\n)/)){
      const ends=part.endsWith('\n');
      if(!discard){
        pending+=part;
        if(pending.length>4096){pending='';discard=true;}
        else if(ends){const safe=safeAppiumLog(pending.trimEnd());if(safe)onLine(safe);pending='';}
      }
      if(ends)discard=false;
    }
  };
}

/** Endpoint lifecycle lines are intentionally shared. Tagged HTTP lines are
 * attributable only to the exact current/last known session on this profile. */
export function sessionLogLines(lines:Array<{at:string;message:string}>,tag?:string){
  return lines.flatMap(line=>{
    const assigned=/ \[S:([a-f0-9]{8})\]$/.exec(line.message)?.[1];
    return assigned&&assigned!==tag?[]:[{...line,scope:assigned?'session' as const:'endpoint' as const}];
  });
}
