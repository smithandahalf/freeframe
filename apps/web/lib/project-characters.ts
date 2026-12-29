import { workspaceService } from '@/lib/workspace-mode'
import {getAccessToken,refreshAccessToken} from './auth'
import {useAuthStore} from '@/stores/auth-store'
import {type CastLink,type CutSnapshot,migrateLabels,pendingLabels,projectCast} from './character-archive'
import {queueEnrollment,refKey} from './studio-library'
import {studioPairing} from './studio-pairing'

export type ProjectCut=CutSnapshot & {rev:number}
type ResponseData={links:(CastLink & {rev:number})[];cuts:ProjectCut[];conflicts:string[];generation:number}
export type Collision={local:CastLink;remote:CastLink}
export const choice=(r:CastLink)=>JSON.stringify([r.name,!!r.paused])
export function changes(rows:CastLink[]){
  return rows.filter(r=>choice(r)!==r.synced).map(({id,kind,name,paused,rev})=>({id,kind,name,paused:!!paused,expected:rev??0}))
}
export function reconcile(local:CastLink[],remote:ResponseData){
  const byKey=new Map(local.map(r=>[refKey(r),r]))
  const collisions:Collision[]=[]
  const rows=remote.links.map(r=>{
    const previous=byKey.get(refKey(r))
    byKey.delete(refKey(r))
    const clean={...r,synced:choice(r)}
    if(previous&&previous.synced!==choice(previous)&&choice(previous)!==choice(r)){
      collisions.push({local:previous,remote:clean})
      return previous
    }
    return clean
  })
  return {rows:[...rows,...byKey.values()],collisions}
}
export function identityCheck(owner:string){
  if(useAuthStore.getState().user?.id!==owner)throw Error('Account changed.')
}
async function send(owner:string,project:string,version?:string,rows?:CastLink[],snapshot?:CutSnapshot){
  identityCheck(owner)
  const body=JSON.stringify({owner,project,version,changes:changes(rows??[]),snapshot})
  const post=(token:string)=>fetch(workspaceService('/workspace-characters'),{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body})
  let response=await post(getAccessToken()??'')
  if(response.status===401){
    const token=await refreshAccessToken()
    identityCheck(owner)
    if(token)response=await post(token)
  }
  if(!response.ok)throw Error('Project storage unavailable.')
  const data:ResponseData=await response.json()
  identityCheck(owner)
  return data
}
export async function syncCharacters(owner:string,project:string,version:string){
  const local=await projectCast(owner,project)
  const response=await send(owner,project,version,local)
  const {rows,collisions}=reconcile(local,response)
  const current=await projectCast(owner,project)
  if(JSON.stringify(local)!==JSON.stringify(current))throw Error('Pending local changes.')
  if(JSON.stringify(rows)!==JSON.stringify(current))await projectCast(owner,project,rows,true)
  return {rows,collisions,response}
}
export async function syncCuts(owner:string,project:string,version:string){
  let pending=0, current:ProjectCut[]|undefined
  for(const id of await pendingLabels(owner,project)){
    identityCheck(owner)
    try{
      const migration=await migrateLabels(id)
      if(!migration)continue
      const snapshot=migration.snapshot
      const response=await send(owner,project,snapshot.version,undefined,snapshot)
      if(response.conflicts.length){pending++;continue}
      const saved=response.cuts.find(c=>c.analysis===snapshot.analysis)
      if(!saved)throw Error('Could not verify the cut.')
      await migration.ack(saved.rev)
      if(snapshot.version===version)current=response.cuts
    }catch{pending++}
  }
  return {pending,current}
}

// If a panel closes immediately after an edit, let the app deliver its outbox
// while another tool is open. IndexedDB remains the fallback on a hard exit.
const timers=new Map<string,number>()
export function finishLater(owner:string,project:string,version:string){
  const key=JSON.stringify([owner,project])
  window.clearTimeout(timers.get(key))
  const attempt=async()=>{
    if(useAuthStore.getState().user?.id!==owner){timers.delete(key);return}
    try{
      const {response}=await syncCharacters(owner,project,version)
      await syncCuts(owner,project,version)
      const connection=await studioPairing(owner)
      identityCheck(owner)
      if(connection&&response.generation)await queueEnrollment(connection,owner,project,response.generation,
        response.links.filter(r=>r.name&&!r.paused))
      timers.delete(key)
    }catch{
      timers.set(key,window.setTimeout(attempt,30000))
    }
  }
  timers.set(key,window.setTimeout(attempt,750))
}

// Read one analysis at a time. Group IDs are local to the scan that made them.
export function sharedCast(cut:Pick<ProjectCut,'labels'|'moments'>){
  type Moment={start:number;end:number;voice:boolean;id:string}
  const cast=new Map<string,Moment[]>()
  for(const [id,times] of Object.entries(cut.moments)){
    const name=cut.labels[id]?.trim()
    if(!name||!/^([FV])\d+$/.test(id))continue
    const voice=id.startsWith('V')
    for(const [start,end] of times){
      if(!Number.isFinite(start)||!Number.isFinite(end)||start<0||end<start||(voice&&end===start))continue
      const rows=cast.get(name)??[]
      rows.push({start,end,voice,id})
      cast.set(name,rows)
    }
  }
  return [...cast].map(([name,rows])=>({name,rows:rows.sort((a,b)=>a.start-b.start)}))
    .sort((a,b)=>b.rows.length-a.rows.length||a.name.localeCompare(b.name))
}
