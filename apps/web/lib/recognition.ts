import type { Report } from './character-lab'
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
  return items.filter(c=>!c.linked&&!paused.has(c.id)).sort((a,b)=>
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
