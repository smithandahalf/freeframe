import type { TranscriptSegment } from './transcripts'

export type Scope = {project:string; asset:string; version:string; origin:string; revision:string}
export type Decision = {
  i:number; start:number; end:number; text:string; speaker:string; locked:boolean
  level:'high'|'medium'|'low'; name:string|null; possible:string|null
  support:string[]; conflicts:string[]; flags:string[]; presence:string[]; motion:string[]
  voice:string|null; script:string|null
}
export function manifest(scope:Scope, segments:TranscriptSegment[]) {
  return {...scope,segments:segments.map(({start,end,text,speaker,speaker_manual,speaker_confidence})=>
    ({start,end,text,speaker,speaker_manual,speaker_confidence}))}
}

export function validateStudio(report:Scope & {schema:string;rows:Decision[]}, scope:Scope, segments:TranscriptSegment[]) {
  if(!report || report.schema!=='studio-review-1' || !scope.revision ||
    report.origin!==scope.origin || report.project!==scope.project || report.asset!==scope.asset ||
    report.version!==scope.version || report.revision!==scope.revision ||
    !Array.isArray(report.rows) || report.rows.length!==segments.length || report.rows.length>50000)
    throw Error('Wrong server, cut or transcript revision. Export a fresh job.')
  const label=(v:unknown)=>typeof v==='string' && !!v.trim() && v.length<=160 && !/[\u0000-\u001f]/.test(v)
  const list=(v:unknown)=>Array.isArray(v) && v.length<=100 && v.every(label)
  const queue:Decision[]=[]
  report.rows.forEach((r,i)=>{
    const s=segments[i]
    if(!r || r.i!==i || r.start!==s.start || r.end!==s.end || r.text!==s.text ||
      r.speaker!==(s.speaker||'') || r.locked!==(s.speaker_manual===true || s.speaker_confidence===1))
      throw Error('Transcript changed. Export a fresh job.')
    if(r.locked)return
    if(![r.support,r.conflicts,r.flags,r.presence,r.motion].every(list) ||
      ![r.voice,r.script].every(v=>v===null||label(v)) ||
      !(r.level==='high' && label(r.name) && r.possible===null && r.support.includes('voice') &&
          r.voice===r.name && !r.conflicts.length ||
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
