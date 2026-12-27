'use client'

import { SampleTranscript } from './sample-media'
import * as React from 'react'
import { directory, type Profile } from '@/lib/character-directory'
import { speakerColor, type TranscriptSegment } from '@/lib/transcripts'
import type { Lab } from '@/lib/character-session'
import type { SheetRow } from '@/components/editorial/continuity-sheet'
import { useReviewStore } from '@/stores/review-store'

import { CastSamples, Moments, Portrait, type Audition } from './cast-samples'
import type { Candidate } from '@/lib/cast-evidence'

const tabs = {dialogue:'Dialogue',picture:'On screen',scenes:'Scenes'}
type Tab = keyof typeof tabs
const button = 'shrink-0 rounded px-2 py-1.5 hover:bg-bg-hover disabled:opacity-40'
const field = 'h-8 min-w-0 flex-1 rounded border border-border bg-bg-primary px-2 text-text-primary'
const pageSize = 40
type Props = {
  startFaces?:boolean
  tc:(time:number)=>string
  segments:TranscriptSegment[]
  scenes:SheetRow[]
  lab:Lab|null
  active:number
  canSave:boolean
  busy:boolean
  correct:(index:number)=>void
  candidates:Candidate[]
  projectNames:string[]
  link:(item:Candidate|Candidate[],name:string)=>void
  save:(i:number,name:string)=>Promise<void>
  audition:Audition
}
function label(p:Profile) { return p.name || 'Unassigned' }

export function CharacterDirectory({startFaces=false,tc,segments,scenes,lab,active,busy,canSave,candidates,projectNames,link,save,audition,correct}:Props) {
  const profiles = React.useMemo(()=>directory(segments,scenes,lab?.index.appearances??[],lab?.labels??{},[...projectNames,...candidates.map(c=>c.name||c.suggestion)]),[segments,scenes,lab,projectNames,candidates])
  const [unknown,setUnknown]=React.useState(startFaces)
  const [includeLinked,setIncludeLinked]=React.useState(startFaces)
  const [moreGroups,findMore]=React.useState(false)
  const [kind,setKind]=React.useState<'Voices'|'Faces'|'All'>(startFaces?'Faces':'All')
  const byName=React.useMemo(()=>{
    const lookup=new Map<string,Candidate[]>()
    for(const c of candidates){
      const target=c.name||c.suggestion
      const list=lookup.get(target)??[]
      list.push(c)
      lookup.set(target,list)
    }
    for(const list of lookup.values())list.sort((a,b)=>b.rank-a.rank)
    return lookup
  },[candidates])
  const pending=candidates.filter(c=>!c.linked)
  const unidentified=(includeLinked?candidates:pending).filter(c=>kind==='All'||c.voice===(kind==='Voices'))
  const [chosen,choose] = React.useState<string|null>(null)
  const [matching,match]=React.useState<'voice'|'face'|null>(null)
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
  const matches=chosen?byName.get(chosen)??[]:[]
  const faces=matches.filter(c=>!c.voice)
  const voices=matches.filter(c=>c.voice)
  const suggested=React.useMemo(()=>chosen?(byName.get(chosen)??[]).filter(c=>!c.voice&&!c.linked):[],[byName,chosen])
  const suggestedRanges=React.useMemo(()=>{
    const ids=new Set(suggested.map(c=>c.id))
    const ranges:{start:number;end:number}[]=[]
    let confirmedIndex=0
    for(const row of lab?.index.appearances??[]){
      if(!selected||!ids.has(row.id))continue
      while(confirmedIndex<selected.picture.length&&selected.picture[confirmedIndex].end<row.start)confirmedIndex++
      if(confirmedIndex<selected.picture.length&&selected.picture[confirmedIndex].start<=row.end)continue
      const last=ranges.at(-1)
      if(last&&last.end>=row.start)last.end=Math.max(row.end,last.end)
      else ranges.push({start:row.start,end:row.end})
    }
    return ranges
  },[lab,selected,suggested])
  const showContext=matching==='face'&&(moreGroups||!faces.length)
  const possible=React.useMemo(()=>{
    if(!selected?.name||!showContext)return []
    // Context helps browse the remainder. Visibility alone cannot propose a speaker.
    const overlaps=(rows:Candidate['rows'],spans:{start:number;end:number}[])=>{
      let j=0,n=0
      for(const r of rows){
        while(j<spans.length&&spans[j].end<=r.start)j++
        if(j<spans.length&&spans[j].start<=r.end)n++
      }
      return n
    }
    return candidates.filter(c=>!c.voice&&!c.linked&&c.suggestion!==selected.name).map(c=>{
      const during=overlaps(c.rows,selected.dialogue)
      const inScene=overlaps(c.rows,selected.scenes)
      return {c,during,inScene}
    }).sort((a,b)=>b.during-a.during||b.inScene-a.inScene)
      .map(({c,during,inScene})=>({...c,during,reason:c.reason+(during?' · Visible during dialogue':inScene?' · In a shared scene':'')}))
  },[candidates,selected,showContext])
  const query = filter.trim().toLowerCase()
  const rows = selected?.[tab].filter(r=>(r.text+' '+r.evidence).toLowerCase().includes(query))??[]
  const roster = profiles.filter(p=>label(p).toLowerCase().includes(query))
  const count = selected ? rows.length : roster.length
  const start = Math.min(page,Math.max(0,Math.ceil(count/pageSize)-1))*pageSize
  function reset() { search('');setPage(0);edit(null);findMore(false) }
  function browse(){
    reset()
    setIncludeLinked(false)
    setKind(selected?(matching==='voice'?'Voices':'Faces'):'All')
    setUnknown(!unknown)
  }
  function show(p:Profile) {
    reset()
    setUnknown(false)
    choose(p.name)
    const items=byName.get(p.name)??[]
    const voice=items.some(c=>c.voice)||(!items.length&&candidates.some(c=>c.voice))
    match(lab&&p.name?(voice?'voice':'face'):null)
    setTab(p.dialogue.length?'dialogue':p.picture.length?'picture':'scenes')
  }
  const linking=!!lab&&!!selected?.name&&!unknown&&matching!==null
  const otherVoices=candidates.filter(c=>c.voice&&!c.linked&&c.suggestion!==chosen)
  const linkedFaces=faces.filter(c=>c.linked)
  const showingOthers=moreGroups||(matching==='voice'?!voices.length:!faces.length)
  const current = active>=0 ? segments[active]?.speaker?.trim() || '' : null
  const here = profiles.find(p=>p.name===current)
  const browseButton=lab&&<button className={button+' ml-auto text-accent'} onClick={browse}>
    {unknown?(selected?'← '+label(selected):'← All characters'):'Unidentified ('+pending.length+')'}
  </button>
  const common={link,audition,names,busy,tc}
  return <SampleTranscript.Provider value={segments}>
    {lab&&!selected&&<p>{unknown?'Play a sample or check the picture, then choose Identify.':startFaces?'Choose a character to check saved samples.':'Choose a character to link voices and faces. Approve speaker changes separately in Review.'}</p>}
    <div className="flex flex-wrap items-center gap-1">
      {selected&&!unknown ? <>
        <button className={button} onClick={()=>{reset();choose(null)}}>← Cast</button>
        <strong className="min-w-0 flex-1 truncate text-sm" style={{color:selected.name?speakerColor(selected.name):undefined}}>{label(selected)}</strong>
        {browseButton}
        {lab&&selected.name&&<div className="flex w-full gap-1">
          {(['voice','face'] as const).map(k=>{
            const items=k==='voice'?voices:faces
            return <button key={k} className={button+' flex-1 border border-border aria-pressed:bg-accent-muted aria-pressed:text-text-primary'}
              aria-pressed={matching===k} onClick={()=>{reset();match(k)}}>
              {k==='voice'?'Voices':'Faces'} · {items.filter(c=>c.linked).length} linked
              {items.some(c=>c.automatic)&&<span className="block text-accent">{items.filter(c=>c.automatic).length} automatic</span>}
              {items.some(c=>!c.linked&&!c.automatic)&&<span className="block text-accent">{items.filter(c=>!c.linked&&!c.automatic).length} suggested</span>}
            </button>
          })}
        </div>}
        <div className="flex w-full rounded bg-bg-primary p-0.5">
          {(Object.keys(tabs) as Tab[]).map(k=><button key={k} aria-pressed={!linking&&tab===k}
            className={button+' flex-1 aria-pressed:bg-accent-muted aria-pressed:text-text-primary'}
            onClick={()=>{reset();match(null);setTab(k)}}>{tabs[k]} {selected[k].length}{k==='picture'&&!!suggestedRanges.length&&<span className="block text-accent">+ {suggestedRanges.length} suggested</span>}</button>)}
        </div>
      </> : <>
        <strong className="text-sm text-text-primary">{unknown?(includeLinked?'Saved samples':'Unidentified'):'Cast'}</strong>
        {!unknown&&here&&<button className={button+' max-w-[50%] truncate'} onClick={()=>show(here)}>At playhead · {label(here)}</button>}
        {browseButton}
      </>}
    </div>
    {lab&&!unknown&&!selected&&<div className="flex gap-1"><button className={button+' self-start text-accent'} onClick={()=>{reset();setIncludeLinked(true);setKind('Faces');setUnknown(true)}}>
      All faces ({candidates.filter(c=>!c.voice).length})
    </button>
      <button className={button+' text-accent'} onClick={()=>{reset();setIncludeLinked(true);setKind('Voices');setUnknown(true)}}>
        All voices ({candidates.filter(c=>c.voice).length})
      </button>
    </div>}
    {unknown&&<div className="flex flex-wrap items-center gap-2">{(['All','Voices','Faces'] as const).map(k=>
      <button key={k} className={button+' aria-pressed:bg-accent-muted'} aria-pressed={kind===k} onClick={()=>setKind(k)}>{k}</button>)}
      <button className={button+' ml-auto text-accent'} onClick={()=>setIncludeLinked(!includeLinked)}>
        {includeLinked?'Unidentified ('+pending.filter(c=>kind==='All'||c.voice===(kind==='Voices')).length+')':'Include confirmed'}
      </button>
    </div>}
    {!unknown&&!linking&&<div className="flex items-center gap-1">
      <input type="search" className={field} value={filter} aria-label="Filter characters or entries"
        placeholder={selected?'Filter '+tabs[tab].toLowerCase():'Find a character'}
        onChange={e=>{search(e.target.value);setPage(0);edit(null)}} />
      {count>pageSize&&<>
        <button className={button} disabled={!start} onClick={()=>{setPage(start/pageSize-1);edit(null)}}>Previous</button>
        <span>{start+1}–{Math.min(start+pageSize,count)} / {count}</span>
        <button className={button} disabled={start+pageSize>=count} onClick={()=>{setPage(start/pageSize+1);edit(null)}}>Next</button>
      </>}
    </div>}
    <datalist id={names}>{profiles.filter(p=>p.name).map(p=><option key={p.name} value={p.name}/>)}</datalist>
    <div key={JSON.stringify([selected?.name,matching,tab,start,filter,unknown,kind,includeLinked])} className="min-h-0 flex-1 overflow-y-auto">
      {lab&&unknown&&<>
        <CastSamples {...common} items={unidentified} />
        {!unidentified.length&&<p className="p-2">{includeLinked?'This report has no samples in this category.':'No unidentified samples here. Select Include confirmed to see previously named samples.'}</p>}
      </>}
      {linking&&selected&&<>
        <p className="mb-2">{matching==='voice'
          ? 'Listen first. Link each voice that belongs to '+selected.name+'. To change transcript speakers, open Review.'
          : 'The same person can have several face groups. Select matching groups to link them together. On screen combines their appearances.'}</p>
        {(matching==='voice'?voices:faces).length>0&&<button className={button+' text-accent'} aria-expanded={moreGroups}
          onClick={()=>findMore(!moreGroups)}>{moreGroups?'Hide other groups':matching==='voice'?'Find other voices':'Find more appearances'}</button>}
        {showingOthers&&!(matching==='voice'?otherVoices:possible).length&&<p>No other unlinked groups.</p>}
        <button className={button+' text-accent'} onClick={()=>{reset();setIncludeLinked(true);setKind(matching==='voice'?'Voices':'Faces');setUnknown(true)}}>
          {matching==='voice'?'All voices':'All faces'}
        </button>
        {matching==='voice'?<>
          <CastSamples {...common} target={selected.name} items={showingOthers?[...voices,...otherVoices]:voices} dialogue={selected.dialogue}/>
          {!voices.length&&!otherVoices.length&&<p>No voice groups available here.</p>}
        </>:<>
          {!!linkedFaces.length&&<>
            <button className={button+' mb-2 block w-full bg-accent-muted text-text-primary'}
              onClick={()=>{reset();match(null);setTab('picture')}}>View {selected.picture.length} combined appearances</button>
            <details className="mb-2">
              <summary className="cursor-pointer py-1">Manage linked faces ({linkedFaces.length})</summary>
              <CastSamples {...common} items={linkedFaces}/>
            </details>
          </>}
          <CastSamples {...common} target={selected.name} items={showingOthers?[...suggested,...possible]:suggested}/>
        </>}
      </>}
      {lab&&selected?.name&&!unknown&&!linking&&!query&&!start&&<>
        {tab==='picture'&&!!suggestedRanges.length&&<details className="rounded bg-bg-primary p-2">
          <summary className="cursor-pointer text-accent">Suggested appearances · {suggestedRanges.length}</summary>
          <div className="max-h-44 overflow-auto">{suggestedRanges.map(r=><button key={r.start} className={'block w-full text-left '+button} onClick={()=>seek(r.start,true)}>
            {tc(r.start)} – {tc(r.end)}
          </button>)}</div>
        </details>}
        {tab==='picture'&&selected.picture.length>1&&<Moments rows={selected.picture} voice={false} title={selected.name} tc={tc} stop={()=>{}} audition={audition}/>}
        {tab==='picture'&&<strong className="block py-2">Confirmed appearances · {selected.picture.length}</strong>}
      </>}
      {!selected&&!unknown&&roster.slice(start,start+pageSize).map(p=>{
        const items=p.name?byName.get(p.name)??[]:[]
        const pending=items.filter(c=>!c.linked).length
        return <button key={p.name} onClick={()=>show(p)}
        className={'flex w-full items-center gap-2 rounded px-2 py-3 text-left hover:bg-bg-hover '+(p===here?'bg-accent-muted':'')}>
        <Portrait photo={items.find(c=>c.photo)?.photo}/>
        <span className="min-w-0 flex-1 truncate text-sm font-medium"  style={{color:p.name?speakerColor(p.name):undefined}}>{label(p)}</span>
        <span className="text-right">{p.dialogue.length} lines{p.picture.length?' · '+p.picture.length+' on screen':''}{p.scenes.length?' · '+p.scenes.length+' scenes':''}
          {!!items.length&&<span className="block text-accent">{items.filter(c=>c.voice).length} voice · {items.filter(c=>!c.voice).length} face · {pending?pending+' to check':'Linked'}</span>}</span>
        <span aria-hidden>›</span>
      </button>})}
      {!unknown&&!linking&&selected&&rows.slice(start,start+pageSize).map((r,n)=>{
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
      {!unknown&&!linking&&!count&&<div className="p-4 text-center">
        {query?'No matches.':selected&&tab==='picture'?'Open Faces and link a group to see appearances here.':
          selected&&tab==='scenes'&&!scenes.length?'No matching Continuity scenes loaded.':'No entries for this view.'}
      </div>}
    </div>
  </SampleTranscript.Provider>
}
