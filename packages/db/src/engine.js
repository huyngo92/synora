const p=require('./project');
function splitSQL(sql){
 const out=[];let buf='',mode='',dollar='',block=false;
 const flush=()=>{if(buf.trim())out.push(buf.trim());buf='';block=false;};
 for(let i=0;i<sql.length;i++){const c=sql[i],n=sql[i+1];
  if(mode==='line'){buf+=c;if(c==='\n')mode='';continue;}
  if(mode==='comment'){buf+=c;if(c==='*'&&n==='/'){buf+=n;i++;mode='';}continue;}
  if(mode==='dollar'){if(sql.startsWith(dollar,i)){buf+=dollar;i+=dollar.length-1;mode='';}else buf+=c;continue;}
  if(mode){buf+=c;if(c===mode){if(n===mode){buf+=n;i++;}else mode='';}continue;}
  if(c==='-'&&n==='-'){mode='line';buf+=c+n;i++;continue;}
  if(c==='/'&&n==='*'){mode='comment';buf+=c+n;i++;continue;}
  if(c==="'"||c==='"'||c==='`'||c==='['){mode=c==='['?']':c;buf+=c;continue;}
  if(c==='$'){const m=sql.slice(i).match(/^\$(?:[A-Za-z_]\w*)?\$/);if(m){dollar=m[0];mode='dollar';buf+=dollar;i+=dollar.length-1;continue;}}
  if(c==='/'&&/(?:^|\n)\s*$/.test(buf)&&/^\s*(?:\r?\n|$)/.test(sql.slice(i+1))){flush();continue;}
  if(c===';'){const body=buf.replace(/^\s*(?:(?:--[^\n]*\n)|(?:\/\*[\s\S]*?\*\/))\s*/g,'').trim();if(!block)block=/^(DECLARE\b|BEGIN\s*(?!TRAN(?:SACTION)?\b|WORK\b|$)(?=[\s\S]))/i.test(body);if(block){buf+=';';if(/\bEND\s*;\s*$/i.test(buf)&&!/^\s*\//.test(sql.slice(i+1))){/* Oracle block terminator may be followed by slash; explicit slash required for multiple nested blocks. */if(!sql.slice(i+1).trim())flush();}}else flush();continue;}buf+=c;
 }
 if(mode&&mode!=='line')throw Error('Unclosed SQL quote/comment');if(block&&!/\bEND\s*;\s*$/i.test(buf))throw Error('Unclosed PL/SQL block; terminate with slash');flush();return out.filter(x=>x.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g,'').trim());
}
function timeout(sql,override){const raw=override??sql.match(/^\s*--\s*@(?:timeout|test-timeout)(?:-ms)?\s*:\s*(\d+)\s*$/m)?.[1]??60000;const n=Number(raw);if(!Number.isInteger(n)||n<100||n>3600000)throw Error('Invalid SQL timeout');return n;}
function driverTimeouts(sql,override,driver){
 const timeoutMs=timeout(sql,override),prefix=/^\s*--\s*@oracle-call-timeout-ms\s*:/mi;
 if(!prefix.test(sql))return {timeoutMs};
 const raw=sql.match(/^\s*--\s*@oracle-call-timeout-ms\s*:\s*(\d+)\s*$/mi)?.[1];
 const oracleCallTimeoutMs=Number(raw);
 if(driver!=='oracle'||!Number.isInteger(oracleCallTimeoutMs)||oracleCallTimeoutMs<1000||oracleCallTimeoutMs>180000||timeoutMs<oracleCallTimeoutMs+30000)throw Error('Invalid Oracle call timeout budget');
 return {timeoutMs,oracleCallTimeoutMs};
}
function parameters(value,row,driver){
 const spec=p.binding(value);
 if(!spec)return undefined;
 if(spec.mode==='positional'){
  if(driver!=='postgres'||spec.order.some(k=>!Object.hasOwn(row,k)))throw Error('Invalid positional parameters');
  return spec.order.map(k=>row[k]);
 }
 if(!['oracle','mssql'].includes(driver)||Object.keys(row).length===0||Object.keys(row).some(k=>!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)||['constructor','prototype','__proto__'].includes(k)))throw Error('Invalid named parameters');
 return Object.fromEntries(Object.entries(row));
}
function render(sql,row){return sql.replace(/'\{\{([\w.-]+)\}\}'|\{\{([\w.-]+)\}\}/g,(_,quoted,bare)=>{const k=quoted||bare;if(!Object.hasOwn(row,k))throw Error('Missing dataset parameter');const v=row[k];if(quoted)return "'"+String(v??'').replace(/'/g,"''")+"'";if(v===null)return 'NULL';if(typeof v==='number'&&Number.isFinite(v))return String(v);throw Error('Unquoted template must be numeric or null');});}
const clean=sql=>sql.replace(/^(?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)+/,'').trim();
function canRead(sql){return /^SELECT\b/i.test(clean(sql))&&!/\b(?:FOR\s+UPDATE|INTO|NEXTVAL)\b/i.test(sql);}
// Generic execution deliberately excludes opaque procedural/DDL statements.
// Explicit allowWrite authorizes only simple transactional DML here; the
// owner-local reviewed provider additionally binds exact counts/digest.
function genericStatement(sql){
 const body=clean(sql.replace(/--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|\[(?:\]\]|[^\]])*\]|\$([A-Za-z_]\w*)?\$[\s\S]*?\$\1\$/g,' '));
 if(!body||/;|\b(?:COMMIT|ROLLBACK|SAVEPOINT|TRUNCATE|CREATE|ALTER|DROP|GRANT|REVOKE|CALL|EXEC(?:UTE)?|NEXTVAL)\b/i.test(body))throw Error('Unsupported transaction statement; use a separately reviewed workflow');
 if(canRead(body)&&!/\b(?:INSERT|UPDATE|DELETE|MERGE)\b/i.test(body))return 'read';
 if(/^(?:INSERT|UPDATE|DELETE|MERGE)\b/i.test(body)&&(!/^(?:UPDATE|DELETE)\b/i.test(body)||/\bWHERE\b/i.test(body)))return 'write';
 throw Error('Unsupported transaction statement; use a separately reviewed workflow');
}

async function runSuite(project,suite,opts={}){const config=p.config(project),scripts=p.selection(suite,opts.scriptIds),results=[];const connect=opts.connect||require('./drivers').connect;
 for(let i=0;i<scripts.length;i++){const s=scripts[i];if(opts.signal?.aborted)break;await opts.before?.(s,i,scripts.length);if(opts.signal?.aborted)break;const start=Date.now(),steps=[],adapters=new Map();let result={id:s.jestId,name:s.label,status:'PASS',steps};
  async function execute(alias,sql,label,expected,params,fullSql=sql,writePlan=false){alias=alias||config.defaultConnection;const def=config.connections[alias];if(!Object.hasOwn(config.connections,alias)||!def)throw Error('Connection alias not configured');if(/^(?:BEGIN\s+(?:TRAN(?:SACTION)?|WORK)\b|BEGIN\s*$|COMMIT\b|ROLLBACK\b|SAVEPOINT\b)/i.test(clean(sql)))throw Error('Transaction control is managed by the runner');const kind=genericStatement(sql);if(kind==='write'&&(!writePlan||def.allowWrite!==true))throw Error('Statement requires allowWrite');if(opts.signal?.aborted)throw Error('Cancelled');if(!adapters.has(alias))adapters.set(alias,await connect({...def,allowWrite:writePlan},{...driverTimeouts(fullSql,s.timeoutMs,def.driver),signal:opts.signal}));const st=Date.now();try{const x=await adapters.get(alias).execute(sql,params);if(opts.signal?.aborted)throw Error('Cancelled');const count=(x.rows?.length??x.affected??0);if(expected!==undefined&&count!==expected)throw Error('Expected row count differs');steps.push({label,db:alias,sql:'[not recorded]',rows:[],rowCount:count,durationMs:Date.now()-st});return x;}catch(e){steps.push({label,db:alias,sql:'[not recorded]',rows:[],durationMs:Date.now()-st,error:e.code&&/^[A-Z0-9_-]+$/.test(String(e.code))?String(e.code):'Statement failed'});throw Error('Statement failed');}}
  try{if(s.path.endsWith('.sql')){const sql=p.read(project,s.path);const stmts=splitSQL(sql),rows=await p.data(project,s);if(!stmts.length)throw Error('No statements');const alias=s.db||config.defaultConnection;const def=Object.hasOwn(config.connections,alias)&&config.connections[alias];if(!def)throw Error('Connection alias not configured');const writePlan=stmts.map(genericStatement).includes('write');if(writePlan&&def.allowWrite!==true)throw Error('Statement requires allowWrite');driverTimeouts(sql,s.timeoutMs,def.driver);
   if(s.binding&&(!s.dataFile||/\{\{[\w.-]+\}\}/.test(sql)))throw Error('Binding requires a dataset without templates');
   // Validate every data row before opening a connection so a malformed later row cannot partially execute the script.
   const binds=s.binding?rows.map(row=>parameters(s.binding,row,def.driver)):null;
   for(const [ri,row] of rows.entries())for(const [si,stmt] of stmts.entries())await execute(alias,binds?stmt:render(stmt,row),'Row '+(ri+1)+' / statement '+(si+1),s.expectedRows,binds?.[ri],sql,writePlan);}else{const spec=JSON.parse(p.read(project,s.path));if(!Array.isArray(spec.test_cases)||!spec.test_cases.length)throw Error('test_cases required');for(const [i,c] of spec.test_cases.entries()){if(!c.validation_query||typeof c.validation_query!=='object')throw Error('validation_query required');const values=[];for(const [alias,sql] of Object.entries(c.validation_query)){if(typeof sql!=='string')throw Error('SQL required');values.push(await execute(alias,sql,'Comparison '+(i+1)));}if(values.length<2)throw Error('Comparison requires multiple results');const stable=rows=>JSON.stringify((rows||[]).map(r=>Object.fromEntries(Object.entries(r).sort())).map(JSON.stringify).sort());if(values.some(x=>stable(x.rows)!==stable(values[0].rows)))throw Error('Comparison differs');}}if(opts.signal?.aborted)throw Error('Cancelled');for(const adapter of adapters.values())await adapter.commit?.();}catch(e){result.status='FAIL';result.error='Execution or assertion failed';for(const adapter of adapters.values())try{await adapter.rollback?.();}catch{}}
  finally{for(const adapter of adapters.values())try{await adapter.close?.();}catch{}}
  result.durationMs=Date.now()-start;result.summary=steps.length+' statements; '+result.status;results.push(result);opts.onResult?.(result);
 }return results;
}
module.exports={splitSQL,render,timeout,driverTimeouts,parameters,canRead,runSuite};
