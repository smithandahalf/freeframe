import {recordClock,recordFrameAt,type SourceBase} from './record-clock'
import type { Picture } from './scene-identity'
import type { Appearance } from './character-lab'
import type { CastLink } from './character-archive'

export type SourceRange={clip:string;rate:number;first:number;last:number}
export type Anchor=SourceRange & {ref:string}

// A picture edit can only suggest a face. Skip unknown rates, cuts straddled
// by a detection, multi-face shots, and incomplete final edit ranges.
export function sourceRanges(groups:[string,Appearance[]][],picture?:Picture|null,clock?:SourceBase|null){
  const ranges=new Map<string,SourceRange[]>()
  if(!picture?.cut_src||!picture.cut_points||!clock?.fps||!picture.fps||recordClock(picture,clock).assumed)return ranges
  const cuts=picture.cut_points
  const frame=(time:number)=>recordFrameAt(time,picture,clock,picture.frame_offset??0)
  const shots=new Map<number,Map<string,SourceRange[]>>()
  for(const [id,rows] of groups){
    if(!id.startsWith('F'))continue
    for(const row of rows){
      const start=frame(row.start),end=frame(row.end)
      let lo=0,hi=cuts.length
      while(lo<hi){const m=(hi+lo)>>>1;if(cuts[m]<=start)lo=m+1;else hi=m}
      for(let i=Math.max(0,lo-1);i+1<cuts.length&&cuts[i]<=end;i++){
        const people=shots.get(i)??new Map<string,SourceRange[]>()
        shots.set(i,people)
        const spans=people.get(id)??[]
        people.set(id,spans)
        const src=picture.cut_src[i],clip=picture.cut_clips?.[i]?.trim()
        if(!src||!src[1]||!clip||!Number.isSafeInteger(src[0])||src[0]<0||src[1]<=0||
          start<cuts[i]||end>=cuts[i+1]||end-start<3)continue
        const source=(n:number)=>src[0]+Math.round((n-cuts[i])*src[1]!/picture.fps)
        spans.push({clip,rate:src[1],first:source(start),last:source(end)})
      }
    }
  }
  for(const people of shots.values())if(people.size===1){
    for(const [id,spans] of people){
      const list=ranges.get(id)??[]
      list.push(...spans)
      ranges.set(id,list)
    }
  }
  return ranges
}
export function sourceHints(ranges:Map<string,SourceRange[]>,anchors:Anchor[],links:CastLink[]){
  const names=new Map(links.filter(l=>l.kind==='face'&&l.name).map(l=>[l.id,l.name]))
  const byClip=new Map<string,Anchor[]>()
  for(const a of anchors){
    if(!names.has(a.ref))continue
    const list=byClip.get(a.clip)??[]
    list.push(a)
    byClip.set(a.clip,list)
  }
  const matches=new Map<string,Set<string>>()
  for(const [id,spans] of ranges)for(const s of spans)for(const a of byClip.get(s.clip)??[]){
    if(a.rate!==s.rate||Math.min(a.last,s.last)-Math.max(a.first,s.first)<3)continue
    const found=matches.get(id)??new Set<string>()
    found.add(names.get(a.ref)!)
    matches.set(id,found)
  }
  return matches
}
