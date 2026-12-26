export class AssertionFailure extends Error {}
// A reviewed precondition was not satisfied; the business assertion was not executed.
export class PreconditionUnavailable extends Error {}
export class Cancelled extends Error {}
export class Timeout extends Error {}
export function check(signal:AbortSignal,deadline=Infinity){
  if(signal.aborted)throw new Cancelled('Run cancelled');
  if(Date.now()>deadline)throw new Timeout('Step deadline exceeded');
}
export async function delay(ms:number,signal:AbortSignal){
  check(signal);
  await new Promise<void>((resolve,reject)=>{
    const abort=()=>{clearTimeout(timer);reject(new Cancelled('Run cancelled'));};
    const timer=setTimeout(()=>{signal.removeEventListener('abort',abort);resolve();},ms);
    signal.addEventListener('abort',abort,{once:true});
  });
}
