'use client'

import * as React from 'react'
import { directory, type Profile } from '@/lib/character-directory'
import { speakerColor, type TranscriptSegment } from '@/lib/transcripts'
import type { Lab } from '@/lib/character-session'
import type { SheetRow } from '@/components/editorial/continuity-sheet'
import { useReviewStore } from '@/stores/review-store'

const tabs = {dialogue:'Dialogue',picture:'On screen',scenes:'Scenes'}
type Tab = keyof typeof tabs
const button = 'shrink-0 rounded px-2 py-1.5 hover:bg-bg-hover disabled:opacity-40'
const field = 'h-8 min-w-0 flex-1 rounded border border-border bg-bg-primary px-2 text-text-primary'
const pageSize = 40
type Props = {
  tc:(time:number)=>string
  segments:TranscriptSegment[]
  scenes:SheetRow[]
  lab:Lab|null
  active:number
  canSave:boolean
  busy:boolean
  correct:(index:number)=>void
  groups:()=>void
  save:(i:number,name:string)=>Promise<void>
  audition:(start:number,end:number)=>void
}
function label(p:Profile) { return p.name || 'Unassigned' }

export function CharacterDirectory({tc,segments,scenes,lab,active,busy,canSave,groups,save,audition,correct}:Props) {
  const profiles = React.useMemo(()=>directory(segments,scenes,lab?.index.appearances??[],lab?.labels??{}),[segments,scenes,lab])
  const [chosen,choose] = React.useState<string|null>(null)
  const [tab,setTab] = React.useState<Tab>('dialogue')
  const [filter,search] = React.useState('')
  const [page,setPage] = React.useState(0)
  const [editing,edit] = React.useState<number|null>(null)
  const [draft,setDraft] = React.useState('')
  // Discard a pending correction before rendering a different transcript.
  const [editingSegments, setEditingSegments] = React.useState(segments)
  if (editingSegments !== segments) {
    setEditingSegments(segments)
    edit(null)
    setDraft('')
  }
  const names = React.useId()
  const seek = useReviewStore(s=>s.seekTo)
  const selected = profiles.find(p=>p.name===chosen)
  if (!selected && chosen !== null) {
    choose(null)
    search('')
    setPage(0)
  }
  const query = filter.trim().toLowerCase()
  const rows = selected?.[tab].filter(r=>(r.text+' '+r.evidence).toLowerCase().includes(query))??[]
  const roster = profiles.filter(p=>label(p).toLowerCase().includes(query))
  const count = selected ? rows.length : roster.length
  const start = Math.min(page,Math.max(0,Math.ceil(count/pageSize)-1))*pageSize
  function reset() { search('');setPage(0);edit(null) }
  function show(p:Profile) {
    reset()
    choose(p.name)
    setTab(p.dialogue.length?'dialogue':p.picture.length?'picture':'scenes')
  }
  const current = active>=0 ? segments[active]?.speaker?.trim() || '' : null
  const here = profiles.find(p=>p.name===current)
  return <>
    {!canSave&&<p>Read only · Speaker saves require an updated server.</p>}
    <div className="flex flex-wrap items-center gap-1">
      {selected ? <>
        <button className={button} onClick={()=>{reset();choose(null)}}>← Cast</button>
        <strong className="min-w-0 flex-1 truncate text-sm" style={{color:selected.name?speakerColor(selected.name):undefined}}>{label(selected)}</strong>
        <div className="flex w-full rounded bg-bg-primary p-0.5">
          {(Object.keys(tabs) as Tab[]).map(k=><button key={k} aria-pressed={tab===k}
            className={button+' flex-1 aria-pressed:bg-accent-muted aria-pressed:text-text-primary'}
            onClick={()=>{reset();setTab(k)}}>{tabs[k]} {selected[k].length}</button>)}
        </div>
      </> : <>
        <strong className="text-sm text-text-primary">Cast</strong>
        {here&&<button className={button+' max-w-[50%] truncate'} onClick={()=>show(here)}>At playhead · {label(here)}</button>}
        <button className={button+' ml-auto text-accent'} onClick={groups}>{lab?'Label groups':'Analysis options'}</button>
      </>}
    </div>
    <div className="flex items-center gap-1">
      <input type="search" className={field} value={filter} aria-label="Filter characters or entries"
        placeholder={selected?'Filter '+tabs[tab].toLowerCase():'Find a character'}
        onChange={e=>{search(e.target.value);setPage(0);edit(null)}} />
      {count>pageSize&&<>
        <button className={button} disabled={!start} onClick={()=>{setPage(start/pageSize-1);edit(null)}}>Previous</button>
        <span>{start+1}–{Math.min(start+pageSize,count)} / {count}</span>
        <button className={button} disabled={start+pageSize>=count} onClick={()=>{setPage(start/pageSize+1);edit(null)}}>Next</button>
      </>}
    </div>
    <datalist id={names}>{profiles.filter(p=>p.name).map(p=><option key={p.name} value={p.name}/>)}</datalist>
    <div key={JSON.stringify([selected?.name,tab,start,filter])} className="min-h-0 flex-1 overflow-y-auto">
      {!selected&&roster.slice(start,start+pageSize).map(p=><button key={p.name} onClick={()=>show(p)}
        className={'flex w-full items-center gap-2 rounded px-2 py-3 text-left hover:bg-bg-hover '+(p===here?'bg-accent-muted':'')}>
        <span className="min-w-0 flex-1 truncate text-sm font-medium" style={{color:p.name?speakerColor(p.name):undefined}}>{label(p)}</span>
        <span>{p.dialogue.length} lines{p.picture.length?' · '+p.picture.length+' on screen':''}{p.scenes.length?' · '+p.scenes.length+' scenes':''}</span>
        <span aria-hidden>›</span>
      </button>)}
      {selected&&rows.slice(start,start+pageSize).map((r,n)=>{
        const i = r.line
        const line = i===undefined?undefined:segments[i]
        return <div key={i??n} className={'rounded px-2 py-2 '+(i===active?'bg-accent-muted':'hover:bg-bg-hover')}>
          <div className="flex items-center gap-1">
            <button className="min-w-0 flex-1 text-left" onClick={()=>seek(r.start,true)}>
              <span className="font-mono tabular-nums">{tc(r.start)}</span>
              <span className="ml-2">{r.evidence}</span>
              <span className="mt-1 block text-sm text-text-primary">{tab==='picture'?'Through '+tc(r.end):r.text}</span>
            </button>
            {i!==undefined&&line&&<>
              <button className={button} title="Play just this line" onClick={()=>audition(r.start,r.end)}>▶ Play</button>
              <button className={button} aria-label={'Edit line '+(i+1)} disabled={busy} onClick={()=>{edit(null);correct(i)}}>Edit</button>
              {canSave&&!line.speaker_manual&&line.speaker_confidence!==1&&<button className={button} disabled={busy}
                onClick={()=>{edit(i);setDraft(line.speaker??'')}}>Assign</button>}
            </>}
          </div>
          {i!==undefined&&canSave&&editing===i&&!line?.speaker_manual&&line?.speaker_confidence!==1&&<div className="mt-2 flex items-center gap-1">
            <input className={field} list={names} aria-label="Correct speaker" autoComplete="off" maxLength={80} value={draft} onChange={e=>setDraft(e.target.value)}/>
            <button className={button+' text-accent'} disabled={busy||!draft.trim()||draft.trim()===line?.speaker}
              onClick={()=>void save(i,draft.trim())}>Save</button>
            <button className={button} onClick={()=>edit(null)}>Cancel</button>
          </div>}
        </div>
      })}
      {!count&&<div className="p-4 text-center">
        {query?'No matches.':selected&&tab==='picture'?<button className={button} onClick={groups}>Label a face group to see appearances</button>:
          selected&&tab==='scenes'&&!scenes.length?'No matching Continuity scenes loaded.':'No entries for this view.'}
      </div>}
    </div>
  </>
}
