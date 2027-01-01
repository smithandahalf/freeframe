'use client'

import * as React from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import {useCueSheet, type Cue} from '@/lib/cue-sheet'
import {frameToSeconds, recordClock, type SourceBase} from '@/lib/record-clock'
import type {Candidate} from '@/lib/cast-evidence'
import type {TranscriptSegment} from '@/lib/transcripts'
import {useCuePlay} from '../editorial/music-strip'
import type {Audition} from './cast-samples'
import type {Decision} from '@/lib/recognition'
import {ignoreDecision} from '@/lib/recognition'

const button='rounded border border-border px-2 py-1 text-xs hover:bg-bg-hover disabled:opacity-50'
type Props={
  asset:string;version:string;base:SourceBase|null;items:Candidate[];lines:TranscriptSegment[]
  busy:boolean;audition:Audition;tc:(time:number)=>string;exclude:(rows:Decision[])=>Promise<boolean>
}
type Range={start:number;end:number}

export function musicOverlaps(items:Candidate[], lines:TranscriptSegment[], ranges:Range[]){
  return items.flatMap(c=>{
    if(!c.voice||c.linked||c.carried||c.automatic)return []
    return c.rows.flatMap(row=>{
      if(row.sourceGroup!=null||row.end<=row.start||!ranges.some(p=>row.start<p.end&&row.end>p.start))return []
      const dialogue=lines.find(s=>s.start<row.end&&s.end>row.start&&
        (s.speaker?.trim()||s.speaker_manual||s.edited))
      const partial=!ranges.some(p=>row.start>=p.start&&row.end<=p.end)
      const warning=dialogue?'Dialogue · '+(dialogue.speaker||'check transcript'):
        c.name||c.suggestion?'Possible speaker · '+(c.name||c.suggestion):
        c.corrections||c.reason.startsWith('Conflicting')?'Check individually':partial?'Partial overlap':''
      return [{id:c.id,row,warning,key:JSON.stringify([c.id,row.start,row.end,warning])}]
    })
  }).sort((a,b)=>a.row.start-b.row.start)
}

export function MusicVoices(props:Props){
  const [open,setOpen]=React.useState(false)
  const {sheet,error,isLoading}=useCueSheet(open?props.asset:undefined)
  const imp=sheet?.import
  const [choice,choose]=React.useState('')
  const base=props.base
  const valid=imp&&imp.version_id===props.version&&base&&imp.fps>0&&!recordClock(imp,base).assumed
  const cues=React.useMemo(()=>{
    if(!valid||!imp||!base)return []
    const clock={...base,sync:imp.frame_offset??0}
    const voices=props.items.filter(c=>c.voice&&!c.linked&&!c.carried&&!c.automatic).flatMap(c=>c.rows)
    return sheet.cues.filter(c=>{
      if(c.hidden)return false
      const start=frameToSeconds(c.record_in,imp,clock),end=frameToSeconds(c.record_out,imp,clock)
      return voices.some(v=>v.start<end&&v.end>start)
    })
  },[sheet,imp,base,valid,props.items])
  const cue=cues.find(c=>c.id===choice)??cues[0]
  return <Dialog.Root open={open} onOpenChange={setOpen}>
    <Dialog.Trigger className={button+' text-accent'} disabled={props.busy}>Review music overlaps</Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-[115] bg-black/60"/>
      <Dialog.Content className="fixed left-1/2 top-1/2 z-[116] flex max-h-[85vh] w-[min(40rem,94vw)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-xl border border-border bg-bg-secondary p-4 text-sm text-text-primary">
        <Dialog.Title className="text-lg font-semibold">Voices during music</Dialog.Title>
        <Dialog.Description>AAF timing only. Listen for speech over the song. Excluding clips keeps the transcript, names and scan intact.</Dialog.Description>
        {error?'Could not load music cues.':isLoading?'Checking cues…':!valid?'No synced AAF for this cut version.':
          !cue?'No unidentified voice clips overlap visible music cues.':<>
          <select aria-label="Music cue" className="w-full rounded bg-bg-primary p-2" value={cue.id} onChange={e=>choose(e.target.value)}>
            {cues.map(c=><option key={c.id} value={c.id}>{c.cue_number} · {c.title||c.source_name} · {c.usage}</option>)}
          </select>
          <CueClips key={cue.id} {...props} cue={cue} seconds={f=>frameToSeconds(f,imp,{...base,sync:imp.frame_offset??0})}
            close={()=>setOpen(false)}/>
        </>}
        <Dialog.Close className={button+' self-end'}>Close</Dialog.Close>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}

function CueClips({asset,cue,seconds,items,lines,tc,audition,busy,exclude,close}:Props&{
  cue:Cue;seconds:(frame:number)=>number;close:()=>void
}){
  const {data,error}=useCuePlay(asset,cue.id)
  const [selected,setSelected]=React.useState<string[]>([])
  const playing=React.useRef<AbortController|null>(null)
  React.useEffect(()=>()=>playing.current?.abort(),[])
  const valid=data&&data.cue_id===cue.id&&data.source_name===cue.source_name&&
    data.record_in===cue.record_in&&data.record_out===cue.record_out
  if(!valid)return error||data?'Could not verify the cue edits.':'Checking edits…'
  const ranges=data.pieces.filter(p=>p.gain>0&&p.out>p.in&&p.in>=cue.record_in&&p.out<=cue.record_out)
    .map(p=>({start:seconds(p.in),end:seconds(p.out)}))
  const rows=musicOverlaps(items,lines,ranges)
  const picked=rows.filter(r=>selected.includes(r.key))
  const clear=rows.filter(r=>!r.warning)
  if(!rows.length)return <p>No unidentified clips in the music edits of this cue.</p>
  return <>
    <div className="flex flex-wrap gap-2">
      <button className={button} disabled={!clear.length} onClick={()=>setSelected(clear.map(r=>r.key))}>Select full overlaps without speaker hints ({clear.length})</button>
      <button className={button} onClick={()=>setSelected([])}>Clear</button>
    </div>
    <div className="min-h-0 overflow-auto">
      {rows.map(({key,row,warning})=><div key={key} className="flex items-center gap-2 border-b border-border py-2">
        <label className="flex flex-1 cursor-pointer items-center gap-2">
          <input type="checkbox" checked={selected.includes(key)} onChange={e=>setSelected(e.target.checked?[...selected,key]:selected.filter(k=>k!==key))}/>
          <span>{tc(row.start)} · {(row.end-row.start).toFixed(1)} s
            {warning&&<span className="block text-xs text-amber-300">{warning}</span>}
          </span>
        </label>
        <button className={button} onClick={()=>{
          playing.current?.abort()
          playing.current=new AbortController()
          audition(row.start,row.end,{signal:playing.current.signal,done:()=>{},last:true})
        }}>Listen</button>
      </div>)}
    </div>
    <button className={button+' bg-accent-muted'} disabled={busy||!picked.length} onClick={async()=>{
      playing.current?.abort()
      if(await exclude(picked.map(r=>ignoreDecision(r.id,'',r.row))))close()
    }}>Exclude selected clips ({picked.length})</button>
  </>
}
