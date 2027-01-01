import type { CutDiff, DiffEvent } from './cut-diff'
import { eventName, trimText } from './cut-diff'
import type { Cue } from './cue-sheet'
import type { VfxShot } from './vfx'
import type { Delivery } from './vfx-deliveries'
import type { TranscriptSegment } from './transcripts'
import type { AdrLine } from './adr'
import type { Row } from '@/components/editorial/continuity-table'
import type { Comment } from '@/types'

type Cut = CutDiff['to']
type Evidence = {
  before?: TranscriptSegment[]
  after?: TranscriptSegment[]
  shots?: VfxShot[]
  deliveries?: Delivery[]
  oldMusic?: Cue[]
  music?: Cue[]
  adr?: AdrLine[]
  scenes?: Row[]
  notes?: Comment[]
}
export function span(c: Cut, e: DiffEvent) {
  const seconds = (frame: number) => (frame - c.start_frame + (c.frame_offset ?? 0)) / c.fps
  return [seconds(e.rec_in), seconds(e.rec_out)] as const
}
function overlaps(a: number, b: number, x: number, y: number) {
  return a < y && b > x
}
export function checkShot(s: VfxShot, shots: VfxShot[], deliveries?: Delivery[], fps?: number) {
  const flags: string[] = []
  if (!s.shot_id.trim()) flags.push('Missing shot ID')
  if (shots.some(v=>v!==s && !v.hidden && v.shot_id===s.shot_id)) flags.push('Repeated ID · check reuse')
  if (!s.source || s.source.missing) flags.push('Verify source')
  if (s.source?.recut) flags.push('Source recut')
  if (s.source?.speed) flags.push('Speed effect')
  if (s.source?.short) flags.push('Short source')
  else if (s.source && !s.source.missing) flags.push('Verify source limits')
  if (/^(approved|final)$/i.test(s.status)) flags.push('Approved shot · review change')
  if (!deliveries) return [...flags, 'Delivery coverage unknown']
  const versions=deliveries.filter(d=>d.shot_id===s.shot_id)
  if (!versions.length) return [...flags,'No delivery']
  const latest=versions.slice().sort((a,b)=>(b.version??-1)-(a.version??-1) || (b.created_at??'').localeCompare(a.created_at??''))[0]
  if (/^(approved|final)$/i.test(latest.status)) flags.push('Approved delivery · recheck')
  else if (versions.some(d=>['approved','final'].includes(d.status))) flags.push('Newer delivery awaiting approval')
  for(const check of latest.checks??[]) if(check.ok===false) flags.push(check.text)
  if (versions.filter(v=>v.version===latest.version).length>1) return [...flags,'Verify delivery version']
  // AAF cut rates can be nominal integers. Preserve the fractional
  // delivery rate for source timecode while comparing frame counts here.
  const nominal = fps && [24,30,60].includes(fps) && latest.fps && Math.abs(latest.fps-fps*1000/1001)<.001
  if (fps && !nominal && (!latest.fps || Math.abs(latest.fps-fps)>0.02)) return [...flags,'Verify delivery frame rate']
  if (nominal) flags.push('Check fractional rate against original cut')
  const head=latest.alignment?.head
  if (!latest.frames_exact || latest.frames==null || head==null || !latest.in_cut ||
      latest.record_in!==s.record_in || latest.record_out!==s.record_out ||
      // Manual offsets have no cut revision. The API echoes current
      // record times even if the offset came from a previous cut.
      latest.alignment?.how!=='timecode') return [...flags,'Verify handles']
  const tail=latest.frames-head-(s.record_out-s.record_in)
  const needed=s.handles??latest.handles
  if (head<0 || tail<0) return [...flags,'Delivery does not cover cut']
  else if (needed==null) flags.push('Check handle requirement')
  else if (head<needed || tail<needed) flags.push('Short handles')
  flags.push('Available head '+head+'f · tail '+tail+'f')
  return flags
}
export function musicChecks(cue: Cue, count: number) {
  return [count>1 && count+' uses', cue.files===undefined && 'Master unverified', cue.files!==undefined && !cue.files?.master && 'No master', cue.files?.master?.link && 'Master link only',
    !cue.license_status?.trim() && 'Clearance missing', !cue.publisher?.trim() && 'Publisher missing',
    cue.needs_review && 'Needs review'].filter(Boolean).join(' · ')
}
const words=(rows:TranscriptSegment[])=>rows.map(r=>r.text.trim()).join(' ').replace(/\s+/g,' ').toLowerCase()
export function reviewRows(diff:CutDiff, data:Evidence) {
  const {from,to}=diff
  const checked=new Map<VfxShot,string>()
  function summary(s:VfxShot) {
    if(!checked.has(s)) checked.set(s,[s.shot_id||'(unlabelled)',...checkShot(s,data.shots??[],data.deliveries,to.fps)].join(' · '))
    return checked.get(s)!
  }
  return diff.changes.map((change,i)=>{
    const {old,new:next}=change
    const [a,b]=old?span(from,old):[0,0]
    const [x,y]=next?span(to,next):[0,0]
    const at=(start:number,end:number)=>!!next && overlaps(x,y,start,end)
    const before=data.before?.filter(l=>old && overlaps(a,b,l.start,l.end))
    const after=data.after?.filter(l=>at(l.start,l.end))
    const dialogue=before && after && words(before)!==words(after)
      ? !before.length?'Dialogue added':!after.length?'Dialogue removed':'Dialogue differs' : ''
    const adr=data.adr?.filter(l=>at(l.t_in,l.t_out))??[]
    const scenes=data.scenes?.filter(l=>l.start!=null && l.end!=null && at(l.start,l.end))??[]
    const notes=data.notes?.filter(n=>old && !n.resolved && !n.deleted_at && n.version_id===from.version_id && n.timecode_start!=null &&
      overlaps(a,b,n.timecode_start,Math.max(n.timecode_end??0,n.timecode_start+0.001)))??[]
    const hits=(e:DiffEvent|null,v:{record_in:number;record_out:number})=>!!e && overlaps(e.rec_in,e.rec_out,v.record_in,v.record_out)
    const oldCues=data.oldMusic?.filter(c=>!c.hidden&&hits(old,c))??[]
    const cues=data.music?.filter(c=>!c.hidden&&hits(next,c))??[]
    const shots=data.shots?.filter(s=>!s.hidden&&hits(next,s))??[]
    const vfx=shots.map(summary)
    for(const id of change.vfx) if(!shots.some(s=>s.shot_id===id)) vfx.push(id+' · check earlier cut')
    const name=eventName(next??old)
    const key=JSON.stringify([i,change])
    return {key,i,change,name,trim:[old,next].some(e=>e&&(e.speed!==1||e.src_in==null||e.src_out==null))&&
      (change.head||change.tail)?'Verify trim against source':trimText(change),before,after,dialogue,adr,scenes,notes,oldCues,cues,vfx}
  })
}
export type ReviewRow=ReturnType<typeof reviewRows>[number]
export function reviewCsv(rows:ReviewRow[]) {
  const quote=(v:string|number)=>{
    let s=String(v)
    if (/^\s*[=+@-]/.test(s)) s="'"+s
    return '"'+s.replace(/"/g,'""')+'"'
  }
  return [['Change','Clip','Old in','Old out (exclusive)','New in','New out (exclusive)','Trim','VFX checks','Old music','New music','Dialogue','ADR','Scenes','Open old notes'],
    ...rows.map(({change:c,name,trim,vfx,oldCues,cues,dialogue,adr,scenes,notes})=>[
      c.kind,name,c.old?.rec_in??'',c.old?.rec_out??'',c.new?.rec_in??'',c.new?.rec_out??'',trim,vfx.join(' | '),
      oldCues.map(v=>v.source_name).join(' | '),cues.map(v=>v.source_name).join(' | '),dialogue,
      adr.map(v=>v.number).join(' '),scenes.map(s=>s.number).join(' '),notes.length])]
    .map(row=>row.map(quote).join(',')).join('\r\n')
}

export function reviewSearchText(r:ReviewRow) {
  return ['#'+(r.i+1),r.name,r.change.kind,r.change.old?.clip,r.change.new?.clip,r.trim,r.dialogue,
    ...r.vfx,...r.change.music,...[...r.oldCues,...r.cues].map(c=>[c.cue_number,c.source_name].join(' ')),
    ...[...(r.before??[]),...(r.after??[])].map(s=>[s.speaker,s.text].join(' ')),
    ...r.adr.map(a=>[a.number,a.character,a.line].join(' ')),...r.scenes.map(s=>[s.number,s.heading].join(' ')),
    ...r.notes.map(n=>n.body)].join(' ').toLowerCase()
}
