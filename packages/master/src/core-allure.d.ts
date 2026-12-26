declare module '@synora-test/core/allure' {
export type AllureStatus='passed'|'failed'|'broken'|'skipped';
export interface AllureEvidenceEntry {step?:number;status?:AllureStatus;atMs?:number;durationMs?:number;operation?:string;expected?:string|number|boolean;actual?:string|number|boolean;count?:number;code?:number;category?:string}
export interface AllureAttachment {kind:'execution-log'|'evidence';entries:AllureEvidenceEntry[]}
export interface AllureEnvironment {label?:string;runner?:string;platform?:string;node?:string;datasetId?:string}
export interface AllureStep {name:string;status:AllureStatus;durationMs?:number;startMs?:number;description?:string;parameters?:{name:string;value:string}[];attachments?:AllureAttachment[];failureCategory?:'assertion'|'execution'|'configuration'|'timeout'|'cancelled'|'unavailable'}
export interface AllureCase extends AllureStep {id?:string;suite?:string;group?:string;steps?:AllureStep[]}
export function writeAllure(reportRoot:string,runId:string,tool:'api'|'db'|'web'|'master',cases:AllureCase[],environment?:AllureEnvironment):boolean;
export function allureReady(reportRoot:string,runId:string):boolean;
export function generateAllure(reportRoot:string,runId:string,force?:boolean):Promise<string>;
export function removeAllure(reportRoot:string,runId:string):void;

export function reviewedTitle(value:unknown):string|undefined;
}
