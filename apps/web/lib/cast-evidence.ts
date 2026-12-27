import type { Lab } from './character-session'
import type { CastLink } from './character-archive'
import type { TranscriptSegment } from './transcripts'
import { confirmed, suggest, type Appearance } from './character-lab'

export function samples<T extends {start:number;end:number}>(rows:T[]) {
  const long=rows.filter(r=>r.end-r.start>=1)
  const pool=long.length>=3?long:rows
  return [...new Set([pool[0],pool[Math.floor(pool.length/2)],pool.at(-1)])].filter((r):r is T=>!!r)
}

export function castEvidence(lab:Lab,groups:[string,Appearance[]][],segments:TranscriptSegment[],links:CastLink[],
  scenes:{start:number;end:number;characters:string[]}[]=[],source?:Map<string,Set<string>>) {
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
  // One vote per independent line. Existing labels are the only scanner
  // identities allowed to support a different group. Guesses never propagate.
  type Support={count:number;locked:number;weight:number;scenes:Set<number>;seconds:number}
  const counts=new Map<string,Map<string,Support>>()
  const timing=new Map<string,number>()
  const rowsById=new Map(groups)
  lines.forEach((line,i)=>{
    const s=segments[i]
    if(!s||line.concurrent||line.voices.size>1||line.moving.length>1)return
    const locked=confirmed(s)
    if(locked&&!s.speaker?.trim())return
    const ids=[...line.voices,...line.moving]
    if(!ids.length)return
    const cue=suggest(s,line,lab.labels,lab.script)
    const speaker=s.speaker?.trim()
    if(cue.review&&cue.why!=='Script only')return
    const name=speaker||cue.name
    if(!name)return
    const other=ids.some(id=>lab.labels[id]?.trim()===name)
    const scene=scenes.findIndex(r=>r.start<=s.start&&s.start<r.end)
    for(const id of ids){
      if(lab.labels[id]?.trim())continue
      const voice=id.startsWith('V')
      let seconds=0
      if(voice){
        // A sliver of the preceding voice at an edit is not a useful sample.
        const rows=rowsById.get(id)??[]
        let lo=0,hi=rows.length
        while(lo<hi){const mid=(lo+hi)>>>1;if(rows[mid].start<s.start)lo=mid+1;else hi=mid}
        for(let j=Math.max(0,lo-1);j<rows.length&&rows[j].start<s.end;j++){
          seconds+=Math.max(0,Math.min(s.end,rows[j].end)-Math.max(s.start,rows[j].start))
        }
        if(seconds<Math.min(.45,(s.end-s.start)*.5))continue
      }
      const tally=counts.get(id)??new Map<string,Support>()
      const t=tally.get(name)??{count:0,locked:0,weight:0,scenes:new Set<number>(),seconds:0}
      t.count++
      t.seconds+=seconds
      if(locked)t.locked++
      if(scene>=0)t.scenes.add(scene)
      t.weight+=(locked?4:(s.speaker_confidence??0)>=.75?2:1)+(other?2:0)
      tally.set(name,t)
      counts.set(id,tally)
    }
  })
  for(const [id,tally] of counts){
    const ranked=[...tally].sort((a,b)=>b[1].weight-a[1].weight)
    const [name,best]=ranked[0]
    const total=ranked.reduce((n,[,t])=>n+t.weight,0)
    if(best.weight<total*.75||ranked.slice(1).some(([,t])=>t.locked))continue
    if(best.count<2&&!best.locked)continue
    const context=best.scenes.size>1?' across '+best.scenes.size+' scenes':''
    const source=id.startsWith('V')?'Voice overlaps ':'Mouth movement during '
    vote(id,name,source+best.count+(best.count===1?' line':' lines')+context)
    const listed=[...best.scenes].filter(j=>scenes[j].characters?.includes(name)).length
    timing.set(id,best.weight+best.scenes.size+listed+Math.min(5,best.seconds/5))
  }
  const key=(kind:string,g:number)=>(kind==='face'?'F':'V')+g
  const known=new Map(links.map(l=>[l.kind+l.id,l.name]))
  const threshold=(kind:string)=>kind==='face' ? .94 : .45
  for(const ref of extras.references??[])vote(key(ref.kind,ref.group),known.get(ref.kind+ref.id),'Project match')
  for(const m of extras.matches??[])if(m.score>=threshold(m.kind))vote(key(m.kind,m.group),known.get(m.kind+m.reference),'Project match')
  for(const m of extras.related??[]){
    if(m.score<threshold(m.kind))continue
    const a=key(m.kind,m.group),b=key(m.kind,m.other)
    vote(a,lab.labels[b],'Similar sample')
    vote(b,lab.labels[a],'Similar sample')
  }
  source?.forEach((names,id)=>names.forEach(name=>vote(id,name,'AAF · same source frames in another cut')))
  const photos=new Map(extras.portraits?.map(p=>['F'+p.group,p]))
  const refs=new Map(extras.references?.map(r=>[key(r.kind,r.group),r]))
  return groups.map(([id,rows])=>{
    const choices=votes.get(id)
    const linked=lab.labels[id]?.trim()
    const manual=!!extras.references&&!refs.has(id)
    const conflict=(choices?.size??0)>1
    const suggestion=(!linked&&!conflict&&choices?.keys().next().value)||''
    const name=linked||(!manual&&suggestion)||''
    const sources=choices?.get(suggestion)
    const rank=(timing.get(id)??0)+(sources?.has('Project match')?20:0)+(sources?.has('Similar sample')?12:0)
    return {id,rows,name,suggestion,rank,manual,linked:!!linked,photo:photos.get(id),ref:refs.get(id),voice:id.startsWith('V'),
      reason:linked?'Confirmed':conflict?'Conflicting matches · '+[...choices!.keys()].join(' / '):
        sources?[...sources].join(' · ')+(manual?' · Check carefully, this cut only':''):
        manual?'Check manually · this cut only':'Unidentified'}
  })
}
export type Candidate=ReturnType<typeof castEvidence>[number] & {automatic?:boolean}
