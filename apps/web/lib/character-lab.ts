import type { TranscriptSegment } from './transcripts'

export type Job = {project:string; asset:string; version:string; spans:number[][]}
export type FaceBox = [number,number,number,number]
type Face = {sourceGroup?:number; box?:FaceBox; group:number; at:number; mouth?:number}
type Voice = {sourceGroup?:number; group:number; start:number; end:number}
type Detection = {kind:'face'|'voice';group:number}
type Extras = {
  portraits?:{group:number;at:number;jpeg:string}[]
  references?:(Detection & {id:string})[]
  related?:(Detection & {other:number;score:number})[]
  matches?:(Detection & {reference:string;score:number})[]
}
export type Report = Extras & {schema:1; job:Job; seconds:number; voiceEnabled:boolean; faces:Face[]; voices:Voice[]}
export type Labels = Record<string,string>
export type Appearance = {located?:{at:number;box:FaceBox};clip?:Voice; sourceGroup?:number; box?:FaceBox; id:string; start:number; end:number; speaking:boolean}

export function validate(r:Report, job:Job) {
  if (r?.schema !== 1 || r.job?.asset !== job.asset || r.job?.project !== job.project ||
    r.job?.version !== job.version || JSON.stringify(r.job?.spans) !== JSON.stringify(job.spans))
    throw Error('This report belongs to another cut or the transcript has changed.')
  const validBox=(b:FaceBox)=>Array.isArray(b)&&b.length===4&&b.every(n=>Number.isFinite(n)&&n>=0)&&
    b[2]>0&&b[3]>0&&b[0]+b[2]<=1.00001&&b[1]+b[3]<=1.00001
  const time = (t:number)=>Number.isFinite(t) && t >= 0 && t <= r.seconds + .5
  const group = (g:number)=>Number.isSafeInteger(g) && g>=0
  if (!Number.isFinite(r.seconds) || r.seconds<=0 || typeof r.voiceEnabled !== 'boolean' ||
    !Array.isArray(r.faces) || !Array.isArray(r.voices) || r.faces.length>350000 || r.voices.length>100000 ||
    !r.faces.every(f=>time(f.at)&&(f.box===undefined||validBox(f.box))&&group(f.group)&&(f.mouth==null||Number.isFinite(f.mouth))) ||
    !r.voices.every(v=>group(v.group)&&time(v.start)&&time(v.end)&&v.end>v.start)) throw Error('Invalid character report.')
  const token=(id:string)=>typeof id==='string' && /^[0-9a-f]{32}$/.test(id)
  const detection=(d:Detection)=>group(d.group)&&(d.kind==='face'||d.kind==='voice')
  for(const list of [r.portraits,r.references,r.related,r.matches]){
    if(list!==undefined && (!Array.isArray(list)||list.length>100000))throw Error('Invalid character evidence.')
  }
  if(r.references?.some(d=>!detection(d)||!token(d.id)) ||
    r.matches?.some(d=>!detection(d)||!token(d.reference)||!Number.isFinite(d.score)) ||
    r.related?.some(d=>!detection(d)||!group(d.other)||!Number.isFinite(d.score)) ||
    r.portraits?.some(d=>!group(d.group)||!time(d.at)||typeof d.jpeg!=='string'||d.jpeg.length>131072||!/^\/9j\/[A-Za-z0-9+/]*={0,2}$/.test(d.jpeg)))
    throw Error('Invalid character evidence.')
  return r
}

export async function unlock(file:File,code:string,job:Job) {
  if(file.size>32*1024*1024 || file.size<29) throw Error('Invalid report size.')
  if(!globalThis.crypto?.subtle) throw Error('Use a secure connection to open this report.')
  const bytes=new Uint8Array(await file.arrayBuffer())
  let data:ArrayBuffer
  try {
    const key=await crypto.subtle.importKey('raw',Uint8Array.from(atob(code.trim()),c=>c.charCodeAt(0)), 'AES-GCM',false,['decrypt'])
    data=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12)},key,bytes.slice(12))
  } catch {throw Error('Cannot unlock this report. Check the code and file.')}
  try {return validate(JSON.parse(new TextDecoder().decode(data)),job)}
  finally {new Uint8Array(data).fill(0)}
}

// A local face cluster is evidence of presence. Count mouth movement only
// across adjacent samples within a line. A static face is never a speaker cue.
export function indexReport(r:Report) {
  const faces=[...r.faces].sort((a,b)=>a.at-b.at)
  const voices=[...r.voices].sort((a,b)=>a.start-b.start)
  const appearances:Appearance[]=voices.map(v=>({clip:v,sourceGroup:v.sourceGroup,id:'V'+v.group,start:v.start,end:v.end,speaking:true}))
  const tails=new Map<number,Appearance>()
  for (const f of faces) {
    const last=tails.get(f.group)
    if(last && f.at-last.end<.55){
      last.end=f.at
      if(!last.box&&!last.located&&f.box)last.located={at:f.at,box:f.box}
    }
    else {
      const a:Appearance={...(f.box?{box:f.box}:{}),id:'F'+f.group,start:f.at,end:f.at,speaking:false}
      if(f.sourceGroup!=null)a.sourceGroup=f.sourceGroup
      tails.set(f.group,a)
      appearances.push(a)
    }
  }
  appearances.sort((a,b)=>a.start-b.start)
  // The scan uses media time. Rebuild only line evidence if this same
  // version gets different transcript boundaries, never reuse line indices.
  const align=(spans:Job['spans'])=>alignLines(faces,voices,spans)
  const lines=align(r.job.spans)
  let last=-1
  const ends=appearances.map(a=>(last=Math.max(last,a.end)))
  const extras:Extras={portraits:r.portraits,references:r.references,related:r.related,matches:r.matches}
  return {appearances,lines,ends,extras,align}
}

function alignLines(faces:Face[],voices:Voice[],spans:Job['spans']){
  const lines=spans.map(([start,end])=>{
    let lo=0,hi=faces.length
    while(lo<hi){const mid=(lo+hi)>>>1;if(faces[mid].at<start)lo=mid+1;else hi=mid}
    const motion=new Map<number,{at:number;mouth:number;delta:number;n:number}>()
    for(let i=lo;i<faces.length&&faces[i].at<end;i++){
      const f=faces[i]
      if(f.mouth==null)continue
      const m=motion.get(f.group)
      const adjacent=m && f.at-m.at<=.24
      motion.set(f.group,{at:f.at,mouth:f.mouth,n:(m?.n??0)+(adjacent?1:0),
        delta:(m?.delta??0)+(m && adjacent?Math.min(.35,Math.abs(m.mouth-f.mouth)):0)})
    }
    const moving=Array.from(motion).filter(([,m])=>m.n>=3 && m.delta/m.n>.055).map(([id])=>'F'+id)
    return {start,end,moving,voices:new Set<string>(),concurrent:false}
  })
  const order=[...lines].sort((a,b)=>a.start-b.start)
  // Even a single diarized cluster can cover two simultaneous lines.
  // Detect meaningful overlap without treating a J/L picture cut as dialogue.
  let longest:typeof lines[number]|undefined
  for(const line of order){
    if(line.end-line.start<.15)continue
    if(longest && longest.end-line.start>=.15)line.concurrent=longest.concurrent=true
    if(!longest || line.end>longest.end)longest=line
  }
  let vi=0,live:Voice[]=[]
  for(const line of order){
    live=live.filter(v=>v.end>line.start)
    while(vi<voices.length && voices[vi].start<line.end)live.push(voices[vi++])
    for(const v of live){
      const overlap=Math.min(v.end,line.end)-Math.max(v.start,line.start)
      if(overlap>0 && overlap>=Math.min(.15,(line.end-line.start)*.25)) line.voices.add('V'+v.group)
    }
  }
  return lines
}

export type Evidence = ReturnType<typeof indexReport>['lines'][number]
type Confidence = 'high'|'medium'|'low'|'review'|'confirmed'|'none'
type Proposal = {name:string; why:string; confidence:Confidence; review:boolean; evidence:string[]}

const normalize = (s:string) => s.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ')
const dialogue = (text:string) => normalize(text).replace(/[^\p{L}\p{N}]+/gu,' ').trim()

// Match independently supplied screenplay dialogue in memory. Repeated or
// short cues cannot safely disambiguate a speaker in a recut.
export function screenplayIndex(doc:unknown) {
  const matches = new Map<string,string>()
  const rows = Array.isArray(doc) ? doc : (doc as {elements?:unknown} | null)?.elements
  if(!Array.isArray(rows) || !rows.length || rows.length>100000)throw Error('Invalid dialogue file')
  let cue='', omitted=false
  for(const row of rows) {
    if(!row || typeof row.text!=='string')throw Error('Invalid dialogue entry')
    if(row.type==='scene'){omitted=Boolean(row.omitted); cue=''; continue}
    if(omitted)continue
    if(row.type==='character'){cue=row.text.replace(/\s*\([^)]*\)\s*$/,'').trim(); continue}
    if(row.type==='parenthetical')continue
    if(row.type && row.type!=='dialogue'){cue=''; continue}
    const speaker=typeof row.speaker==='string' ? row.speaker.trim() : cue
    const key=dialogue(row.text)
    if(!speaker || speaker.length>80 || key.split(' ').length<4)continue
    matches.set(key,matches.has(key)?'':speaker)
  }
  if(!matches.size)throw Error('No usable dialogue')
  return matches
}

export function confirmed(s:TranscriptSegment) {
  return s.speaker_manual===true || s.speaker_confidence===1
}

export function suggest(s:TranscriptSegment,e:Evidence,labels:Labels,script?:Map<string,string>):Proposal {
  const voices=[...e.voices]
  const voice=voices.length===1 ? labels[voices[0]]?.trim() : ''
  const face=e.moving.length===1 ? labels[e.moving[0]]?.trim() : ''
  const existing=s.speaker?.trim()
  const match=script?.get(dialogue(s.text))
  const evidence:string[]=[]
  for(const id of voices)evidence.push('Voice '+id+' · '+(labels[id]?.trim()||'unlabeled'))
  for(const id of e.moving)evidence.push('Mouth motion '+id+' · '+(labels[id]?.trim()||'unlabeled'))
  if(existing)evidence.push('Transcript · '+existing)
  if(match)evidence.push('Script · '+match)
  if(match==='')evidence.push('Repeated script dialogue')
  const overlap=voices.length>1 || e.moving.length>1 || e.concurrent
  const conflict=new Set([voice,face,existing,match].filter((x):x is string=>Boolean(x)).map(normalize)).size>1
  const review=Boolean(overlap || conflict)
  if(confirmed(s))return {name:'',why:'Confirmed',confidence:'confirmed',review,evidence}
  if(review)return {name:'',why:overlap?'Overlap · review':'Conflicting speakers · review',confidence:'review',review,evidence}

  // Voice is sufficient off screen. A silent visible face is never a candidate.
  // A screenplay match and existing attribution may have the same origin.
  const name=voice || face || match || ''
  if(!name)return {name:'',why:'Unassigned',confidence:'none',review:false,evidence}
  const context=Boolean(match || existing)
  const confidence:Confidence=voice ? (face || context ? 'high':'medium') : face && context ? 'medium':'low'
  const why=voice ? (face?'Voice + mouth motion':context?'Voice + dialogue':'Voice only')
    : face ? (context?'Mouth motion + dialogue':'Mouth motion only') : 'Script only'
  return {name,why,confidence,review:confidence==='low',evidence}
}

// Vote using existing speaker assignments across several different lines.
// The vote is only a hint until the editor links this group to a name.
export function hints(segments:TranscriptSegment[], lines:Evidence[]) {
  const votes=new Map<string, Map<string,number>>()
  lines.forEach((l,i)=>{
    const s=segments[i]
    if(l.concurrent || !s?.speaker || (s.speaker_confidence??0)<.75 || l.voices.size>1 || l.moving.length>1)return
    for(const id of [...l.voices,...l.moving]){
      const v=votes.get(id)??new Map<string,number>()
      v.set(s.speaker,(v.get(s.speaker)??0)+1)
      votes.set(id,v)
    }
  })
  const out:Labels={}
  votes.forEach((v,id)=>{
    const best=[...v].sort((a,b)=>b[1]-a[1])[0]
    if(best[1]>=2 && best[1]/[...v.values()].reduce((a,b)=>a+b,0)>=.75)out[id]=best[0]
  })
  return out
}

export function screenCast(lab:{labels:Labels;index:ReturnType<typeof indexReport>}|null,start:number,end:number){
  if(!lab)return []
  const shots=lab.index.appearances
  let lo=0,hi=shots.length
  while(lo<hi){const mid=(lo+hi)>>>1;if(shots[mid].start<end)lo=mid+1;else hi=mid}
  const found=new Set<string>()
  for(let i=lo-1;i>=0 && lab.index.ends[i]>=start;i--){
    const a=shots[i], name=lab.labels[a.id]?.trim()
    if(!a.speaking && a.end>=start && name)found.add(name)
  }
  return [...found]
}
