import { workspaceService } from '@/lib/workspace-mode'
import { getAccessToken } from './auth'
import type { StudioConnection } from './studio-pairing'

export type Reference={kind:'face'|'voice';id:string}
export type LibraryStatus={revision:string;references:(Reference & {state:'confirmed'|'suspended'})[]}
export type Mutation='confirm'|'suspend'|'resume'|'forget'
type Update={action:Mutation;revision:string;references:Reference[]}
const encode=(value:string)=>new TextEncoder().encode(value)
const valid=(r:Reference)=>r&&(r.kind==='face'||r.kind==='voice')&&typeof r.id==='string'&&/^[0-9a-f]{32}$/.test(r.id)
const token=(s:string)=>typeof s==='string'&&/^[0-9a-f]{32}$/.test(s)
export class Unavailable extends Error {}
const errors:Record<string,string>={
  stale:'The library changed. Check the Mac again before saving.',
  unavailable:'Some samples are no longer available on this Mac.',
  capacity:'The Mac library is full.',
  invalidState:'These samples have changed. Check the Mac again.'
}

// Same paired channel and authenticated envelopes as scans, with a distinct
// relay action so an old preview cannot send a library packet to a scan worker.
export async function studioLibrary(connection:StudioConnection,project:string,update?:Update):Promise<LibraryStatus>{
  const {key,channel}=connection
  const id=Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,'0')).join('')
  const request=update?{project,action:update.action,revision:update.revision,
    references:update.references.map(({kind,id})=>({kind,id}))}:{project,action:'status'}
  if(!project||update&&(!token(update.revision)||update.references.length>4096||new Set(update.references.map(r=>r.kind+r.id)).size!==update.references.length||!update.references.length||!update.references.every(valid)))throw Error('Invalid library request.')
  const iv=crypto.getRandomValues(new Uint8Array(12))
  const packet=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:encode('request:'+id)},key,encode(JSON.stringify({library:request})))
  const post=(action:string,body?:Blob)=>fetch(workspaceService('/character-scan'),{
    method:'POST',body,signal:AbortSignal.timeout(12000),cache:'no-store',
    headers:{'x-channel':channel,'x-action':action,'x-scan':id,...(body?{Authorization:'Bearer '+getAccessToken()}:{})}
  })
  const start=await post('library-start',new Blob([iv,packet]))
  if(start.status===409)throw Error('Mac Studio is busy. Try again after the scan finishes.')
  if(!start.ok)throw Error('Could not reach the library. Check the preview version and sign-in.')
  try{
    const until=Date.now()+25000
    while(Date.now()<until){
      const reply=await post('poll')
      if(reply.status===200){
        const bytes=new Uint8Array(await reply.arrayBuffer())
        const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12),additionalData:encode('result:'+id)},key,bytes.slice(12))
        const data=JSON.parse(new TextDecoder().decode(plain))
        if(data.error==='unavailable')throw new Unavailable(errors.unavailable)
        if(data.error)throw Error(errors[data.error]||'Mac Studio declined the change.')
        if(!token(data.revision)||!Array.isArray(data.references)||data.references.length>4096||
          !data.references.every((r:LibraryStatus['references'][number])=>valid(r)&&['confirmed','suspended'].includes(r.state)))
          throw Error('Unexpected library response. Check the helper version.')
        return data
      }
      if(reply.status!==202||await reply.text()==='failed')break
      await new Promise(resolve=>setTimeout(resolve,650))
    }
    throw Error('No library response. Check the updated Character Lab helper is running and paired.')
  }finally{await post('clear').catch(()=>{})}
}

export const refKey=(r:Reference)=>r.kind+r.id

// An expired sample rejects the entire batch. Only split an explicit, atomic
// rejection. A network failure may mean a write succeeded, so never replay it.
export async function enroll(status:LibraryStatus,refs:Reference[],send:(u:Update)=>Promise<LibraryStatus>){
  let current=status,missing=0,attempts=0
  async function save(rows:Reference[]){
    if(!rows.length)return
    if(++attempts>40)throw Error('Several samples were unavailable. Check the Mac and save one character at a time.')
    try{
      current=await send({revision:current.revision,action:'confirm',references:rows})
    }catch(error){
      if(!(error instanceof Unavailable))throw error
      if(rows.length===1){missing++;return}
      const mid=Math.floor(rows.length/2)
      await save(rows.slice(0,mid))
      await save(rows.slice(mid))
    }
  }
  const known=new Set(status.references.map(refKey))
  const pending=refs.filter(r=>!known.has(refKey(r)))
  if(pending.length+known.size>4096)throw Error('Not enough room. Choose fewer references.')
  await save(pending)
  return {current,missing}
}

// Delivery belongs to the NAS after the encrypted packet is accepted. Poll
// once per refresh, without keeping the Review window or a scan job alive.
export async function queueEnrollment(connection:StudioConnection,owner:string,project:string,generation:number,refs:Reference[]){
  if(refs.length>4096)throw Error('Mac library capacity exceeded.')
  const {channel,key}=connection
  const id=Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,'0')).join('')
  const library={project,generation,action:'enroll',references:refs.map(({kind,id})=>({kind,id}))}
  const iv=crypto.getRandomValues(new Uint8Array(12))
  const packet=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:encode('request:'+id)},key,encode(JSON.stringify({library})))
  const endpoint=workspaceService('/character-scan')
  const start=await fetch(endpoint,{method:'POST',body:new Blob([iv,packet]),signal:AbortSignal.timeout(15000),
    headers:{'x-action':'library-enroll','x-channel':channel,'x-scan':id,'x-generation':String(generation),
      'x-project':project,'x-owner':owner,Authorization:'Bearer '+getAccessToken()}})
  const scan=start.headers.get('x-scan')
  if(!start.ok||!scan)throw Error('Could not queue changes.')
  return async()=>{
    const reply=await fetch(endpoint,{method:'POST',signal:AbortSignal.timeout(12000),
      headers:{'x-channel':channel,'x-scan':scan,'x-action':'poll'}})
    if(reply.status===202&&(await reply.text())!=='failed')return null
    if(reply.status!==200)throw Error('Check Mac Studio.')
    const bytes=new Uint8Array(await reply.arrayBuffer())
    const raw=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12),additionalData:encode('result:'+scan)},key,bytes.slice(12))
    const result=JSON.parse(new TextDecoder().decode(raw))
    if(result.error||!Array.isArray(result.references)||!Array.isArray(result.unavailable))throw Error('Check Mac Studio.')
    const saved=new Set(result.references.filter((r:LibraryStatus['references'][number])=>r.state==='confirmed').map(refKey))
    return refs.filter(r=>!saved.has(refKey(r))).length
  }
}
