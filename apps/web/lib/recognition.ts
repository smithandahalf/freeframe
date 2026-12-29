import { indexReport, type Report, type Labels } from './character-lab'
import type { Lab } from './character-session'
import type { Candidate } from './cast-evidence'
import type { CastLink } from './character-archive'

export type Decision = {id:string; action:'reject'|'mixed'|'ignore'|'later'|'audit'|'omit'; sample?:[number,number]; answer?:string; name:string; at:number}

export function library(links:CastLink[]) {
  const people=new Map<string,{name:string;face:number;voice:number}>()
  for(const link of links){
    if(!link.name)continue
    const person=people.get(link.name)??{name:link.name,face:0,voice:0}
    person[link.kind]++
    people.set(link.name,person)
  }
  return [...people.values()].sort((a,b)=>a.name.localeCompare(b.name))
}

// Negative feedback belongs to the precise report, never to another scan's group number.
export function reviewed(items:Candidate[],history:Decision[]){
  const decisions=new Map<string,Decision[]>()
  for(const d of history){
    const group=decisions.get(d.id)??[]
    group.push(d)
    decisions.set(d.id,group)
  }
  return items.map(c=>{
    if(c.linked)return c
    const block=decisions.get(c.id)?.find(d=>d.action==='mixed'||d.action==='ignore'||
      (d.action==='reject'&&d.name===c.suggestion))
    if(!block)return c
    return {...c,name:'',suggestion:'',rank:0,reason:block.action==='mixed'?'Multiple people':
      block.action==='ignore'?'Ignored':'Rejected match · '+block.name}
  })
}

export function recognitionQueue(items:Candidate[],history:Decision[]){
  const paused=new Set(history.filter(d=>d.action!=='reject'&&d.action!=='audit'&&d.action!=='omit').map(d=>d.id))
  // Prioritize usable suggestions, then coverage. Rank is evidence strength, not probability.
  const score=(item:Candidate)=>Math.log2(1+item.rows.length)+Math.log2(1+item.rank)
  return items.filter(c=>!c.linked&&!c.carried&&(c.voice||!c.automatic)&&!paused.has(c.id)).sort((a,b)=>
    Number(!!b.suggestion)-Number(!!a.suggestion)||score(b)-score(a)||a.id.localeCompare(b.id))
}

export function auditStats(history:Decision[],voice:boolean){
  const checks=history.filter(d=>d.action==='audit'&&d.id.startsWith(voice?'V':'F')&&d.answer)
  const correct=checks.filter(d=>d.name.trim().toLowerCase()===d.answer!.trim().toLowerCase()).length
  return checks.length?correct+' of '+checks.length+' correct':'No checks yet'
}

export type Dismiss = (item:Candidate,reason:string,sample?:{start:number;end:number})=>void
export function ignoreDecision(id:string,reason:string,sample?:{start:number;end:number}):Decision{
  return sample
    ? {id,action:'omit',name:'',at:Date.now(),sample:[sample.start,sample.end]}
    : {id,action:'ignore',name:'',at:Date.now(),answer:reason}
}
export function decisionLabel(d:Decision,tc:(at:number)=>string){
  if(d.action==='omit'&&d.sample)return (d.id.startsWith('F')?'Appearance':'Clip')+' · '+tc(d.sample[0])+' – '+tc(d.sample[1])
  return d.answer||'Entire group'
}

// Use the original scan clock. Removing one sample never renumbers later ones
// or changes the identity of the encrypted report used for synchronization.
export function visibleReport(report:Report,history:Decision[]):Report {
  const hidden=new Set(history.filter(d=>d.action==='ignore').map(d=>d.id))
  const omitted=new Map<string,[number,number][]>()
  for(const d of history){
    if(d.action!=='omit'||!d.sample)continue
    const rows=omitted.get(d.id)??[]
    rows.push(d.sample)
    omitted.set(d.id,rows)
  }
  if(!hidden.size&&!omitted.size)return report
  for(const rows of omitted.values())rows.sort((a,b)=>a[0]-b[0]||a[1]-b[1])
  function keep(id:string,start:number,end?:number){
    if(hidden.has(id))return false
    const rows=omitted.get(id)
    if(!rows)return true
    let lo=0,hi=rows.length
    while(lo<hi){
      const mid=(lo+hi)>>>1
      if(rows[mid][0]<=start)lo=mid+1
      else hi=mid
    }
    if(end===undefined)return !lo||rows[lo-1][1]<start
    for(let j=lo-1;j>=0&&rows[j][0]===start;j--)if(rows[j][1]===end)return false
    return true
  }
  // Group embeddings cannot be trimmed locally. Keep new links for edited
  // groups cut-only so the excluded sample cannot be enrolled by that link.
  const clean=(kind:string,group:number)=>{
    const id=(kind==='face'?'F':'V')+group
    return !hidden.has(id)&&!omitted.has(id)
  }
  return {...report,
    faces:report.faces.filter(f=>keep('F'+f.group,f.at)),
    voices:report.voices.filter(v=>keep('V'+v.group,v.start,v.end)),
    portraits:report.portraits?.filter(p=>keep('F'+p.group,p.at)),
    references:report.references?.filter(r=>clean(r.kind,r.group)),
    matches:report.matches?.filter(r=>clean(r.kind,r.group)),
    related:report.related?.filter(r=>clean(r.kind,r.group)&&clean(r.kind,r.other))}
}


// Allocate cut-only IDs in the original scan order, above every scanner ID.
// An empty label is an explicit unlink. Never recycle an ID after an ignore,
// a rename, or a change to the order in which appearances are reviewed.
const limits=new WeakMap<Report,number>()
function firstLocal(report:Report){
  const known=limits.get(report)
  if(known!==undefined)return known
  let next=0
  for(const f of report.faces)next=Math.max(next,f.group+1)
  const {portraits,references,matches,related}=report
  for(const p of portraits??[])next=Math.max(next,p.group+1)
  for(const rows of [references,matches,related]){
    for(const r of rows??[])if(r.kind==='face')next=Math.max(next,r.group+1)
  }
  for(const r of related??[])if(r.kind==='face')next=Math.max(next,r.other+1)
  limits.set(report,next)
  return next
}

export function appearanceKey(report:Report,id:string,start:number){
  const group=Number(id.slice(1))
  if(!id.startsWith('F'))return
  const base=firstLocal(report)
  if(group>=base)return id
  const index=report.faces.findIndex(f=>f.group===group&&f.at===start)
  if(index>=0&&Number.isSafeInteger(base+index))return 'F'+(base+index)
}

const voiceLimits=new WeakMap<Report,number>()
function firstVoice(report:Report){
  const cached=voiceLimits.get(report)
  if(cached!==undefined)return cached
  let next=0
  for(const v of report.voices)next=Math.max(next,v.group+1)
  for(const rows of [report.references,report.matches,report.related]){
    for(const r of rows??[])if(r.kind==='voice')next=Math.max(next,r.group+1)
  }
  for(const r of report.related??[])if(r.kind==='voice')next=Math.max(next,r.other+1)
  voiceLimits.set(report,next)
  return next
}

// The appearance keeps the original clip object across sorting and filtering.
// Two turns can share a start time, even in the same voice group.
export function clipKey(report:Report,clip:Report['voices'][number]){
  const index=report.voices.indexOf(clip)
  const group=firstVoice(report)+index
  if(index>=0&&Number.isSafeInteger(group))return 'V'+group
}

function originalGroup(report:Report,id:string){
  const voice=id.startsWith('V')
  const index=Number(id.slice(1))-(voice?firstVoice(report):firstLocal(report))
  const row=voice?report.voices[index]:report.faces[index]
  return row?id[0]+row.group:undefined
}

// Undoing a split removes its temporary ID. Preserve any later sample
// dismissal against the original scanner group and the same scan interval.
export function restoreOmissions(report:Report,before:Labels,after:Labels,rows:Decision[]){
  let changed=false
  const next=rows.map(d=>{
    if(d.action!=='omit'||!d.sample||!Object.hasOwn(before,d.id)||Object.hasOwn(after,d.id))return d
    const id=originalGroup(report,d.id)
    if(!id)return d
    changed=true
    return {...d,id}
  })
  return changed?next:rows
}

export function localSamples(report:Report,labels:Labels){
  const voice=firstVoice(report)
  const face=firstLocal(report)
  return Object.keys(labels).filter(k=>Number(k.slice(1))>=(k.startsWith('V')?voice:face))
}

// Retain original similarity scores for the remaining samples in a
// partially edited group. The filtered index stays authoritative for all
// links, automatic identification, enrolment and cross-cut learning.
export function reviewEvidence(lab:Lab,history:Decision[]){
  const {report,labels,index:{extras}}=lab
  const edited=new Set(history.filter(d=>d.action==='omit'&&d.sample).map(d=>d.id))
  if(!report)return {...extras,edited}
  for(const id of localSamples(report,labels)){
    const group=originalGroup(report,id)
    if(group)edited.add(group)
  }
  if(!edited.size)return {...extras,edited}
  const blocked=new Set(history.filter(d=>['mixed','ignore','later'].includes(d.action)).map(d=>d.id))
  const target=(id:string)=>edited.has(id)&&!Object.hasOwn(labels,id)&&!blocked.has(id)
  const key=(kind:string,n:number)=>(kind==='face'?'F':'V')+n
  const related=[...extras.related??[]]
  for(const r of report.related??[]){
    const a=key(r.kind,r.group),b=key(r.kind,r.other)
    if(blocked.has(a)||blocked.has(b))continue
    if((target(a)&&!edited.has(b)&&labels[b])||(target(b)&&!edited.has(a)&&labels[a]))related.push(r)
  }
  const matches=[...extras.matches??[],...(report.matches??[]).filter(m=>target(key(m.kind,m.group)))]
  const references=[...extras.references??[],...(report.references??[]).filter(r=>target(key(r.kind,r.group)))]
  return {edited,related,matches,references}
}

export function splitSamples(report:Report,labels:Labels):Report{
  const result=splitFaces(report,labels)
  const base=firstVoice(report)
  if(!Object.keys(labels).some(k=>k.startsWith('V')&&Number(k.slice(1))>=base))return result
  const mixed=new Set<number>()
  const voices=report.voices.map((v,index)=>{
    const group=base+index
    if(!Object.hasOwn(labels,'V'+group))return v
    mixed.add(v.group)
    return {...v,sourceGroup:v.group,group}
  })
  return {...result,voices,
    references:result.references?.filter(r=>r.kind!=='voice'||!mixed.has(r.group)),
    matches:result.matches?.filter(r=>r.kind!=='voice'||!mixed.has(r.group)),
    related:result.related?.filter(r=>r.kind!=='voice'||!mixed.has(r.group)&&!mixed.has(r.other))}
}

function localFaces(report:Report,labels:Labels){
  const base=firstLocal(report)
  return Object.keys(labels).filter(k=>k.startsWith('F')&&Number(k.slice(1))>=base)
}

export function splitFaces(report:Report,labels:Labels):Report {
  if(!localFaces(report,labels).length)return report
  const base=firstLocal(report)
  const faces=[...report.faces]
  const split=new Set<number>()
  const last=new Map<number,{at:number;id:number}>()
  const photos=new Map(report.portraits?.map(p=>[p.group,p.at]))
  const moved=new Map<number,number>()
  const order=faces.map((_,i)=>i).sort((i,j)=>faces[i].at-faces[j].at)
  for(const i of order){
    const f=faces[i], prev=last.get(f.group)
    // Same adjacency rule as indexReport. Keep all detections in a single appearance together.
    const id=prev&&f.at-prev.at<.55?prev.id:Object.hasOwn(labels,'F'+(base+i))?base+i:f.group
    last.set(f.group,{at:f.at,id})
    if(id===f.group)continue
    faces[i]={...f,group:id,sourceGroup:f.group}
    split.add(f.group)
    if(photos.get(f.group)===f.at)moved.set(f.group,id)
  }
  // A mixed group's embedding cannot be divided. Neither half can train a
  // project identity from that embedding. Preserve the original encrypted scan.
  return {...report,faces,
    portraits:report.portraits?.map(p=>moved.has(p.group)?{...p,group:moved.get(p.group)!}:p),
    references:report.references?.filter(r=>r.kind!=='face'||!split.has(r.group)),
    matches:report.matches?.filter(r=>r.kind!=='face'||!split.has(r.group)),
    related:report.related?.filter(r=>r.kind!=='face'||!split.has(r.group)&&!split.has(r.other))}
}


// Rebuild only the requested group, including detections hidden by this decision.
// Other exclusions and previously separated samples stay in effect.
export function decisionCandidate(report:Report,labels:Labels,history:Decision[],d:Decision):Candidate|undefined{
  const voice=d.id.startsWith('V'), group=Number(d.id.slice(1))
  const full=splitSamples(report,labels)
  const source=visibleReport({...full,job:{...full.job,spans:[]},
    voices:voice?full.voices.filter(v=>v.group===group):[],
    faces:voice?[]:full.faces.filter(f=>f.group===group),
  },history.filter(h=>h.id===d.id&&h.action==='omit'&&h!==d))
  const rows=indexReport(source).appearances.filter(r=>!d.sample||r.start===d.sample[0]&&r.end===d.sample[1])
  if(!rows.length||d.action==='omit'&&rows.length!==1)return
  const photo=voice?undefined:source.portraits?.find(p=>p.group===group&&rows.some(r=>r.start<=p.at&&r.end>=p.at))
  const name=labels[d.id]||''
  return {id:d.id,voice,rows,photo,name,linked:!!name,rank:0,manual:true,suggestion:'',reason:'Saved analysis',ref:undefined}
}

// Bulk comparisons already have original array offsets. Avoid an indexOf
// over the entire feature for every matching detection.
export function sampleKeyAt(report:Report,voice:boolean,index:number){
  const group=(voice?firstVoice(report):firstLocal(report))+index
  if(Number.isSafeInteger(group))return (voice?'V':'F')+group
}
