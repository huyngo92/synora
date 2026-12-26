import {Cancelled} from './errors';
export class DebugGate {
  private resume?:()=>void;
  private paused?:{id:string;command:string};
  constructor(private enabled:boolean){}
  state(){return {paused:this.paused??null,enabled:this.enabled};}
  next(){this.resume?.();}
  continue(){this.enabled=false;this.resume?.();}
  async before(id:string,command:string,signal:AbortSignal){
    if(!this.enabled)return;
    if(signal.aborted)throw new Cancelled('Run cancelled');
    this.paused={id,command};
    try{await new Promise<void>((resolve,reject)=>{
      const onAbort=()=>{signal.removeEventListener('abort',onAbort);reject(new Cancelled('Run cancelled'));};
      this.resume=()=>{signal.removeEventListener('abort',onAbort);resolve();};
      signal.addEventListener('abort',onAbort,{once:true});
    });}finally{this.paused=undefined;this.resume=undefined;}
  }
}
