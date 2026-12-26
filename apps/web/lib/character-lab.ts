import type { TranscriptSegment } from './transcripts'

export type Job = {project:string; asset:string; version:string; spans:number[][]}
type Face = {group:number; at:number; mouth?:number}
type Voice = {group:number; start:number; end:number}
export type Report = {schema:1; job:Job; seconds:number; voiceEnabled:boolean; faces:Face[]; voices:Voice[]}
export type Labels = Record<string,string>
export type Appearance = {id:string; start:number; end:number; speaking:boolean}

export function validate(r:Report, job:Job) {
  if (r?.schema !== 1 || r.job?.asset !== job.asset || r.job?.project !== job.project ||
    r.job?.version !== job.version || JSON.stringify(r.job?.spans) !== JSON.stringify(job.spans))
    throw Error('This report belongs to a different cut or its line timings have changed.')
  const time = (t:number)=>Number.isFinite(t) && t >= 0 && t <= r.seconds + .5
  const group = (g:number)=>Number.isSafeInteger(g) && g>=0
  if (!Number.isFinite(r.seconds) || r.seconds<=0 || typeof r.voiceEnabled !== 'boolean' ||
    !Array.isArray(r.faces) || !Array.isArray(r.voices) || r.faces.length>350000 || r.voices.length>100000 ||
    !r.faces.every(f=>time(f.at)&&group(f.group)&&(f.mouth==null||Number.isFinite(f.mouth))) ||
    !r.voices.every(v=>group(v.group)&&time(v.start)&&time(v.end)&&v.end>v.start)) throw Error('Invalid timing data.')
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
  const appearances:Appearance[]=voices.map(v=>({id:'V'+v.group,start:v.start,end:v.end,speaking:true}))
  const tails=new Map<number,Appearance>()
  for (const f of faces) {
    const last=tails.get(f.group)
    if(last && f.at-last.end<.55) last.end=f.at
    else {
      const a={id:'F'+f.group,start:f.at,end:f.at,speaking:false}
      tails.set(f.group,a)
      appearances.push(a)
    }
  }
  appearances.sort((a,b)=>a.start-b.start)
  const lines=r.job.spans.map(([start,end])=>{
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
    return {start,end,moving,voices:new Set<string>()}
  })
  const order=[...lines].sort((a,b)=>a.start-b.start)
  let vi=0,live:Voice[]=[]
  for(const line of order){
    live=live.filter(v=>v.end>line.start)
    while(vi<voices.length && voices[vi].start<line.end)live.push(voices[vi++])
    for(const v of live){
      const overlap=Math.min(v.end,line.end)-Math.max(v.start,line.start)
      if(overlap>0 && overlap>=Math.min(.15,(line.end-line.start)*.25)) line.voices.add('V'+v.group)
    }
  }
  let last=-1
  const ends=appearances.map(a=>(last=Math.max(last,a.end)))
  return {appearances,lines,ends}
}

export type Evidence = ReturnType<typeof indexReport>['lines'][number]
export function suggest(s:TranscriptSegment,e:Evidence,labels:Labels) {
  if(s.speaker && s.speaker_confidence===1) return {name:'',why:'Confirmed'}
  const voices=[...e.voices]
  if(voices.length>1 || e.moving.length>1)return {name:'',why:'Overlap · review'}
  const voice=labels[voices[0]]?.trim(), face=labels[e.moving[0]]?.trim()
  if(voice && face && voice!==face)return {name:'',why:'Voice and picture disagree'}
  const name=voice || face || ''
  if(!name)return {name:'',why:'Unassigned'}
  if(s.speaker && s.speaker!==name)return {name,why:'Check existing speaker'}
  return {name,why:voice && face?'Voice + mouth motion':voice?'Voice only':'Mouth motion only'}
}

// Vote using existing speaker assignments across several different lines.
// The vote is only a hint until the editor links this group to a name.
export function hints(segments:TranscriptSegment[], lines:Evidence[]) {
  const votes=new Map<string, Map<string,number>>()
  lines.forEach((l,i)=>{
    const s=segments[i]
    if(!s?.speaker || (s.speaker_confidence??0)<.75 || l.voices.size>1 || l.moving.length>1)return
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
