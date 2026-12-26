import {z} from 'zod/v3';
// Manual references contain reviewed requirements only, never resolved test data,
// account secrets, absolute file paths or customer identifiers. A workbook is a basename.
const workbook=z.string().max(255).regex(/^[\p{L}\p{N} _().-]+\.xlsx$/iu);
const sheet=z.string().min(1).max(31).regex(/^[\p{L}\p{N} _().-]+$/u);
const reviewedText=z.string().min(1).max(4000).refine(v=>!/(?:\$\{|file:\/\/|\/Users\/|\/home\/|[A-Za-z]:\\|[\w.+-]+@[\w.-]+\.[a-z]{2,}|\d{7,}|(?:password|passwd|secret|token|otp|pin|mật khẩu)\s*[:=]|(?:eyJ|ghp_|github_pat_|sk-)[A-Za-z0-9_-]{8,}|[\u0000-\u0008\u000b-\u001f\u007f])/i.test(v),'Use static reviewed requirements, not private paths, credentials or raw identifiers');
const caseNo=z.number().int().positive().max(1000000);
const row=z.number().int().positive().max(1048576);
const staticId=z.string().min(1).max(80).regex(/^[A-Za-z0-9_.\/-]+$/);
const stepId=z.string().max(64).regex(/^[1-9]\d*(?:\.[1-9]\d*)*$/);
export const manualMappingSchema=z.object({
  automationStep:stepId,
  manualSteps:z.array(z.number().int().positive().max(100)).max(100),
  comment:reviewedText,
  expected:reviewedText
}).strict();
export const manualTraceSchema=z.object({
  workbook,sheet,row,caseNo,sourceId:staticId.optional(),funcId:reviewedText.optional(),
  title:reviewedText,precondition:reviewedText,steps:z.array(reviewedText).min(1).max(100),
  expected:z.array(reviewedText).min(1).max(100),
  variant:z.object({scope:reviewedText,coverage:z.enum(['variant','partial','conditional']),limitations:z.array(reviewedText).min(1).max(20)}).strict(),
  mapping:z.array(manualMappingSchema).min(1).max(5000)
}).strict().superRefine((v,c)=>{
  const ids=new Set<string>();
  for(const [i,item] of v.mapping.entries()){
    if(ids.has(item.automationStep))c.addIssue({code:'custom',path:['mapping',i,'automationStep'],message:'Duplicate automation step mapping'});
    ids.add(item.automationStep);
    if(new Set(item.manualSteps).size!==item.manualSteps.length||item.manualSteps.some(n=>n>v.steps.length))c.addIssue({code:'custom',path:['mapping',i,'manualSteps'],message:'Invalid or duplicate manual step number'});
  }
});
export const manualPlanSchema=z.object({
  workbook,sheet,sourceCaseCount:z.number().int().positive().max(1000000),scope:reviewedText,
  excluded:z.array(z.object({caseNo,row,reason:reviewedText,manualType:reviewedText.optional()}).strict()).max(1000)
}).strict().superRefine((v,c)=>{
  if(new Set(v.excluded.map(x=>x.caseNo)).size!==v.excluded.length||new Set(v.excluded.map(x=>x.row)).size!==v.excluded.length)
    c.addIssue({code:'custom',path:['excluded'],message:'Duplicate excluded Manual testcase'});
});
export type ManualTrace=z.infer<typeof manualTraceSchema>;
export type ManualPlan=z.infer<typeof manualPlanSchema>;
export const manualAlias=(n:number)=>'TC'+String(n).padStart(2,'0');
export function validateManualMappings(manual:ManualTrace|undefined,expandedIds:string[]){
  if(!manual)return;
  const ids=new Set(expandedIds),mapped=new Set(manual.mapping.map(m=>m.automationStep));
  if(ids.size!==mapped.size||[...ids].some(id=>!mapped.has(id)))throw new Error('Manual trace mapping must reference every expanded automation step exactly once');
}
