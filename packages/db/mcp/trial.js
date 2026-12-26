import crypto from 'node:crypto';
import net from 'node:net';
import {createRequire} from 'node:module';
import {createTools} from './tools.js';
const require=createRequire(import.meta.url);

const ident='[a-z][a-z0-9_]{0,62}';
const simpleSelect=new RegExp('^SELECT ('+ident+'(?:, *'+ident+')*) FROM ('+ident+')\\.('+ident+')(?: WHERE ('+ident+') = (?:-?[0-9]{1,9}|\'[A-Za-z0-9_.-]{1,64}\'))? LIMIT ([1-9][0-9]{0,2});?$','i');
const envName=/^[A-Z_][A-Z0-9_]{0,79}$/;
const hashPattern=/^[a-f0-9]{64}$/;
const fixedTypes=new Set(['bool','int2','int4','int8','float4','float8','date','timestamp','timestamptz','uuid']);
function boundedBuiltinColumn(c){
 if(c.typeschema!=='pg_catalog')return false;
 if(fixedTypes.has(c.typname))return true;
 if(['varchar','bpchar'].includes(c.typname))return Number.isInteger(c.typmod)&&c.typmod>=5&&c.typmod<=1028;
 if(c.typname==='numeric')return Number.isInteger(c.typmod)&&c.typmod>=4&&((c.typmod-4)>>>16)<=64;
 return false;
}
const safeSummary=(status,reason,extra={},verification='none')=>({status,verification,summary:{mode:'postgres-readonly',reason,...extra}});
const block=reason=>safeSummary('BLOCKED',reason);
const fail=reason=>safeSummary('FAIL',reason);
const isObj=x=>!!x&&typeof x==='object'&&!Array.isArray(x);
const exactKeys=(o,required,optional=[])=>isObj(o)&&required.every(k=>Object.hasOwn(o,k))&&Object.keys(o).every(k=>required.includes(k)||optional.includes(k));
const isLoopback=host=>host==='127.0.0.1'||host==='::1';
function validHost(h){return typeof h==='string'&&h.length<=253&&(net.isIP(h)!==0||/^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(h));}
function compile(draft,policy,env){
 if(!exactKeys(policy,['enabled','mode','isolatedTestApproved','target','connectionEnv','approvedQueries'],['timeoutMs','allowLoopbackPlaintext'])||
    policy.enabled!==true||policy.isolatedTestApproved!==true||policy.mode!=='postgres-readonly')return {reason:'operator-policy-required'};
 if(!exactKeys(policy.target,['host','port','database','user'])||!validHost(policy.target.host)||
    !Number.isInteger(policy.target.port)||policy.target.port<1||policy.target.port>65535||
    typeof policy.target.database!=='string'||typeof policy.target.user!=='string'||
    !/^[A-Za-z0-9_.-]{1,63}$/.test(policy.target.database)||!/^[A-Za-z0-9_.-]{1,63}$/.test(policy.target.user)||
    !exactKeys(policy.connectionEnv,['host','port','database','user','password'])||
    !Object.values(policy.connectionEnv).every(v=>typeof v==='string'&&envName.test(v))||
    new Set(Object.values(policy.connectionEnv)).size!==5)return {reason:'invalid-target-policy'};
 if(policy.allowLoopbackPlaintext!==undefined&&typeof policy.allowLoopbackPlaintext!=='boolean')return {reason:'invalid-target-policy'};
 if(policy.allowLoopbackPlaintext===true&&!isLoopback(policy.target.host))return {reason:'tls-required'};
 const timeoutMs=policy.timeoutMs??5000;
 if(!Number.isInteger(timeoutMs)||timeoutMs<500||timeoutMs>15000)return {reason:'invalid-timeout'};
 if(!Array.isArray(policy.approvedQueries)||!policy.approvedQueries.length||policy.approvedQueries.length>100||
    !policy.approvedQueries.every(q=>exactKeys(q,['sha256','expectedRows'])&&hashPattern.test(q.sha256)&&Number.isInteger(q.expectedRows)&&q.expectedRows>=0&&q.expectedRows<=100)||
    new Set(policy.approvedQueries.map(q=>q.sha256)).size!==policy.approvedQueries.length)return {reason:'invalid-query-policy'};
 if(typeof draft?.path!=='string'||!draft.path.endsWith('.sql')||typeof draft.content!=='string'||Buffer.byteLength(draft.content)>8192)return {reason:'single-sql-file-required'};
 // This is an intentionally narrow grammar, not a general SQL parser. Preserve exact approved bytes for hashing.
 const normalized=draft.content.trim().replace(/[ \t\r\n]+/g,' ');
 const match=simpleSelect.exec(normalized);
 if(!match)return {reason:'query-outside-readonly-grammar'};
 const [,columnsRaw,schemaRaw,tableRaw,whereRaw,limitRaw]=match;
 const schema=schemaRaw.toLowerCase(),table=tableRaw.toLowerCase(),columns=columnsRaw.split(',').map(x=>x.trim().toLowerCase());
 if(schema.startsWith('pg_')||schema==='information_schema'||new Set(columns).size!==columns.length||columns.length>20)return {reason:'query-outside-readonly-grammar'};
 const where=whereRaw?.toLowerCase(),limit=Number(limitRaw);
 if(limit>100)return {reason:'row-limit-exceeded'};
 // Only this exact script, not an AI-proposed digest or a prefix, can be approved.
 const digest=crypto.createHash('sha256').update(draft.content,'utf8').digest('hex');
 const approval=policy.approvedQueries.find(q=>q.sha256===digest);
 if(!approval||approval.expectedRows>limit)return {reason:'query-not-approved'};
 const values=Object.fromEntries(Object.entries(policy.connectionEnv).map(([k,n])=>[k,env[n]]));
 if(values.host!==policy.target.host||values.port!==String(policy.target.port)||values.database!==policy.target.database||values.user!==policy.target.user||
    typeof values.password!=='string'||!values.password||Buffer.byteLength(values.password)>16384)return {reason:'configured-target-mismatch'};
 return {query:draft.content,schema,table,columns:[...new Set([...columns,...(where?[where]:[])])],limit,expectedRows:approval.expectedRows,timeoutMs,
  config:{host:values.host,port:policy.target.port,database:values.database,user:values.user,password:values.password,
   ssl:policy.allowLoopbackPlaintext===true?false:{rejectUnauthorized:true},connectionTimeoutMillis:timeoutMs,query_timeout:timeoutMs,
   statement_timeout:timeoutMs,lock_timeout:Math.min(timeoutMs,2000),idle_in_transaction_session_timeout:timeoutMs,application_name:'synora-ai-readonly',
   // Do not inherit PGOPTIONS or a URI from operator or AI input.
   options:'-c default_transaction_read_only=on -c search_path=pg_catalog'}};
}

const SESSION_SQL=`SELECT current_database() AS db, current_user AS usr,
  current_setting('transaction_read_only') AS tx_readonly,
  pg_is_in_recovery() AS recovery,
  NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles r
    WHERE (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls)
      AND pg_catalog.pg_has_role(current_user,r.oid,'MEMBER')) AS restricted`;
const TABLE_SQL=`SELECT c.oid,c.relkind,c.relpersistence,c.relrowsecurity,
  NOT EXISTS (SELECT 1 FROM pg_catalog.pg_inherits i WHERE i.inhparent=c.oid OR i.inhrelid=c.oid) AS independent
 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname=$1 AND c.relname=$2`;
const COLUMN_SQL=`SELECT a.attname,a.atttypmod AS typmod,t.typname,n.nspname AS typeschema
 FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_type t ON t.oid=a.atttypid
 JOIN pg_catalog.pg_namespace n ON n.oid=t.typnamespace
 WHERE a.attrelid=$1 AND a.attnum>0 AND NOT a.attisdropped AND a.attname=ANY($2::text[])`;
async function closeClient(client){
 try{
  let timer;
  try{await Promise.race([Promise.resolve(client.end()),new Promise(resolve=>{timer=setTimeout(resolve,2000);timer.unref?.();})]);}
  finally{clearTimeout(timer);}
 }catch{}
 finally{try{client.connection?.stream?.destroy();}catch{}}
}
const realFactory=cfg=>new (require('pg').Client)(cfg);
export function createTrial({clientFactory=realFactory,env=process.env}={}){
 return async function trial({projectRoot,writeTool,draft,policy}={}){
  if(writeTool!=='db_write_script')return block('unsupported-draft-kind');
  try{createTools({projectRoot}).find(t=>t.name==='db_validate_script').handler({path:draft?.path,content:draft?.content});}
  catch{return block('invalid-draft');}
  const prepared=compile(draft,policy,env);
  if(prepared.reason)return block(prepared.reason);
  if(clientFactory===realFactory){try{require.resolve('pg');}catch{return block('postgres-driver-unavailable');}}
  let client,transaction=false,timer,expired=false;
  try{
   client=clientFactory(prepared.config);
   client.on?.('error',()=>{});
   // Bound the total operation, including connection and metadata inspection.
   const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>{expired=true;try{client.connection?.stream?.destroy();}catch{}reject(Error('trial deadline'));},prepared.timeoutMs);});
   const query=(...args)=>{if(expired)throw Error('trial deadline');return Promise.race([client.query(...args),deadline]);};
   await Promise.race([client.connect(),deadline]);
   await query('BEGIN READ ONLY');
   transaction=true;
   // Enforced on server, in addition to driver and connection timeouts.
   await query('SET LOCAL search_path TO pg_catalog');
   await query('SET LOCAL statement_timeout TO '+prepared.timeoutMs);
   await query('SET LOCAL lock_timeout TO '+Math.min(prepared.timeoutMs,2000));
   const session=await query(SESSION_SQL);
   const s=session.rows?.[0];
   if(session.rows?.length!==1||s?.db!==prepared.config.database||s?.usr!==prepared.config.user||s?.tx_readonly!=='on'||s?.restricted!==true)return block('session-not-readonly-restricted');
   const relation=await query(TABLE_SQL,[prepared.schema,prepared.table]);
   const t=relation.rows?.[0];
   if(relation.rows?.length!==1||t?.relkind!=='r'||!['p','u'].includes(t?.relpersistence)||t?.relrowsecurity!==false||t?.independent!==true)return block('relation-not-approved-plain-table');
   // Resolve the same target and hold a read lock so DDL cannot change it between metadata validation and SELECT.
   // Identifiers are restricted to simple ASCII identifiers by the grammar and explicitly quoted.
   const qualified='"'+prepared.schema+'"."'+prepared.table+'"';
   await query('LOCK TABLE '+qualified+' IN ACCESS SHARE MODE');
   const locked=await query(TABLE_SQL,[prepared.schema,prepared.table]);
   const after=locked.rows?.[0];
   if(locked.rows?.length!==1||String(after?.oid)!==String(t.oid)||after?.relkind!=='r'||after?.relrowsecurity!==false||
      after?.independent!==true||!['p','u'].includes(after?.relpersistence))return block('relation-changed');
   const cols=await query(COLUMN_SQL,[t.oid,prepared.columns]);
   if(cols.rows?.length!==prepared.columns.length||!prepared.columns.every(c=>cols.rows.some(v=>v.attname===c&&boundedBuiltinColumn(v))))return block('nonbuiltin-or-missing-column');
   // Driver never returns raw query data to a caller. Row count is the only assertion.
   const result=await query({text:prepared.query,rowMode:'array'});
   const returned=result.rows?.length;
   if(!Number.isInteger(returned)||returned>prepared.limit||result.rowCount!==returned)return fail('invalid-row-count');
   const passed=returned===prepared.expectedRows;
   return safeSummary(passed?'PASS':'FAIL',passed?'expected-row-count-met':'expected-row-count-mismatch',
    {connected:true,executed:true,assertion:'returned-row-count',expectedRows:prepared.expectedRows,returnedRows:returned},clientFactory===realFactory?'live-readonly':'synthetic-test');
  }catch{return fail('connection-or-readonly-query-failed');}
  finally{
   clearTimeout(timer);
   if(client){if(transaction&&!expired){try{await Promise.race([client.query('ROLLBACK'),new Promise(resolve=>{const t=setTimeout(resolve,2000);t.unref?.();})]);}catch{}}await closeClient(client);}
  }
 };
}
export const trial=createTrial();
