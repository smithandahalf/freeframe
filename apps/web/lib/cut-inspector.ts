import type { SheetRow } from '@/components/editorial/continuity-sheet'
import type { CutInfo } from './edit-history'
import type { VfxList } from './vfx'
import type { CueSheet } from './cue-sheet'
import type { AdrList } from './adr'
import type { Transcript } from './transcripts'
import { frameToSeconds, type SourceBase } from './record-clock'
import { flagsForVfx, flagsForMusic, flagsForAdr } from './turnover'

export type SheetData = { rows: SheetRow[]; version_id: string | null; duration?: number | null }
export type ScriptData = { scenes: {key:string; blocks:{text:string}[]}[] }
export type RecordItem = { id:string; area:string; title:string; from:number; to:number; checks:string[] }
type Inputs = {
  asset:string; version:string; cut?:CutInfo; source:SourceBase|null
  vfx?:VfxList; music?:CueSheet; adr?:AdrList; transcript?:Transcript
  sheet?:SheetData; script?:ScriptData
}
export function inspectCut({asset,version,cut,source,vfx,music,adr,transcript,sheet,script}:Inputs) {
  const rows = sheet?.version_id===version ? sheet.rows.filter(r=>r.end>r.start && r.start>=0) : []
  const actions = new Map<string,string|null>()
  for (const scene of script?.scenes??[]) {
    actions.set(scene.key,actions.has(scene.key)?null:scene.blocks.map(b=>b.text).join('\n'))
  }
  const exact = cut?.asset_id===asset && cut.version_id===version
  const items:RecordItem[]=[]
  const unavailable:string[]=[]
  function add(item:RecordItem){
    if (item.from>=0 && item.to>item.from && Number.isFinite(item.to)) items.push(item)
  }
  const v=vfx?.import
  const m=music?.import
  if(exact && source && v?.version_id===version){
    const seconds=(frame:number)=>frameToSeconds(frame+(v.frame_offset??0),v,source)
    for(const r of vfx?.shots??[]){
      if(r.hidden||r.hidden_everywhere||r.status==='Omitted')continue
      add({area:'VFX',id:r.key,title:[r.shot_id,r.description,r.vendor,r.status].filter(Boolean).join(' · '),
        from:seconds(r.record_in),to:seconds(r.record_out),checks:flagsForVfx(r.status,r.vendor)})
    }
  }else unavailable.push('VFX')
  if(exact && source && m?.version_id===version){
    const seconds=(frame:number)=>frameToSeconds(frame+(m.frame_offset??0),m,source)
    const hidden=new Set(music?.hidden)
    for(const r of music?.cues??[]){
      if(r.hidden||hidden.has(r.source_name))continue
      add({area:'Music',id:r.id,title:[r.cue_number,r.title||r.source_name,r.composer].filter(Boolean).join(' · '),
        from:seconds(r.record_in),to:seconds(r.record_out),checks:flagsForMusic(r.license_status,cut.current?!!r.files?.master:undefined)})
    }
  }else unavailable.push('Music')
  if(exact && adr?.cut?.id===cut.id && adr.cut.version_id===version && adr.cut.asset_id===asset){
    for(const r of adr.lines){
      if(r.status==='omit')continue
      add({area:'ADR',id:r.id,title:[r.number,r.character,r.line].filter(Boolean).join(' · '),
        from:r.t_in,to:r.t_out,checks:flagsForAdr(r.status,r.actor,r.check)})
    }
  }else unavailable.push('ADR')
  if(sheet?.version_id!==version)unavailable.push('Continuity')
  if(transcript?.status!=='ready')unavailable.push('Dialogue')
  const lines=transcript?.status==='ready'?transcript.segments:[]
  const scenes=rows.map(row=>{
    const dialogue=lines.filter(l=>l.start<row.end&&l.end>row.start).map(l=>[l.speaker,l.text].filter(Boolean).join(' — '))
    const action=row.script_key?actions.get(row.script_key):null
    const heading=[row.number,row.int_ext,row.location,row.dn].filter(Boolean).join(' · ')||'Untitled scene'
    const linked=items.filter(i=>i.from<row.end&&i.to>row.start)
    const index=[heading,...row.characters,action,row.description,...dialogue,...linked.map(i=>i.title)].join(' ').toLowerCase()
    return {row,heading,action,dialogue,linked,index}
  })
  return {scenes,items:items.sort((a,b)=>a.from-b.from),unavailable}
}
