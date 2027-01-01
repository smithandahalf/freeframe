import {api} from './api'

import {currentSubject, watchSubject} from './upload-owner'
import {onSessionEnded} from './auth'

// Cards and Find face need the exact same frame. Retain only recent JPEGs
// in memory, never a signed URL or a persisted copy of the picture.
const recent = new Map<string, {url:string; until:number}>()
const budget = 8 * 1024 * 1024
let size = 0
let generation = 0
let watching = false
function clearFrames(){
  recent.clear()
  size = 0
  generation++
}
function remove(key:string){
  const entry = recent.get(key)
  if(entry) size -= entry.url.length
  recent.delete(key)
}
function remember(job:Job,url:string){
  if(!job.owner || job.owner!==currentSubject() || job.generation!==generation ||
      !url.startsWith('data:image/jpeg;base64,') || url.length>budget) return
  remove(job.key)
  recent.set(job.key,{url,until:Date.now()+120000})
  size += url.length
  while(size>budget || recent.size>48)remove(recent.keys().next().value!)
}

// The preview service has two FFmpeg slots shared by cards and Find face.
// Wait locally, so time spent behind other cards never consumes the NAS timeout.
type Job={
  key:string
  owner:string|null
  generation:number
  signals:Set<AbortSignal>
  promise:Promise<string>
  resolve:(url:string)=>void
  reject:(reason:unknown)=>void
  request:()=>Promise<{url:string}>
  nearby:boolean
  retries:number
}
const jobs=new Map<string,Job>()
const queue:Job[]=[]
let active=0

function stale(job:Job){
  return job.generation!==generation || job.owner!==currentSubject()
}

function pump(){
  while(active<2&&queue.length){
    // Only one speculative extraction. Leave a slot free for the current card.
    const index=queue.findIndex(item=>!item.nearby)
    if(index<0 && active>0)return
    const [job]=queue.splice(Math.max(0,index),1)
    if(stale(job)||!Array.from(job.signals).some(signal=>!signal.aborted)){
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
    if(stale(job))throw new DOMException('Account changed','AbortError')
    if(!result?.url)throw Error('Missing frame')
    jobs.delete(job.key)
    remember(job,result.url)
    job.resolve(result.url)
  }catch(error){
    const status=(error as {status?:number})?.status
    if(!stale(job)&&job.retries<2&&(!status||[408,429,502,503,504].includes(status))){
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

export function castFrame(asset:string,version:string,target:number,signal:AbortSignal,reload=false,nearby=false){
  if(signal.aborted)return Promise.reject(signal.reason)
  const owner=currentSubject()
  if(owner && !watching){
    watching=true
    watchSubject(clearFrames)
    onSessionEnded(clearFrames)
  }
  const key=JSON.stringify([generation,owner,asset,version,target])
  const hit=recent.get(key)
  if(hit){
    remove(key)
    if(!reload && hit.until>Date.now()){
      recent.set(key,hit)
      size+=hit.url.length
      return Promise.resolve(hit.url)
    }
  }
  const existing=jobs.get(key)
  if(existing){
    existing.signals.add(signal)
    if(!nearby&&existing.nearby){
      existing.nearby=false
      pump()
    }
    return existing.promise
  }
  let resolve!:(url:string)=>void,reject!:(reason:unknown)=>void
  const promise=new Promise<string>((ok,fail)=>{resolve=ok;reject=fail})
  const request=()=>api.post<{url:string}>('/workspace-characters',{asset,version,target},
    {headers:{'x-character-frame':'1'},signal:AbortSignal.timeout(35000)})
  const job={nearby,key,owner,generation,signals:new Set([signal]),resolve,reject,request,retries:0,promise}
  jobs.set(key,job)
  queue.push(job)
  pump()
  return promise
}

export function frameLoad(){
  return {active,waiting:jobs.size-active,cached:recent.size}
}
