import {recordClock,recordFrameAt,type SourceBase} from './record-clock'
import type {Picture} from './scene-identity'
import {reviewEvidence,type Decision} from './recognition'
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
  scenes:{start:number;end:number;characters:string[]}[]=[],source?:Map<string,Set<string>>,history:Decision[]=[]) {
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
  const confirmedLines=new Map<string,TranscriptSegment[]>()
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
      if(locked){
        const lines=confirmedLines.get(id)??[]
        lines.push(s)
        confirmedLines.set(id,lines)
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
  const hints=reviewEvidence(lab,history)
  const known=new Map(links.filter(l=>!l.paused).map(l=>[l.kind+l.id,l.name]))
  const threshold=(kind:string)=>kind==='face' ? .94 : .45
  for(const ref of hints.references??[])vote(key(ref.kind,ref.group),known.get(ref.kind+ref.id),'Project match')
  for(const m of hints.matches??[])if(m.score>=threshold(m.kind))vote(key(m.kind,m.group),known.get(m.kind+m.reference),'Project match')
  for(const m of hints.related??[]){
    if(m.score<threshold(m.kind))continue
    const a=key(m.kind,m.group),b=key(m.kind,m.other)
    vote(a,lab.labels[b],'Similar sample')
    vote(b,lab.labels[a],'Similar sample')
  }
  source?.forEach((names,id)=>names.forEach(name=>vote(id,name,'AAF · same source frames in another cut')))
  const photos=new Map(extras.portraits?.map(p=>['F'+p.group,p]))
  const refs=new Map(extras.references?.map(r=>[key(r.kind,r.group),r]))
  const corrections=new Map<string,Set<string>>()
  for(const row of lab.index.appearances){
    const label=lab.labels[row.id]?.trim()
    if(row.sourceGroup==null||!label)continue
    const id=(row.speaking?'V':'F')+row.sourceGroup
    const names=corrections.get(id)??new Set<string>()
    names.add(label)
    corrections.set(id,names)
  }
  return groups.map(([id,rows])=>{
    const choices=votes.get(id)
    const linked=lab.labels[id]?.trim()
    const manual=hints.edited.has(id)||!!extras.references&&!refs.has(id)
    const conflict=(choices?.size??0)>1
    const suggestion=(!linked&&!conflict&&choices?.keys().next().value)||''
    const name=linked||(!manual&&suggestion)||''
    const sources=choices?.get(suggestion)
    const rank=(timing.get(id)??0)+(sources?.has('Project match')?20:0)+(sources?.has('Similar sample')?12:0)
    const reference=sources?.has('Project match')||sources?.has('Similar sample')
    const support=reference&&confirmedLines.get(id)
    return {id,rows,name,suggestion,rank,manual,...(support?{support}:{}),...(corrections.has(id)?{corrections:corrections.get(id)}:{}),linked:!!linked,photo:photos.get(id),ref:refs.get(id),voice:id.startsWith('V'),
      reason:linked?'Confirmed':conflict?'Conflicting matches · '+[...choices!.keys()].join(' / '):
        sources?[...sources].join(' · ')+(manual?' · Check carefully, this cut only':''):
        manual?'Check manually · this cut only':'Unidentified'}
  })
}
export type Candidate=ReturnType<typeof castEvidence>[number] & {automatic?:boolean;carried?:boolean}

// Re-evaluate against human labels only. These names are for browsing this cut,
// never training examples, speaker approvals or input to another automatic match.
export function identifyFaces(items:Candidate[],lab:Lab,history:Decision[],excluded:string[],
  scenes:{start:number;end:number}[],picture?:Picture|null,clock?:SourceBase|null){
  const related=lab.index.extras.related
  if(!related?.length)return items
  const key=(s:string)=>s.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ')
  const removed=new Set(excluded.map(key))
  const blocked=new Set(history.filter(d=>d.action!=='audit').map(d=>d.id))
  const faces=new Map(items.filter(c=>!c.voice&&!c.manual&&!blocked.has(c.id)).map(c=>[c.id,c]))
  const anchors=new Map<string,Appearance[]>()
  for(const c of faces.values()){
    if(!c.linked)continue
    const name=key(c.name),list=anchors.get(name)??[]
    for(const r of c.rows)list.push(r)
    anchors.set(name,list)
  }
  for(const rows of anchors.values())rows.sort((a,b)=>a.start-b.start)
  const shots=picture?.cut_points&&picture.fps&&clock?.fps&&!recordClock(picture,clock).assumed?picture.cut_points:null
  function shot(time:number){
    if(!shots||!picture||!clock)return -1
    const frame=recordFrameAt(time,picture,clock,picture.frame_offset??0)
    let lo=0,hi=shots.length
    while(lo<hi){const m=(lo+hi)>>>1;if(shots[m]<=frame)lo=m+1;else hi=m}
    return lo<shots.length?lo-1:-1
  }
  const automatic=new Map<string,string>()
  function consider(id:string,other:string){
    const c=faces.get(id),anchor=faces.get(other)
    if(!c?.suggestion||c.linked||lab.labels[id]!==undefined||!anchor?.linked||
      removed.has(key(c.suggestion))||key(c.suggestion)!==key(anchor.name))return
    // If the two faces appear together, they may be different people.
    const rows=anchors.get(key(anchor.name))!
    let i=0
    for(const r of c.rows){
      while(i<rows.length&&rows[i].end<r.start)i++
      if(rows[i]&&rows[i].start<=r.end)return
    }
    const seen=new Set(anchor.rows.map(r=>shot(r.start)).filter(n=>n>=0))
    const sameShot=seen.size&&c.rows.some(r=>seen.has(shot(r.start)))
    const sameScene=!sameShot&&scenes.some(s=>[anchor,c].every(group=>group.rows.some(r=>s.start<=r.start&&r.start<s.end)))
    if(sameShot||sameScene)automatic.set(id,'Strong similarity to a confirmed face in this '+(sameShot?'shot':'scene'))
  }
  for(const r of related){
    if(r.kind!=='face'||r.score<.98)continue
    consider('F'+r.group,'F'+r.other)
    consider('F'+r.other,'F'+r.group)
  }
  return items.map(c=>automatic.has(c.id)?{...c,automatic:true,name:c.suggestion,reason:automatic.get(c.id)!}:c)
}


// The scanner can reuse a project reference on a new cut. A group number
// alone has no meaning outside its own report. Keep inherited names separate
// from manual labels and never enroll them again on the strength of this guess.
export function carryProjectMatches(items:Candidate[],lab:Lab,links:CastLink[],history:Decision[],
  excluded:string[],source?:Map<string,Set<string>>):Candidate[]{
  const known=new Map(links.filter(l=>l.name&&!l.paused).map(l=>[l.kind+l.id,l.name]))
  const withheld=new Set(history.filter(d=>d.action!=='audit').map(d=>d.id))
  const key=(name:string)=>name.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ')
  const blocked=new Set(excluded.map(key))
  const corroborated=new Set<string>()
  for(const m of lab.index.extras.matches??[]){
    const id='F'+m.group
    const name=known.get(m.kind+m.reference)
    if(m.kind==='face'&&m.score>=.94&&name&&source?.get(id)?.size===1&&source.get(id)?.has(name))corroborated.add(id)
  }
  return items.map(c=>{
    if(c.linked||c.manual||!c.suggestion||!c.ref||withheld.has(c.id)||blocked.has(key(c.suggestion))||
       Object.hasOwn(lab.labels,c.id))return c
    const exact=known.get(c.ref.kind+c.ref.id)===c.suggestion
    if(!exact&&!corroborated.has(c.id))return c
    return {...c,name:c.suggestion,automatic:true,carried:true,
      reason:exact?'Confirmed project reference':'Project match and AAF source frames agree'}
  })
}
