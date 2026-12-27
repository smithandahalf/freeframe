import type { Anchor } from './cast-source'
import type { Decision } from './recognition'
import type { Job, Labels, Report } from './character-lab'
import { validate } from './character-lab'

export type Ticket = {id:string; channel:string; started:number}
type Envelope = {iv:Uint8Array<ArrayBuffer>; data:ArrayBuffer}
type Archive = {key:CryptoKey; report:Envelope; savedAt:number}
export type Cut = Pick<Job,'project'|'asset'|'version'>

export function cutKey(user:string,cut:Cut) {
  return JSON.stringify([user,cut.project,cut.asset,cut.version])
}

// Keep names separate so typing never rewrites a feature-length report.
function access<T>(fn:(store:IDBObjectStore)=>IDBRequest<T>,write=false):Promise<T> {
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open('ff-character-results',1)
    request.onupgradeneeded=()=>request.result.createObjectStore('cuts')
    request.onerror=()=>reject(request.error)
    request.onblocked=()=>reject(Error('Storage unavailable'))
    request.onsuccess=()=>{
      const db=request.result
      try{
        const tx=db.transaction('cuts',write?'readwrite':'readonly')
        const result=fn(tx.objectStore('cuts'))
        tx.oncomplete=()=>resolve(result.result)
        tx.onabort=()=>reject(tx.error)
      }catch(e){reject(e)}
      finally{db.close()}
    }
  })
}
async function seal(key:CryptoKey,id:string,value:unknown):Promise<Envelope>{
  const iv=crypto.getRandomValues(new Uint8Array(12))
  const data=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:new TextEncoder().encode(id)},key,
    new TextEncoder().encode(JSON.stringify(value)))
  return {iv,data}
}
async function read(key:CryptoKey,id:string,box:Envelope){
  const bytes=await crypto.subtle.decrypt({name:'AES-GCM',iv:box.iv,additionalData:new TextEncoder().encode(id)},key,box.data)
  return JSON.parse(new TextDecoder().decode(bytes))
}
export function pendingScan(id:string):Promise<Ticket|undefined>{
  return access(store=>store.get('pending:'+id))
}
export function rememberScan(id:string,ticket:Ticket){
  return access(store=>store.add(ticket,'pending:'+id),true)
}
export function forgetScan(id:string){
  return access(store=>store.delete('pending:'+id),true)
}
export async function archiveReport(id:string,report:Report){
  const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt'])
  const entry:Archive={key,report:await seal(key,id,report),savedAt:Date.now()}
  await access(store=>{
    store.delete('source:'+id)
    store.delete('feedback:'+id)
    store.delete('names:'+id)
    store.delete('pending:'+id)
    store.put(entry.savedAt,'stamp:'+id)
    return store.put(entry,id)
  },true)
  return {key,savedAt:entry.savedAt}
}
export async function restoreReport(id:string,cut:Cut){
  await writes
  const entry:Archive|undefined=await access(store=>store.get(id))
  if(!entry)return
  const report:Report=await read(entry.key,id,entry.report)
  validate(report,{...cut,spans:report.job.spans})
  const names:Envelope|undefined=await access(store=>store.get('names:'+id))
  const labels:Labels=names?await read(entry.key,'names:'+id,names):{}
  await access(store=>{
    const req=store.get('stamp:'+id)
    req.onsuccess=()=>{if(req.result===undefined)store.put(entry.savedAt,'stamp:'+id)}
    return req
  },true)
  return {key:entry.key,savedAt:entry.savedAt,report,labels}
}
let writes=Promise.resolve()
export function saveNames(id:string,key:CryptoKey,labels:Labels){
  const write=writes.then(async()=>{
    const box=await seal(key,'names:'+id,labels)
    await access(store=>store.put(box,'names:'+id),true)
  })
  writes=write.catch(()=>{})
  return write
}
export async function forgetReport(id:string){
  await writes
  await access(store=>{
    store.delete('source:'+id)
    store.delete('feedback:'+id)
    store.delete('names:'+id)
    store.delete('stamp:'+id)
    return store.delete(id)
  },true)
}

export type CastLink = {kind:'face'|'voice'; id:string; name:string; paused?:boolean}
export async function projectCast(user:string,project:string,links?:CastLink[]):Promise<CastLink[]> {
  const id='cast:'+JSON.stringify([user,project])
  if(links){
    if(!links.length)await access(store=>store.delete(id),true)
    else {
      const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt'])
      const report=await seal(key,id,links)
      await access(store=>store.put({key,report},id),true)
    }
    return links
  }
  const entry:Archive|undefined=await access(store=>store.get(id))
  return entry?read(entry.key,id,entry.report):[]
}

export async function recognitionHistory(id:string,archive:{key:CryptoKey;savedAt:number},next?:Decision[]):Promise<Decision[]>{
  const slot='feedback:'+id
  const identity=slot+':'+archive.savedAt
  if(!next){
    const box:Envelope|undefined=await access(store=>store.get(slot))
    return box?read(archive.key,identity,box):[]
  }
  const box=await seal(archive.key,identity,next)
  await access(store=>{
    const request=store.get(id)
    request.onsuccess=()=>{
      if(request.result?.savedAt!==archive.savedAt)store.transaction.abort()
      else store.put(box,slot)
    }
    return request
  },true)
  return next
}

// A small generation stamp avoids reading and decrypting the entire scan
// on every tool switch. Labels are still refreshed across windows.
export async function warmLabels(id:string,archive:{key:CryptoKey;savedAt:number}):Promise<Labels|undefined>{
  await writes
  const stamp=await access(store=>store.get('stamp:'+id))
  if(stamp!==archive.savedAt)return
  const box=await access(store=>store.get('names:'+id))
  return box?read(archive.key,'names:'+id,box):{}
}
export async function saveSources(id:string,archive:{key:CryptoKey;savedAt:number},rows:Anchor[]){
  const slot='source:'+id
  const report=await seal(archive.key,slot,rows)
  await access(store=>{
    const req=store.get('stamp:'+id)
    req.onsuccess=()=>{
      if(req.result===archive.savedAt)store.put({...archive,report},slot)
    }
    return req
  },true)
}
export async function previousSources(owner:string,project:string,version:string):Promise<Anchor[]>{
  const prefix='source:'+JSON.stringify([owner,project]).slice(0,-1)+','
  const keys=await access(store=>store.getAllKeys(IDBKeyRange.bound(prefix,prefix+'\uffff')))
  const rows:Anchor[]=[]
  for(const key of keys){
    if(typeof key!=='string'||JSON.parse(key.slice(7))[3]===version)continue
    const entry:Archive|undefined=await access(store=>store.get(key))
    if(entry)rows.push(...await read(entry.key,key,entry.report))
  }
  return rows
}
