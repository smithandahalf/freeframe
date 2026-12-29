import type { Anchor } from './cast-source'
import {splitSamples,visibleReport, type Decision} from './recognition'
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
    store.delete('looks:'+id)
    store.delete('positions:'+id)
    store.delete('migrated:'+id)
    store.delete('source:'+id)
    store.delete('portraits:'+id)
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
    window.dispatchEvent(new CustomEvent('ff-cast-changed',{detail:id}))
  })
  writes=write.catch(()=>{})
  return write
}
// Commit both sides of a match together. A delayed undo must not overwrite a
// newer scan, another window's changes or a project sync that landed meanwhile.
export async function saveMatch(id:string,archive:{key:CryptoKey;savedAt:number},before:Labels,labels:Labels,
  cast?:{before:CastLink[];after:CastLink[]},feedback?:{before:Decision[];after?:Decision[]}){
  const write=writes.then(async()=>{
    const [user,project]=JSON.parse(id)
    const slot='names:'+id, library='cast:'+JSON.stringify([user,project])
    const previous:Envelope|undefined=await access(store=>store.get(slot))
    const old=previous?await read(archive.key,slot,previous):{}
    if(JSON.stringify(old)!==JSON.stringify(before))throw Error('Cut labels changed.')
    const names=await seal(archive.key,slot,labels)
    // Restoring an ignored sample and assigning its name are one edit.
    const key='feedback:'+id, identity=key+':'+archive.savedAt
    const prior:Envelope|undefined=feedback?await access(store=>store.get(key)):undefined
    if(feedback){
      const rows=prior?await read(archive.key,identity,prior):[]
      if(JSON.stringify(rows)!==JSON.stringify(feedback.before))throw Error('Decisions changed.')
    }
    const decisions=feedback?.after?await seal(archive.key,identity,feedback.after):undefined
    const entry:Archive|undefined=cast?await access(store=>store.get(library)):undefined
    let next:{key:CryptoKey;report:Envelope}|undefined
    if(cast){
      const rows=entry?await read(entry.key,library,entry.report):[]
      if(JSON.stringify(rows)!==JSON.stringify(cast.before))throw Error('Project changed.')
      const key=entry?.key??await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt'])
      next={key,report:await seal(key,library,cast.after)}
    }
    await access(store=>{
      const stamp=store.get('stamp:'+id)
      const local=store.get(slot)
      const shared=cast?store.get(library):undefined
      const current=feedback?store.get(key):undefined
      const check=current??shared??local
      check.onsuccess=()=>{
        if(String(current?.result?.iv)!==String(prior?.iv)||stamp.result!==archive.savedAt||String(local.result?.iv)!==String(previous?.iv)||
          String(shared?.result?.report.iv)!==String(entry?.report.iv)){
          store.transaction.abort()
          return
        }
        if(decisions)store.put(decisions,key)
        if(next)store.put(next,library)
        store.put(names,slot)
      }
      return check
    },true)
    window.dispatchEvent(new CustomEvent('ff-cast-changed',{detail:id}))
  })
  writes=write.catch(()=>{})
  return write
}
export async function forgetReport(id:string){
  await writes
  await access(store=>{
    store.delete('looks:'+id)
    store.delete('positions:'+id)
    store.delete('migrated:'+id)
    store.delete('source:'+id)
    store.delete('portraits:'+id)
    store.delete('feedback:'+id)
    store.delete('names:'+id)
    store.delete('stamp:'+id)
    return store.delete(id)
  },true)
}

export type CastLink = {kind:'face'|'voice'; id:string; name:string; paused?:boolean; rev?:number; synced?:string}
export async function projectCast(user:string,project:string,links?:CastLink[],silent=false):Promise<CastLink[]> {
  const id='cast:'+JSON.stringify([user,project])
  if(links){
    if(!links.length)await access(store=>store.delete(id),true)
    else {
      const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt'])
      const report=await seal(key,id,links)
      await access(store=>store.put({key,report},id),true)
    }
    if(typeof window!=='undefined'&&!silent)window.dispatchEvent(new CustomEvent('ff-cast-changed',{detail:id}))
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
  window.dispatchEvent(new CustomEvent('ff-cast-changed',{detail:id}))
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

// Migrate only actual user decisions. The encrypted scan, portraits, voice
// samples and pairing key never leave this device through this path.
export type CutSnapshot={
  asset:string;version:string;analysis:string;labels:Labels;decisions:Decision[]
  references:Record<string,string>;moments:Record<string,[number,number][]>
}
export async function pendingLabels(owner:string,project:string){
  await writes
  const keys=await access(store=>store.getAllKeys())
  const prefix=JSON.stringify([owner,project]).slice(0,-1)+','
  return [...new Set(keys.flatMap(k=>{
    if(typeof k!=='string'||!k.startsWith('names:')&&!k.startsWith('feedback:'))return []
    const id=k.slice(k.indexOf(':')+1)
    return id.startsWith(prefix)?[id]:[]
  }))]
}
async function digest(value:unknown){
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value)))
  return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('')
}
export async function migrateLabels(id:string){
  await writes
  const [names,feedback,receipt]=await Promise.all(['names:','feedback:','migrated:'].map(k=>access(store=>store.get(k+id))))
  const tag=JSON.stringify([names?.iv,feedback?.iv])
  if(receipt?.tag===tag||!names&&!feedback)return
  const [owner,project,asset,version]=JSON.parse(id)
  if(cutKey(owner,{project,asset,version})!==id)throw Error('Unknown cut.')
  const entry=await restoreReport(id,{project,asset,version})
  if(!entry)return
  const {report,labels}=entry
  const decisions=await recognitionHistory(id,entry)
  const analysis=receipt?.savedAt===entry.savedAt?receipt.analysis:await digest([report.job,report.references,
    report.faces.map(f=>[f.group,f.at]),report.voices.map(v=>[v.group,v.start,v.end])])
  const visible=visibleReport(splitSamples(report,labels),decisions)
  const references:CutSnapshot['references']={}
  const moments:CutSnapshot['moments']={}
  for(const r of visible.references??[]){
    const key=(r.kind==='face'?'F':'V')+r.group
    if(labels[key])references[key]=r.id
  }
  for(const v of visible.voices){
    const key='V'+v.group
    if(labels[key])(moments[key]??=[]).push([v.start,v.end])
  }
  for(const f of visible.faces){
    const key='F'+f.group
    if(!labels[key])continue
    const rows=moments[key]??=[]
    const last=rows.at(-1)
    if(last&&f.at>=last[1]&&f.at-last[1]<.55)last[1]=f.at
    else rows.push([f.at,f.at])
  }
  return {snapshot:{asset,version,analysis,labels,decisions,references,moments,
      expected:receipt?.analysis===analysis?receipt.rev:0},
    ack:(rev:number)=>access(store=>store.put({tag,analysis,rev,savedAt:entry.savedAt},'migrated:'+id),true)}
}

// Separate from ordinary scan tickets. Even an older preview reopening the
// same cut must never process these results as a replacement analysis.
export type PositionPatch={lastPass?:{at:number;requested:number;added:number;retry:boolean};analysis:string;boxes:{index:number;box:import('./character-lab').FaceBox;manual?:boolean;automatic?:boolean}[];searched?:Record<number,import('./find-face').Detection[]>}
export type Positions={ticket:Ticket;patch?:PositionPatch;recovery?:{ticket:Ticket;missing:number[]}}
type PositionSlot={id:string;box:Envelope}
type Stamp={key:CryptoKey;savedAt:number}

export async function readPositions(id:string,archive:Stamp):Promise<Positions|null>{
  const slot='positions:'+id
  const row:PositionSlot|undefined=await access(store=>store.get(slot))
  return row?read(archive.key,slot+':'+archive.savedAt,row.box):null
}

export async function writePositions(id:string,archive:Stamp,expected:Positions|null,next:Positions|null){
  const slot='positions:'+id
  const box=next?await seal(archive.key,slot+':'+archive.savedAt,next):undefined
  // Compare and swap the ticket within the same transaction. Late responses
  // cannot resurrect a canceled pass or attach to a replacement scan.
  const token=(state:Positions|null)=>state?.recovery?state.recovery.ticket.id+':recover':state?state.ticket.id+(state.patch?':done':''):undefined
  await access(store=>{
    const stamp=store.get('stamp:'+id)
    const previous=store.get(slot)
    previous.onsuccess=()=>{
      if(stamp.result!==archive.savedAt||previous.result?.id!==token(expected))store.transaction.abort()
      else if(next)store.put({id:token(next),box},slot)
      else store.delete(slot)
    }
    return previous
  },true)
}


export type CastPortraits=Record<string,{id:string;at:number;jpeg:string}>
export async function castPortraits(id:string,archive:Pick<Archive,'key'|'savedAt'>,change?:{
  name:string;photo?:CastPortraits[string]
}):Promise<CastPortraits>{
  const slot='portraits:'+id,identity=slot+':'+archive.savedAt
  const prior:Envelope|undefined=await access(store=>store.get(slot))
  const photos:CastPortraits=prior?await read(archive.key,identity,prior):{}
  if(!change)return photos
  const next={...photos,[change.name]:change.photo}
  if(!change.photo)delete next[change.name]
  const box=await seal(archive.key,identity,next)
  await access(store=>{
    const stamp=store.get('stamp:'+id)
    const current=store.get(slot)
    current.onsuccess=()=>{
      if(stamp.result!==archive.savedAt||String(current.result?.iv)!==String(prior?.iv))store.transaction.abort()
      else store.put(box,slot)
    }
    return current
  },true)
  return next as CastPortraits
}


// Supplemental appearance data has its own encrypted slot. No labels, voice
// decisions, positions or original detections are written by this pass.
import type {LookState} from './wardrobe'
export async function readLooks(id:string,archive:Stamp):Promise<LookState|null>{
  const slot='looks:'+id
  const row:PositionSlot|undefined=await access(store=>store.get(slot))
  return row?read(archive.key,slot+':'+archive.savedAt,row.box):null
}

export async function writeLooks(id:string,archive:Stamp,expected:LookState|null,next:LookState){
  const slot='looks:'+id
  const box=await seal(archive.key,slot+':'+archive.savedAt,next)
  await access(store=>{
    const stamp=store.get('stamp:'+id)
    const prior=store.get(slot)
    prior.onsuccess=()=>{
      if(stamp.result!==archive.savedAt||prior.result?.id!==expected?.revision)store.transaction.abort()
      else store.put({id:next.revision,box},slot)
    }
    return prior
  },true)
}

export async function otherLookCuts(owner:string,project:string,current:string){
  const prefix='looks:'+JSON.stringify([owner,project]).slice(0,-1)+','
  const keys=await access(store=>store.getAllKeys(IDBKeyRange.bound(prefix,prefix+'\uffff')))
  return keys.flatMap(k=>typeof k==='string'&&k.slice(6)!==current?[k.slice(6)]:[])
}

// Read one consistent cut without invoking restoreReport (which can repair
// old stamps), acknowledging a sync, or scheduling a new scan.
export async function checkSavedCut(owner: string, cut: Cut) {
  await writes
  const id = cutKey(owner, cut)
  const slots = ['names', 'feedback', 'positions', 'portraits', 'looks', 'source', 'pending', 'migrated'] as const
  const data = new Map<string, unknown>()
  const entry: Archive | undefined = await access(store => {
    for (const slot of slots) {
      const req = store.get(slot + ':' + id)
      req.onsuccess = () => data.set(slot, req.result)
    }
    return store.get(id)
  })
  const ticket = !!data.get('pending')
  if (!entry) {
    if (slots.some(s => s !== 'pending' && data.get(s))) throw Error('Missing report')
    return { ticket, report: null }
  }
  const report: Report = await read(entry.key, id, entry.report)
  validate(report, { ...cut, spans: report.job.spans })
  const decode = (slot: string, box: Envelope) =>
    read(entry.key, slot + ':' + id + ':' + entry.savedAt, box)
  const names = data.get('names') as Envelope | undefined
  const feedback = data.get('feedback') as Envelope | undefined
  const labels: Labels = names ? await read(entry.key, 'names:' + id, names) : {}
  const decisions: Decision[] = feedback ? await decode('feedback', feedback) : []
  const receipt = data.get('migrated') as {tag:string; savedAt:number} | undefined
  const tag = JSON.stringify([names?.iv, feedback?.iv])
  const positions = data.get('positions') as PositionSlot | undefined
  const portraits = data.get('portraits') as Envelope | undefined
  const looks = data.get('looks') as PositionSlot | undefined
  const source = data.get('source') as Archive | undefined
  if (source) await read(source.key, 'source:' + id, source.report)
  if (looks) await decode('looks', looks.box)
  const boxes: Positions | undefined = positions && await decode('positions', positions.box)
  return {ticket, report: {
    faces: report.faces.length, voices: report.voices.length,
    names: Object.values(labels).filter(Boolean).length, decisions: decisions.length,
    ignored: decisions.filter(d => d.action === 'ignore' || d.action === 'omit').length,
    portraits: portraits ? Object.keys(await decode('portraits', portraits)).length : 0,
    positions: boxes?.patch?.boxes.length ?? 0, wardrobe: !!looks,
    awaitingReceipt: !!(names || feedback) && (receipt?.savedAt !== entry.savedAt || receipt.tag !== tag),
  }}
}
