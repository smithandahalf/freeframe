import type {PositionPatch} from './character-archive'
import {otherLookCuts,readLooks,recognitionHistory,restoreReport,type Ticket} from './character-archive'
import {type Appearance,type FaceBox,type Report} from './character-lab'
import {splitSamples,visibleReport} from './recognition'
import type {ReviewFace} from './face-review'

type Sample=[number,number,FaceBox]
export type Look={index:number;ignored?:boolean;outfit:number[];hair?:number[];body?:number[];motion?:number[]}
export type LookState={revision:string;looks:Look[];pending?:{ticket:Ticket;analysis:string;indices:number[]}}
export type Example={name:string;look:Look}
export type Wardrobe={current:Map<string,Look>;prior:Example[]}
const features=['outfit','hair','body','motion'] as const
const detection=(group:number,at:number)=>group+':'+at
const original=(row:Appearance)=>row.sourceGroup??Number(row.id.slice(1))

// Original group and timestamp survive local splits, reordering and corrections.
export function lookSamples(report:Report,rows:Appearance[],done:Look[]=[],positions?:PositionPatch){
  const samples:Sample[]=[]
  const locations=new Map<string,FaceBox>()
  const wanted=new Set<number>()
  const times=new Set<number>()
  for(const r of rows){
    if(r.speaking)continue
    const box=r.box??r.located?.box
    if(!box)continue
    const at=r.box?r.start:r.located!.at
    locations.set(detection(original(r),at),box)
    times.add(at)
  }
  const seen=new Set(done.map(l=>l.index))
  const extras=new Map(positions?.boxes.map(b=>[b.index,b.box]))
  const groups=new Map<number,Sample[]>()
  const ambiguous=new Set<string>()
  const unique=new Set<string>()
  for(const f of report.faces){
    if(!times.has(f.at))continue
    const k=detection(f.group,f.at)
    if(unique.has(k))ambiguous.add(k)
    unique.add(k)
  }
  report.faces.forEach((f,i)=>{
    if(!times.has(f.at))return
    const key=detection(f.group,f.at)
    if(ambiguous.has(key))return
    const box=locations.get(key)
    // Other boxes help the helper reject overlap. Only visible appearances
    // can become examples even when more detections share this frame.
    const location=box??f.box??extras.get(i)
    if(!location)return
    if(box&&!seen.has(i))wanted.add(f.at)
    const group=groups.get(f.at)??[]
    group.push([i,f.at,location])
    groups.set(f.at,group)
  })
  for(const at of wanted){
    const group=groups.get(at)!
    if(samples.length+group.length<=20000)samples.push(...group)
  }
  return samples
}

export async function lookRequest(report:Report,samples:Sample[]){
  const {asset,project,version}=report.job
  const input={schema:1,asset,project,version,seconds:report.seconds,samples}
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(input)))
  return {...input,analysis:Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('')}
}

export function finishLooks(report:Report,state:LookState,result:unknown):LookState{
  const pending=state.pending
  const invalid=()=>Error('Wardrobe results did not match this request. Saved work is unchanged.')
  if(!pending)throw invalid()
  const out=result as {schema:number;asset:string;project:string;version:string;analysis:string;looks:Look[]}
  const {asset,project,version}=report.job
  if(out?.schema!==1||out.asset!==asset||out.project!==project||out.version!==version||
    out.analysis!==pending.analysis||!Array.isArray(out.looks)||out.looks.length>pending.indices.length)throw invalid()
  const widths=new Map<string,number>()
  const expected=new Set(pending.indices)
  const saved=new Map(state.looks.map(l=>[l.index,l]))
  for(const value of out.looks){
    if(!value||!expected.delete(value.index)||!report.faces[value.index])throw invalid()
    const look:Look={index:value.index,outfit:[]}
    for(const feature of features){
      const h=value[feature]
      if(h===undefined&&feature!=='outfit')continue
      if(!Array.isArray(h)||h.length!==(feature==='outfit'?56:16)||h.some(n=>!Number.isFinite(n)||n<0||n>1)||
        Math.abs(h.reduce((a,b)=>a+b,0)-1)>.01||widths.has(feature)&&widths.get(feature)!==h.length)throw invalid()
      widths.set(feature,h.length)
      look[feature]=h
    }
    if(!saved.has(value.index))saved.set(value.index,look)
  }
  return {revision:crypto.randomUUID(),looks:[...saved.values()]}
}

export function lookIndex(report:Report,looks:Look[],includeIgnored=false){
  const map=new Map<string,Look>()
  for(const look of looks){
    if(look.ignored&&!includeIgnored)continue
    const f=report.faces[look.index]
    if(f)map.set(detection(f.group,f.at),look)
  }
  return map
}
export function lookFor(index:Map<string,Look>,entry:ReviewFace){
  return index.get(detection(original(entry.row),entry.at))
}

// Read other cuts under the same account and project. Resolve the current
// decisions each time instead of caching a person's name against a descriptor.
export async function previousLooks(owner:string,project:string,current:string){
  const examples:Example[]=[]
  for(const id of await otherLookCuts(owner,project,current)){
    const [user,p,asset,version]=JSON.parse(id)
    if(user!==owner||project!==p)continue
    const archive=await restoreReport(id,{asset,project,version})
    if(!archive)continue
    const state=await readLooks(id,archive)
    if(!state?.looks.length)continue
    const history=await recognitionHistory(id,archive)
    const report=visibleReport(splitSamples(archive.report,archive.labels),history)
    const index=lookIndex(archive.report,state.looks)
    const blocked=new Set(history.filter(d=>d.action==='mixed'||d.action==='later').map(d=>d.id))
    for(const f of report.faces){
      const group='F'+f.group
      const name=archive.labels[group]?.trim()
      const look=index.get(detection(f.sourceGroup??f.group,f.at))
      if(name&&look&&!blocked.has(group))examples.push({name,look})
    }
  }
  return examples
}

function intersection(a:number[],b:number[]){
  if(a.length!==b.length)return 0
  let sum=0
  for(let i=0;i<a.length;i++)sum+=Math.min(a[i],b[i])
  return sum
}

export function lookSupport(a:Look,b:Look){
  const outfit=intersection(a.outfit,b.outfit)
  if(outfit<.83)return
  const cues:string[]=[]
  for(const k of ['hair','body','motion'] as const){
    if(a[k]&&b[k]&&intersection(a[k],b[k])>=.85)cues.push(k==='body'?'silhouette':k)
  }
  return {outfit,cues}
}

// Index local anchors once. Searching every sighting in a longplay for
// every face would make the character panel slow after each correction.
export function wardrobeMatcher(wardrobe:Wardrobe,anchors:Map<string,ReviewFace[]>,normalize:(s:string)=>string){
  const nearby=new Map<ReviewFace['scene']|string,Example[]>()
  const byName=new Map<string,Example[]>()
  function remember(example:Example){
    const key=normalize(example.name)
    const examples=byName.get(key)??[]
    if(examples.length<32&&!examples.some(e=>intersection(e.look.outfit,example.look.outfit)>.96))examples.push(example)
    byName.set(key,examples)
  }
  for(const list of anchors.values())for(const r of list){
    const look=lookFor(wardrobe.current,r)
    // An individual correction applies to this appearance only. Its outfit
    // must not seed guesses for other detector groups.
    if(!look||!r.anchor||r.row.sourceGroup!=null)continue
    const example={name:r.anchor,look}
    remember(example)
    for(const key of [r.scene,r.clip]){
      if(!key)continue
      const rows=nearby.get(key)??[]
      rows.push(example)
      nearby.set(key,rows)
    }
  }
  for(const e of wardrobe.prior)remember(e)
  return (entry:ReviewFace,names:Iterable<string>)=>{
    const target=lookFor(wardrobe.current,entry)
    const votes=new Map<string,{score:number;why:string;independent:boolean}>()
    if(!target)return votes
    function consider(example:Example,near:boolean){
      const name=normalize(example.name)
      const match=lookSupport(target!,example.look)
      if(!match)return
      const independent=near&&match.outfit>=.9&&match.cues.length>=1
      const score=independent?3:match.cues.length?2:1
      if((votes.get(name)?.score??0)>=score)return
      votes.set(name,{score,why:['Similar wardrobe',...match.cues].join(' + '),independent})
    }
    for(const key of [entry.scene,entry.clip])for(const e of nearby.get(key)??[])consider(e,true)
    for(const key of names)for(const e of byName.get(key)??[])consider(e,false)
    return votes
  }
}

// Same-scene differences are review prompts. Lighting and occlusion can
// change the measured colors even when a character never changes clothes.
export function sceneLooks(entries:ReviewFace[],wardrobe:Wardrobe){
  const groups=new Map<ReviewFace['scene'],ReviewFace[]>()
  for(const entry of entries){
    const list=groups.get(entry.scene)??[]
    list.push(entry)
    groups.set(entry.scene,list)
  }
  return [...groups].map(([scene,rows])=>{
    rows.sort((a,b)=>a.at-b.at)
    const first=lookFor(wardrobe.current,rows[0])!
    const different=!!scene&&rows.some(r=>intersection(first.outfit,lookFor(wardrobe.current,r)!.outfit)<.55)
    return {scene,rows,different}
  }).sort((a,b)=>a.rows[0].at-b.rows[0].at)
}
