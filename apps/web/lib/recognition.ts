import type { Candidate } from './cast-evidence'
import type { CastLink } from './character-archive'

export type Decision = {id:string; action:'reject'|'mixed'|'ignore'|'later'|'audit'; answer?:string; name:string; at:number}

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
  const paused=new Set(history.filter(d=>d.action!=='reject'&&d.action!=='audit').map(d=>d.id))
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
