import type { TranscriptSegment } from './transcripts'

export type Scope = {project:string; asset:string; version:string; origin:string; revision:string}
export type Decision = {
  i:number; start:number; end:number; text:string; speaker:string; locked:boolean
  level:'high'|'medium'|'low'; name:string|null; possible:string|null
  support:string[]; conflicts:string[]; flags:string[]; presence:string[]; motion:string[]
  voice:string|null; script:string|null
  voiceMatch:{score:number;gap:number|null;references:number}|null
  scriptMatch:{similarity:number;scene:boolean;neighbors:number}|null
  cleanSeconds:number; groups:number[]
}
export type SceneContext = {start:number;end:number;scene:string}
export function timingJob(scope:Scope,segments:TranscriptSegment[]) {
  return {...scope,spans:segments.map(s=>[s.start,s.end])}
}
export function manifest(scope:Scope, segments:TranscriptSegment[], scenes:SceneContext[]=[]) {
  return {...scope,segments:segments.map(({start,end,text,speaker,speaker_manual,speaker_confidence,scene})=>{
    // Never guess across a cut, in a gap, or when two scene rows overlap.
    if(scene==null || scene===''){
      const hits=scenes.filter(r=>r.start<end && r.end>start)
      const row=hits[0]
      scene=hits.length===1 && row.start<=start && end<=row.end && row.scene ? row.scene : undefined
    }
    return {start,end,text,speaker,speaker_manual,speaker_confidence,scene}
  })}
}

const bounded=(n:number,min:number,max:number)=>Number.isFinite(n)&&n>=min&&n<=max
function diagnostics(r:Decision) {
  const v=r.voiceMatch, s=r.scriptMatch
  return (r.voice===null ? v===null : !!v && bounded(v.score,-1,1) &&
    (v.gap===null || bounded(v.gap,0,2)) && Number.isSafeInteger(v.references) && v.references>0) &&
    (r.script===null ? s===null : !!s && bounded(s.similarity,0,1) && typeof s.scene==='boolean' &&
     Number.isInteger(s.neighbors) && bounded(s.neighbors,0,2)) &&
    bounded(r.cleanSeconds,0,r.end-r.start+.000501) && Array.isArray(r.groups) &&
    r.groups.length<=100 && r.groups.every((x,i)=>Number.isSafeInteger(x)&&x>=0&&(!i||x>r.groups[i-1]))
}

// Mirror identify.clean_span for every line in one sweep. Keep the
// longest uninterrupted interval, never the sum of disjoint fragments.
// Locked lines still occupy time. A zero-length entry splits at its point.
export function cleanDurations(segments:TranscriptSegment[]) {
  const events:{time:number;line:number;start:boolean}[]=[]
  segments.forEach(({start,end},line)=>{
    if(!Number.isFinite(start)||!Number.isFinite(end)||end<start)throw Error('Check the transcript line start and end times.')
    events.push({time:start,line,start:true},{time:end,line,start:false})
  })
  events.sort((a,b)=>a.time-b.time)
  const active=new Set<number>()
  const durations=new Float64Array(segments.length)
  let previous=0
  for(const e of events){
    if(active.size===1 && previous<e.time){
      const only=active.values().next().value
      if(only!==undefined)durations[only]=Math.max(durations[only],e.time-previous)
    }
    if(e.start)active.add(e.line)
    else active.delete(e.line)
    previous=e.time
  }
  return durations
}

// Python uses NFKC, default full case folding, then Unicode word tokens.
// Per-code-point casing avoids contextual final sigma. Dotless i, capital
// sharp S and Cherokee have different default folds from upper then lower.
export function speakerWords(name:string) {
  let folded=''
  for(const ch of name.normalize('NFKC')){
    if(ch==='ı')folded+=ch
    else if(ch==='ẞ')folded+='ss'
    else if(/\p{Script=Cherokee}/u.test(ch))folded+=ch.toUpperCase()
    else folded+=ch.toUpperCase().toLowerCase()
  }
  return folded.match(/[\p{L}\p{N}_]+/gu)?.join(' ')
}

// Compare actual cues rather than trusting a reported list of conflicts.
// Presence alone has no bearing on who is speaking.
function consistentHigh(r:Decision,seconds:number) {
  const v=r.voiceMatch
  if(!v || !r.name || r.voice!==r.name || r.conflicts.length || r.motion.length>1 ||
     r.flags.some(f=>f!=='simultaneous lines' && f!=='ambiguous speech boundaries'))return false
  const target=speakerWords(r.name)
  if(!target)return false
  const sources=[['voice',r.voice],['script',r.script],['transcript',r.speaker],['motion',r.motion[0]]] as const
  const used=sources.filter(([,name])=>!!name)
  if(used.length!==r.support.length || used.some(([kind,name])=>
    !r.support.includes(kind) || !name || speakerWords(name)!==target))return false
  // On a cropped interval the classifier reassesses motion separately.
  // A reliable short match need not be visible across the full line.
  if(seconds===r.end-r.start && r.motion.some(name=>!r.presence.includes(name)))return false
  const gap=v.gap??0
  const strong=v.score>=.45 && gap>=.085 && seconds>=.85
  const corroborated=used.length>=2 && v.score>=.33 && gap>=.08 && seconds>=.7
  const overlap=seconds<r.end-r.start-.15
  if(overlap!==r.flags.includes('simultaneous lines'))return false
  return v.references>=2 && (strong || corroborated) &&
    (r.groups.length===1 || (corroborated && seconds>=1.2)) &&
    (!overlap || (corroborated && v.score>=.50 && gap>=.14))
}

export function validateStudio(report:Scope & {schema:string;rows:Decision[]}, scope:Scope, segments:TranscriptSegment[]) {
  if(report?.schema==='studio-review-1')throw Error('This report lacks evidence details. Export both files again and rerun the updated Studio helper.')
  if(!report || report.schema!=='studio-review-2' || !scope.revision ||
    report.origin!==scope.origin || report.project!==scope.project || report.asset!==scope.asset ||
    report.version!==scope.version || report.revision!==scope.revision ||
    !Array.isArray(report.rows) || report.rows.length!==segments.length || report.rows.length>50000)
    throw Error('Wrong server, cut or transcript revision. Download new scan instructions.')
  const label=(v:unknown)=>typeof v==='string' && !!v.trim() && v.length<=160 && !/[\u0000-\u001f]/.test(v)
  const list=(v:unknown)=>Array.isArray(v) && v.length<=100 && v.every(label)
  const clean=cleanDurations(segments)
  const queue:Decision[]=[]
  report.rows.forEach((r,i)=>{
    const s=segments[i]
    if(!r || r.i!==i || r.start!==s.start || r.end!==s.end || r.text!==s.text ||
      r.speaker!==(s.speaker||'') || r.locked!==(s.speaker_manual===true || s.speaker_confidence===1))
      throw Error('Transcript changed. Download new scan instructions.')
    if(r.locked)return
    if(![r.support,r.conflicts,r.flags,r.presence,r.motion].every(list) ||
      ![r.voice,r.script].every(v=>v===null||label(v)) ||
      // Only the diagnostic is rounded. Thresholds use exact transcript time.
      !diagnostics(r) || Math.abs(r.cleanSeconds-clean[i])>.000500001 ||
      !(r.level==='high' && label(r.name) && r.possible===null && consistentHigh(r,clean[i]) ||
        r.level==='medium' && r.name===null && label(r.possible) ||
        r.level==='low' && r.name===null && r.possible===null))
      throw Error('Invalid Studio evidence.')
    queue.push(r)
  })
  return queue
}

export async function openStudio(file:File, code:string, scope:Scope, segments:TranscriptSegment[]) {
  if(file.size<29 || file.size>32*1024*1024)throw Error('Invalid Studio report size.')
  if(!globalThis.crypto?.subtle)throw Error('Use HTTPS to unlock the report.')
  const bytes=new Uint8Array(await file.arrayBuffer())
  let plain:ArrayBuffer
  try {
    const raw=Uint8Array.from(atob(code.trim()),c=>c.charCodeAt(0))
    if(raw.length!==32)throw Error()
    const key=await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['decrypt'])
    plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12)},key,bytes.slice(12))
  } catch {throw Error('Check the report and its key.')}
  try {return validateStudio(JSON.parse(new TextDecoder().decode(plain)),scope,segments)}
  finally {new Uint8Array(plain).fill(0)}
}
