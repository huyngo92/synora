import {createHash} from 'node:crypto';
/** Offline plan metadata. Never executes a provider or saves a file. */
const names={
 api:['api_validate_request',a=>a.request],
 web:['web_validate_flow',a=>({name:a.name,steps:a.steps})],
 db:['db_validate_script',a=>({path:a.path,content:a.content})],
 mobile:['mobile_validate_yaml',a=>({file:a.file,yaml:a.yaml})],
 master:['master_validate_workflow',a=>({text:a.text})]
};
export function planProvider(engine,definitions){
 const entry=names[engine];
 if(!entry)throw Error('Unknown plan provider');
 const validator=definitions.find(x=>x.name===entry[0]);
 if(!validator)throw Error('Plan provider unavailable');
 return async draft=>{
  const encoded=JSON.stringify(draft);
  if(Buffer.byteLength(encoded)>128*1024)return {valid:false,reason:'DRAFT_LIMIT',execution:'not-run',saved:false};
  const draftSha256=createHash('sha256').update(encoded).digest('hex');
  const info=await validator.handler(entry[1](draft));
  const valid=!!info&&info.valid!==false;
  const counts={};
  for(const [k,v] of Object.entries(info??{}))if(/(?:count|steps|cases|devices|assertions)$/i.test(k)&&Number.isInteger(v)&&v>=0)counts[k]=v;
  const readIntent=engine==='api'&&['GET','HEAD'].includes(draft.request?.method);
  return {valid,draftSha256,engine,counts,execution:'not-run',saved:false,
    potentialDataMutation:true,operationIntent:readIntent?'read-intent-unverified':'unclassified',overwriteRequested:draft.overwrite===true,
    note:'Static plan only; no target connectivity, test verdict or write proof.'};
 };
}
