// History ownership is metadata-only. Never inspect media or raw action/event logs.
import fs from "node:fs";
import path from "node:path";
import {createHash} from "node:crypto";
import {RESULTS} from "../paths";
import type {Summary} from "./report";
export const reportUuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const terminal=new Set(["passed","failed","error","cancelled"]);
const allureVerdicts=new Set(["passed","failed","broken","skipped"]);
const matrixOnly=new Set(["Matrix planned","Matrix completed","Matrix not run","Matrix position"]);
type Params=Array<{name:string;value:string;excluded?:boolean}>;
type ResultFingerprint={key:string;matrix:boolean;start:number;stop:number;flow:string;device:string;group?:string;status:string};
const cache=new Map<string,{mtime:number;fingerprints:ResultFingerprint[]}>();
function fingerprint(item:any):ResultFingerprint|undefined {
  // Both exports were made from the same actual case summary. Match only exact
  // timestamps, stable testcase identity, scalar params and every step verdict/time.
  // Do not use time proximity, name similarity, group alone, UUID guesses or media.
  if(typeof item?.testCaseId!=="string"||!/^[a-f0-9]{64}$/.test(item.testCaseId)||typeof item.fullName!=="string"||typeof item.name!=="string"||!allureVerdicts.has(item.status)||!Number.isFinite(item.start)||!Number.isFinite(item.stop)||item.start<=0||item.stop<item.start||!Array.isArray(item.parameters)||!Array.isArray(item.steps))return;
  const params=item.parameters as Params;
  if(params.some(p=>!p||typeof p.name!=="string"||typeof p.value!=="string")||new Set(params.map(p=>p.name)).size!==params.length)return;
  const get=(name:string)=>params.find(p=>p.name===name)?.value;
  const flow=get("Flow ID"),device=get("Device profile"),group=get("Scenario group"),position=get("Matrix position");
  if(!flow||!device||!group)return;
  if(position!==undefined&&!/^[1-9][0-9]*$/.test(position))return;
  const stepMetadata=item.steps.map((s:any)=>[s?.name,s?.status,s?.stage,s?.start,s?.stop,s?.parameters,s?.statusDetails]);
  if(item.steps.some((s:any)=>!s||typeof s.name!=="string"||!allureVerdicts.has(s.status)||!Number.isFinite(s.start)||!Number.isFinite(s.stop)))return;
  const exact=[item.testCaseId,item.fullName,item.name,item.status,item.start,item.stop,params.filter(p=>!matrixOnly.has(p.name)),stepMetadata];
  return {key:createHash("sha256").update(JSON.stringify(exact)).digest("hex"),matrix:position!==undefined,start:item.start,stop:item.stop,flow,device,group,status:item.status};
}
function legacyFingerprints(id:string):ResultFingerprint[]{
  if(!reportUuid.test(id))return [];
  try{
    const run=path.join(RESULTS,id),dir=path.join(run,"allure-results");
    if(!fs.lstatSync(RESULTS).isDirectory()||!fs.lstatSync(run).isDirectory())return [];
    const stat=fs.lstatSync(dir);if(!stat.isDirectory())return [];
    const old=cache.get(id);if(old?.mtime===stat.mtimeMs)return old.fingerprints;
    const fingerprints:ResultFingerprint[]=[];
    for(const name of fs.readdirSync(dir)){
      if(!name.endsWith("-result.json")||!reportUuid.test(name.slice(0,-12)))continue;
      const filename=path.join(dir,name),file=fs.lstatSync(filename);
      if(!file.isFile()||file.nlink!==1||file.size>2_000_000)continue;
      try{const item=JSON.parse(fs.readFileSync(filename,"utf8"));if(item.uuid+"-result.json"!==name)continue;const fp=fingerprint(item);if(fp)fingerprints.push(fp);}catch{/* Corrupt/older metadata is never a reason to hide history. */}
    }
    cache.set(id,{mtime:stat.mtimeMs,fingerprints});if(cache.size>1024)cache.delete(cache.keys().next().value!);
    return fingerprints;
  }catch{return [];}
}
/** Allowlisted scope from the execution-time selection, never current suite lookup or credentials. */
export function historyScope(value:unknown){
  if(!value||typeof value!=="object")return undefined;
  const item=value as Record<string,unknown>;
  const devices=Array.isArray(item.devices)?item.devices.filter((d):d is string=>typeof d==="string"&&/^[A-Za-z0-9_.-]{1,200}$/.test(d)).slice(0,64):[];
  const selectedUser=typeof item.selectedUser==="string"&&/^user-[a-f0-9]{32}$/.test(item.selectedUser)?item.selectedUser:undefined;
  const role=typeof item.role==="string"&&/^[A-Z][A-Z0-9_-]{0,31}$/.test(item.role)?item.role:undefined;
  const core=typeof item.core==="string"&&/^[a-zA-Z0-9_-]{1,64}$/.test(item.core)?item.core:undefined;
  return {devices,selectedUser,role,core};
}
export interface HistoryCandidate {id:string;summary:Summary}
/** One-to-one match of the exact same persisted Allure result metadata. Ambiguous or orphan records stay visible. */
export function suiteOwnership(saved:HistoryCandidate[],activeSuiteIds:ReadonlySet<string>){
  const owners=new Map<string,string>(),parents=new Set([...activeSuiteIds,...saved.filter(x=>x.summary.flowId==="suite").map(x=>x.id)]);
  const candidatesById=new Map(saved.map(x=>[x.id,x]));
  const parentByKey=new Map<string,string[]>(),childByKey=new Map<string,string[]>();
  for(const {id,summary} of saved){
    if(summary.runId!==id||!terminal.has(summary.status))continue;
    if(summary.flowId==="suite"){
      // Current generation has explicit ownership. Only legacy parent exports need matching.
      for(const child of Array.isArray(summary.suiteChildren)?summary.suiteChildren:[])if(child&&child.completed&&reportUuid.test(child.runId)&&child.runId!==id){const actual=candidatesById.get(child.runId);if(actual&&actual.summary.suiteRunId===id&&actual.summary.flowId!=="suite")owners.set(child.runId,id);}
      if(summary.suiteChildren!==undefined)continue;
      for(const value of legacyFingerprints(id))if(value.matrix){const entries=parentByKey.get(value.key)??[];entries.push(id);parentByKey.set(value.key,entries);}
    }else if(summary.suiteRunId!==undefined){
      if(reportUuid.test(summary.suiteRunId)&&summary.suiteRunId!==id&&parents.has(summary.suiteRunId))owners.set(id,summary.suiteRunId);
    }else if(typeof summary.group==="string"&&summary.group){
      const fps=legacyFingerprints(id);if(fps.length!==1)continue;const value=fps[0];
      const status=summary.status==="error"?"broken":summary.status==="cancelled"?"skipped":summary.status;
      if(value.matrix||value.start!==Date.parse(summary.startedAt)||value.stop!==Date.parse(summary.endedAt??"")||value.flow!==summary.flowId||value.device!==summary.device||value.group!==summary.group||value.status!==status)continue;
      const entries=childByKey.get(value.key)??[];entries.push(id);childByKey.set(value.key,entries);
    }
  }
  for(const [key,children] of childByKey){const suites=parentByKey.get(key);if(children.length===1&&suites?.length===1)owners.set(children[0],suites[0]);}
  return owners;
}
