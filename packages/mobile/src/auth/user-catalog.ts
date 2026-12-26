import type {Vars,Suite} from '../schema/model';
export type AccountDependencies={catalog?:unknown;dataset?:unknown};
export type AccountDiscovery={account?:never;users?:never};
export function discoverSuiteAccounts(suite:Suite,_deps:AccountDependencies):AccountDiscovery{if(suite.config.account)throw new Error('Project account catalogs are unsupported');return {};}
export function resolveSuiteAccount(_suite:Suite,_id:string|undefined,_data:unknown,_deps:AccountDependencies):{id:string;values:Vars;bindingFingerprint:string}{throw new Error('Project account catalogs are unsupported');}
