import { workspaceService } from '@/lib/workspace-mode'
import {getAccessToken} from './auth'
import type {Candidate} from './cast-evidence'
import {pendingLabels,recognitionHistory,restoreReport,type CastLink} from './character-archive'
import type {Labels,Report} from './character-lab'
import {splitSamples,type Decision} from './recognition'
import {refKey,type Reference} from './studio-library'
import type {StudioConnection} from './studio-pairing'

type Target=Reference & {group:number}
type Example=Reference & {profile:string}
type Evidence={ref:Target;localOnly?:boolean;name?:string;blocked:boolean;reject:string[]}
const normalize=(name:string)=>name.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ')
const groupKey=(r:Pick<Target,'kind'|'group'>)=>(r.kind==='face'?'F':'V')+r.group
const encode=(value:string)=>new TextEncoder().encode(value)
const hex=(a:Uint8Array)=>Array.from(a,b=>b.toString(16).padStart(2,'0')).join('')
const digest=async(value:unknown)=>hex(new Uint8Array(await crypto.subtle.digest('SHA-256',encode(JSON.stringify(value)))))

// A Studio reference describes the entire original group. Reconstruct splits
// before considering a label. A partly corrected vector is never an example.
export function groupEvidence(report:Report,labels:Labels,history:Decision[]):Evidence[]{
  const split=splitSamples(report,labels)
  const parts=new Map<string,Set<string>>()
  function add(prefix:string,r:{group:number;sourceGroup?:number}){
    const original=prefix+(r.sourceGroup??r.group)
    let set=parts.get(original)
    if(!set){set=new Set();parts.set(original,set)}
    set.add(prefix+r.group)
  }
  for(const f of split.faces)add('F',f)
  for(const v of split.voices)add('V',v)
  const veto=new Set<string>(),negative=new Map<string,string[]>()
  for(const d of history){
    if(d.action==='audit')continue
    if(d.action==='reject'){
      const names=negative.get(d.id)??[]
      names.push(normalize(d.name));negative.set(d.id,names)
    }
    else veto.add(d.id)
  }
  return (report.references??[]).map(ref=>{
    const id=groupKey(ref),ids=[...parts.get(id)??[]]
    const reject=negative.get(id)??[]
    const changed=ids.some(k=>k!==id||Object.hasOwn(labels,k))||Object.hasOwn(labels,id)
    const name=labels[ids[0]]?.trim()
    const clean=!!name&&ids.every(k=>normalize(labels[k]??'')===normalize(name)&&!veto.has(k)&&
      !negative.get(k)?.includes(normalize(name)))&&!reject.includes(normalize(name))
    const blocked=!ids.length||veto.has(id)||changed&&!clean
    // One per-appearance confirmation is not independent corroboration,
    // even if the scanner happened to give it a group of its own.
    const localOnly=clean&&ids.length===1&&ids[0]!==id
    return {ref,blocked,...(localOnly?{localOnly}:{}),name:!blocked&&clean?name:undefined,reject}
  })
}

// Only retain small summaries while the Characters panel is open.
export async function previousExamples(owner:string,project:string,current:string,signal:AbortSignal){
  const rows:Evidence[]=[]
  for(const id of await pendingLabels(owner,project)){
    signal.throwIfAborted()
    if(id===current)continue
    const [user,p,asset,version]=JSON.parse(id)
    if(user!==owner||p!==project)continue
    const entry=await restoreReport(id,{project,asset,version})
    if(entry)rows.push(...groupEvidence(entry.report,entry.labels,await recognitionHistory(id,entry)))
  }
  return rows
}

export async function makePlan(project:string,previous:Evidence[],current:Evidence[],links:CastLink[],excluded:string[]){
  const exclude=new Set(excluded.map(normalize))
  const known=new Map(links.map(l=>[refKey(l),l]))
  const blocked=new Set<string>()
  const examples=new Map<string,CastLink>()
  const negatives=new Map<string,Set<string>>()
  for(const link of links){
    if(!link.name||link.paused||exclude.has(normalize(link.name)))blocked.add(refKey(link))
    else examples.set(refKey(link),link)
  }
  for(const {ref,blocked:skip,name,reject,localOnly} of [...previous,...current]){
    const key=refKey(ref)
    if(skip)blocked.add(key)
    if(reject.length)negatives.set(key,new Set([...negatives.get(key)??[],...reject]))
    if(!name)continue
    const existing=examples.get(key)
    if(exclude.has(normalize(name))||existing&&normalize(existing.name)!==normalize(name))blocked.add(key)
    else if(!existing&&!localOnly)examples.set(key,{kind:ref.kind,id:ref.id,name})
  }
  for(const [key,e] of examples)if(negatives.get(key)?.has(normalize(e.name)))blocked.add(key)
  for(const key of blocked)examples.delete(key)
  const profiles=new Map<string,string>()
  for(const name of new Set([...examples.values()].map(e=>normalize(e.name)))){
    // Random per-request tokens group examples without transmitting names.
    profiles.set(name,hex(crypto.getRandomValues(new Uint8Array(32))))
  }
  const confirmed:Example[]=[],unanimous:Example[]=[]
  for(const [key,{kind,id,name}] of examples){
    const list=known.has(key)?confirmed:unanimous
    list.push({kind,id,profile:profiles.get(normalize(name))!})
  }
  const targets:Target[]=[],rejected:{kind:Target['kind'];group:number;profile:string}[]=[]
  for(const {ref,name} of current){
    const k=refKey(ref)
    if(name||blocked.has(k)||examples.has(k))continue
    const {kind,group,id}=ref
    targets.push({kind,group,id})
    for(const n of negatives.get(k)??[]){
      const profile=profiles.get(n)
      if(profile)rejected.push({kind,group,profile})
    }
  }
  const analysis=await digest([project,targets,confirmed,unanimous,rejected])
  return {request:{schema:1,project,analysis,targets,confirmed,unanimous,rejected},examples,blocked,negatives}
}
type Plan=Awaited<ReturnType<typeof makePlan>>
type Result={schema:number;analysis:string;matches:(Pick<Target,'kind'|'group'>&{reference:string;score:number})[]
  unavailable:Pick<Target,'kind'|'group'>[];unavailableExamples:Reference[]}
export type Learned=Map<string,{name:string;score:number}>

export function readMatches(plan:Plan,result:Result){
  const {analysis,targets}=plan.request
  if(result?.schema!==1||result.analysis!==analysis||!Array.isArray(result.matches)||result.matches.length>targets.length||
    !Array.isArray(result.unavailable)||!Array.isArray(result.unavailableExamples))throw Error('Invalid recognition response.')
  const eligible=new Map(targets.map(t=>[groupKey(t),t]))
  const withheld=new Set(result.unavailable.map(groupKey))
  const missing=new Set(result.unavailableExamples.map(refKey))
  const matches:Learned=new Map()
  for(const m of result.matches){
    const key=groupKey(m),target=eligible.get(key),source=m.kind+m.reference
    const name=plan.examples.get(source)?.name
    if(!target||target.group!==m.group||target.kind!==m.kind||!name||missing.has(source)||withheld.has(key)||
      plan.negatives.get(refKey(target))?.has(normalize(name))||!Number.isFinite(m.score)||m.score < (m.kind==='face' ? .94 : .45))continue
    if(matches.has(key)){matches.delete(key);withheld.add(key);continue}
    matches.set(key,{name,score:m.score})
  }
  return {matches,missing:missing.size,unavailable:result.unavailable.length}
}

export function learnedCandidates(items:Candidate[],matches:Learned,labels:Labels){
  // A second face visible beside a confirmed character, or overlapping
  // speech, is not an independent sighting of that same character.
  const intervals=new Map<string,{start:number;end:number;id:string}[]>()
  for(const c of items){
    const match=matches.get(c.id)
    const name=c.linked||c.automatic?c.name:match?.name
    if(!name)continue
    const key=(c.voice?'V':'F')+normalize(name)
    const rows=intervals.get(key)??[]
    for(const row of c.rows)rows.push({start:row.start,end:row.end,id:c.id})
    intervals.set(key,rows)
  }
  const conflict=new Set<string>()
  for(const rows of intervals.values()){
    rows.sort((a,b)=>a.start-b.start)
    let last:typeof rows[number]|undefined
    for(const row of rows){
      if(last&&last.id!==row.id&&row.start<=last.end){conflict.add(row.id);conflict.add(last.id)}
      if(!last||row.end>last.end)last=row
    }
  }
  return items.map(c=>{
    const match=matches.get(c.id)
    if(!match||conflict.has(c.id)||!c.ref||c.linked||c.manual||c.automatic||Object.hasOwn(labels,c.id)||
      c.reason.startsWith('Conflicting')||c.suggestion&&normalize(match.name)!==normalize(c.suggestion))return c
    const strong=match.score >= (c.voice ? .65 : .98)
    return {...c,suggestion:match.name,name:match.name,rank:c.rank+20,automatic:strong,carried:strong,
      reason:strong?'Strong match to your confirmed samples':'Similar to your confirmed samples · check before assigning'}
  })
}

export async function refreshMatches(connection:StudioConnection,plan:Plan,signal:AbortSignal){
  const refresh=plan.request
  if([refresh.confirmed,refresh.unanimous,refresh.targets,refresh.rejected].some(list=>list.length>4096))throw Error('Too many samples.')
  const {channel,key}=connection
  const id=hex(crypto.getRandomValues(new Uint8Array(32)))
  const iv=crypto.getRandomValues(new Uint8Array(12))
  const packet=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:encode('request:'+id)},key,encode(JSON.stringify({refresh})))
  const post=(action:string,body?:Blob)=>fetch(workspaceService('/character-scan'),{
    method:'POST',body,signal:action==='clear'?AbortSignal.timeout(4000):signal,cache:'no-store',
    headers:{'x-channel':channel,'x-action':action,'x-scan':id,...(body?{Authorization:'Bearer '+getAccessToken()}:{})}
  })
  signal.throwIfAborted()
  const start=await post('refresh-start',new Blob([iv,packet]))
  if(!start.ok)throw Error('Studio unavailable')
  try{
    const until=Date.now()+30000
    let delay=400
    while(Date.now()<until){
      await new Promise(resolve=>setTimeout(resolve,delay))
      delay=800
      signal.throwIfAborted()
      const reply=await post('poll')
      if(reply.status===200){
        const bytes=new Uint8Array(await reply.arrayBuffer())
        const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12),additionalData:encode('result:'+id)},key,bytes.slice(12))
        return readMatches(plan,JSON.parse(new TextDecoder().decode(plain)))
      }
      if(reply.status!==202||await reply.text()==='failed')break
    }
    throw Error('Refresh interrupted.')
  }finally{await post('clear').catch(()=>{})}
}
