import type { Lab } from './character-session'
import type { CastLink } from './character-archive'
import type { TranscriptSegment } from './transcripts'
import { hints, suggest, type Appearance } from './character-lab'

export function samples(rows:Appearance[]) {
  const long=rows.filter(r=>r.end-r.start>=1)
  const pool=long.length>=3?long:rows
  return [...new Set([pool[0],pool[Math.floor(pool.length/2)],pool.at(-1)])].filter((r):r is Appearance=>!!r)
}

export function castEvidence(lab:Lab,groups:[string,Appearance[]][],segments:TranscriptSegment[],links:CastLink[]) {
  const {lines,extras={}}=lab.index
  const votes=new Map<string,Map<string,Set<string>>>()
  function vote(id:string,name:string|undefined,why:string){
    if(!name?.trim())return
    const choices=votes.get(id)??new Map<string,Set<string>>()
    const sources=choices.get(name.trim())??new Set<string>()
    sources.add(why)
    choices.set(name.trim(),sources)
    votes.set(id,choices)
  }
  for(const [id,name] of Object.entries(hints(segments,lines)))vote(id,name,'Transcript')
  // Only repeated, unambiguous dialogue or an explicitly named counterpart can vote.
  const cues=segments.map((s,i)=>{
    const p=suggest(s,lines[i],lab.labels,lab.script)
    return {...s,speaker:p.review&&p.why!=='Script only'?'':p.name,speaker_confidence:1}
  })
  for(const [id,name] of Object.entries(hints(cues,lines)))vote(id,name,'Dialogue match')
  const key=(kind:string,g:number)=>(kind==='face'?'F':'V')+g
  const known=new Map(links.map(l=>[l.kind+l.id,l.name]))
  for(const m of extras.matches??[])vote(key(m.kind,m.group),known.get(m.kind+m.reference),'Project match')
  for(const m of extras.related??[]){
    const a=key(m.kind,m.group),b=key(m.kind,m.other)
    vote(a,lab.labels[b],'Similar sample')
    vote(b,lab.labels[a],'Similar sample')
  }
  const photos=new Map(extras.portraits?.map(p=>['F'+p.group,p]))
  const refs=new Map(extras.references?.map(r=>[key(r.kind,r.group),r]))
  return groups.map(([id,rows])=>{
    const choices=votes.get(id)
    const linked=lab.labels[id]?.trim()
    const manual=!!extras.references&&!refs.has(id)
    const conflict=(choices?.size??0)>1
    const name=linked||(!manual&&!conflict&&choices?.keys().next().value)||''
    return {id,rows,name,manual,linked:!!linked,photo:photos.get(id),ref:refs.get(id),voice:id.startsWith('V'),
      reason:linked?'Linked':manual?'Check manually · this cut only':conflict?'Conflicting matches · '+[...choices!.keys()].join(' / '):
        name?[...choices!.get(name)!].join(' · '):'Unidentified'}
  })
}
export type Candidate=ReturnType<typeof castEvidence>[number]
