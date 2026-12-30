import { z } from 'zod/v3';
import {manualTraceSchema,manualPlanSchema} from './manual';
const name = z.string().min(1).max(200);
const ms = z.number().int().positive().max(120000);
const flowTimeoutMs = z.number().int().positive().max(300000);
export const platform = z.enum(['android', 'ios']);
export const selector = z.union([
  z.object({ref:name}).strict(), z.object({id:name}).strict(),
  z.object({accessibilityId:name}).strict(), z.object({text:name}).strict(),
  z.object({xpath:name}).strict(), z.object({androidUiAutomator:name}).strict(),
  z.object({iosPredicate:name}).strict(), z.object({iosClassChain:name}).strict(),
  // Legacy templates use typed markers rather than raw interpolation into XPath.
  z.object({legacy:z.string().min(1).max(2048).refine(v=>!v.includes('${'), 'Use typed legacy argument markers')}).strict(),
  z.object({reactNative:name}).strict(),
  z.object({point:z.object({x:z.number().min(0).max(100),y:z.number().min(0).max(100)}).strict()}).strict()
]);
export const vars = z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string().max(4096));
const empty = z.union([z.null(), z.object({}).strict()]);
const command = <K extends string, T extends z.ZodTypeAny>(key:K, value:T) => z.object({[key]:value} as {[P in K]:T}).strict();
export const step = z.union([
  command('launchApp', z.union([empty,z.object({clearState:z.literal(false).optional()}).strict()])),
  command('stopApp',empty), command('back',empty), command('hideKeyboard',empty),
  command('tapOn',selector),
  command('inputText',z.union([z.string().max(4096),z.object({text:z.string().max(4096),target:selector.optional(),sensitive:z.boolean().default(true)}).strict()])),
  command('clearText',selector),
  command('swipe',z.object({direction:z.enum(['up','down','left','right']),durationMs:ms.optional()}).strict()),
  command('scrollUntilVisible',z.object({target:selector,direction:z.enum(['up','down']),maxSwipes:z.number().int().min(1).max(20).default(6)}).strict()),
  command('assertVisible',selector), command('assertNotVisible',selector),
  command('assertText',z.object({target:selector,text:z.string().max(4096)}).strict()),
  command('waitFor',z.object({target:selector,state:z.enum(['visible','hidden']).default('visible'),timeoutMs:ms.optional()}).strict()),
  command('runFlow',z.object({file:name,data:vars.optional()}).strict()),
  command('runScript',z.object({name:name,params:vars.default({}),sensitive:z.boolean().default(true)}).strict()),
  command('takeScreenshot',z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/))
]);
export const header = z.object({
  version:z.literal(1),id:name,name:name,appId:name.optional(),tags:z.array(name).default([]),data:vars.optional(),manual:manualTraceSchema.optional(),
  config:z.object({timeoutMs:flowTimeoutMs.optional(),platforms:z.array(platform).min(1).optional(),onFailure:z.enum(['none','screenshot']).optional(),masterFixtureInput:z.boolean().optional(),caseEvidenceScreenRefs:z.array(z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,159}$/)).min(1).max(8).optional()}).strict().optional()
}).strict();
export const flowSchema = z.object({header,steps:z.array(step).min(1).max(500)}).strict();
export const selectionId=z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/);
export const datasetsSchema=z.object({version:z.literal(1),environments:z.record(selectionId,z.record(selectionId,z.object({values:vars}).strict()))}).strict();
export const environmentDatasetsSchema=z.object({version:z.literal(1),environment:selectionId,datasets:z.record(selectionId,z.object({values:vars}).strict())}).strict();
export const suiteCaseId=z.string().min(1).max(200).regex(/^[A-Za-z0-9_.:/-]+$/);
export const selectedSuiteCaseIds=z.array(suiteCaseId).min(1).max(1000).refine(v=>new Set(v).size===v.length,"Duplicate selected suite case");
export const suiteAccountSchema=z.object({role:z.string().regex(/^[A-Z][A-Z0-9_-]{0,31}$/),core:selectionId,defaultUser:selectionId.optional()}).strict();
export const selectedUserId=z.string().regex(/^user-[a-f0-9]{32}$/);
export const suiteOwnerName=z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_.@-]{0,79}$/);
export const suiteOwnerList=z.array(suiteOwnerName).max(30).refine(v=>new Set(v.map(s=>s.toLowerCase())).size===v.length,'Duplicate suite owner');
export const suiteOwners=(owner:string|string[]|undefined):string[]=>typeof owner==='string'?[owner]:owner??[];
export const suiteSchema = z.object({
  version:z.literal(1), name, active:z.boolean().default(true), archived:z.boolean().optional(), owner:z.union([suiteOwnerName,suiteOwnerList]).optional(), tags:z.array(name).default([]),manualPlan:manualPlanSchema.optional(),
  config:z.object({account:suiteAccountSchema.optional(),environment:selectionId.optional(),dataset:selectionId.optional(),datasets:z.array(selectionId).min(1).optional(),failFast:z.boolean().default(false),devices:z.array(name).min(1),maxParallel:z.number().int().min(1).max(8).default(1)}).strict(),
  groups:z.array(z.object({name,flows:z.array(z.object({file:name,dataset:selectionId.optional(),data:vars.optional(),id:suiteCaseId.optional(),manualType:z.string().min(1).max(80).optional(),enabled:z.boolean().optional(),disabledReason:z.string().min(1).max(1000).optional()}).strict()).min(1)}).strict()).min(1),
  lifecycle:z.object({setup:z.object({file:name}).strict(),teardown:z.object({file:name}).strict(),authProfile:selectionId.optional()}).strict().optional()
}).strict();
export const catalogSchema = z.object({version:z.literal(1),selectors:z.record(name,z.object({
  common:selector.optional(),android:selector.optional(),ios:selector.optional()
}).strict())}).strict();
export const profileSchema = z.object({
  platform,udid:name,appId:name,appiumUrl:z.string().url().default('http://127.0.0.1:4723'),
  app:name.optional(),appActivity:name.optional(),deviceName:name.optional(),platformVersion:name.optional(),systemPort:z.number().int().min(1024).max(65535).optional(),
  xcodeOrgId:z.string().regex(/^[A-Z0-9]{10}$/).optional(),xcodeSigningId:z.enum(['Apple Development','iPhone Developer']).optional(),
  allowProvisioningDeviceRegistration:z.boolean().default(false),
  updatedWDABundleId:z.string().regex(/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/).optional(),
  wdaLocalPort:z.number().int().min(1024).max(65535).optional(),mjpegServerPort:z.number().int().min(1024).max(65535).optional(),
  noReset:z.boolean().default(true),allowEvidence:z.boolean().default(false),allowCaseRecording:z.boolean().optional(),allowLiveView:z.boolean().default(false),allowVysor:z.boolean().optional(),allowVysorSyntheticIframe:z.boolean().optional(),allowAiEvidence:z.boolean().default(false),allowAiAutomation:z.boolean().default(false)
}).strict();
export const profilesSchema = z.object({version:z.literal(1),devices:z.record(name,profileSchema)}).strict();
export const environmentsSchema=z.object({version:z.literal(1),environments:z.record(name,vars)}).strict();
export type Selector=z.infer<typeof selector>;
export type Step=z.infer<typeof step>;
export type Header=z.infer<typeof header>;
export type Flow=z.infer<typeof flowSchema>;
export type Suite=z.infer<typeof suiteSchema>;
export type Profile=z.infer<typeof profileSchema>;
export type Platform=z.infer<typeof platform>;
export type Vars=z.infer<typeof vars>;
export type Catalog=z.infer<typeof catalogSchema>['selectors'];
