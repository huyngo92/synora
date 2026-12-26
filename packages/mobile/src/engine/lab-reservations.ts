import {Profile} from '../schema/model';
import {matrixResources} from '../session/lease';
export type LabClaim={id:string;kind:'run'|'record'|'viewer';devices:string[];keys:string[];servers:Map<number,string>;slots:number};
export const labCapacity=4;
/** Shared endpoint can host concurrent sessions; a driver-forward port cannot
 * overlap another driver's port or any listener. Different origin/base path on
 * one listener is also a conflict. */
export function claimsConflict(a:LabClaim,b:LabClaim):boolean{
  if(a.keys.some(k=>b.keys.includes(k)))return true;
  for(const [port,key] of a.servers)if(b.keys.includes('port:'+port)||b.servers.has(port)&&b.servers.get(port)!==key)return true;
  for(const port of b.servers.keys())if(a.keys.includes('port:'+port))return true;
  return false;
}
/** Process-level scheduling; disk leases remain the cross-process device/port authority. */
export class LabReservations {
  private claims=new Map<string,LabClaim>();
  constructor(readonly capacity=labCapacity){}
  plan(id:string,kind:LabClaim['kind'],devices:Map<string,Profile>,slots=1):LabClaim{
    const {keys,servers}=matrixResources([...devices.values()]);
    return {id,kind,devices:[...devices.keys()],keys,servers,slots:Math.min(this.capacity,Math.max(1,slots))};
  }
  resourcesAvailable(claim:LabClaim){return ![...this.claims.values()].some(c=>claimsConflict(c,claim));}
  fits(claim:LabClaim){return this.used+claim.slots<=this.capacity;}
  available(claim:LabClaim){return this.resourcesAvailable(claim)&&this.fits(claim);}
  claim(claim:LabClaim){
    if(this.claims.has(claim.id)||!this.available(claim))return false;
    this.claims.set(claim.id,claim);return true;
  }
  release(id:string){this.claims.delete(id);}
  owner(p:Profile){const probe=this.plan('probe','record',new Map([['probe',p]]));return [...this.claims.values()].find(c=>claimsConflict(c,probe));}
  get used(){return [...this.claims.values()].reduce((n,c)=>n+c.slots,0);}
}
