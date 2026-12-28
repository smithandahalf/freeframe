import {api} from './api'

// The preview service has two FFmpeg slots shared by cards and Find face.
// Wait locally, so time spent behind other cards never consumes the NAS timeout.
type Job={
  key:string
  signals:Set<AbortSignal>
  promise:Promise<string>
  resolve:(url:string)=>void
  reject:(reason:unknown)=>void
  request:()=>Promise<{url:string}>
  retries:number
}
const jobs=new Map<string,Job>()
const queue:Job[]=[]
let active=0

function pump(){
  while(active<2&&queue.length){
    const job=queue.shift()!
    if(!Array.from(job.signals).some(signal=>!signal.aborted)){
      jobs.delete(job.key)
      job.reject(new DOMException('Frame no longer needed','AbortError'))
      continue
    }
    active++
    void extract(job)
  }
}

async function extract(job:Job){
  try{
    const result=await job.request()
    if(!result?.url)throw Error('Missing frame')
    jobs.delete(job.key)
    job.resolve(result.url)
  }catch(error){
    const status=(error as {status?:number})?.status
    if(job.retries<2&&(!status||[408,429,502,503,504].includes(status))){
      const delay=job.retries++===0?600:1800
      setTimeout(()=>{queue.push(job);pump()},delay)
    }else{
      jobs.delete(job.key)
      job.reject(error)
    }
  }finally{
    active--
    pump()
  }
}

export function castFrame(asset:string,version:string,target:number,signal:AbortSignal){
  const key=JSON.stringify([asset,version,target])
  const existing=jobs.get(key)
  if(existing){
    existing.signals.add(signal)
    return existing.promise
  }
  let resolve!:(url:string)=>void,reject!:(reason:unknown)=>void
  const promise=new Promise<string>((ok,fail)=>{resolve=ok;reject=fail})
  const request=()=>api.post<{url:string}>('/workspace-characters',{asset,version,target},
    {headers:{'x-character-frame':'1'},signal:AbortSignal.timeout(35000)})
  const job={key,signals:new Set([signal]),resolve,reject,request,retries:0,promise}
  jobs.set(key,job)
  queue.push(job)
  pump()
  return promise
}
