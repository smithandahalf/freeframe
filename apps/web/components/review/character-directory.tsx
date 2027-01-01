'use client'

import { decisionLabel, type Decision, type Dismiss } from '@/lib/recognition'
import { SuggestedMatches } from './suggested-matches'
import { SampleTools } from './face-assignment'
import { faceKey } from '@/lib/face-review'
import { SampleTranscript } from './sample-media'
import * as React from 'react'
import { directory, type Profile } from '@/lib/character-directory'
import { speakerColor, type TranscriptSegment } from '@/lib/transcripts'
import type { CastPortraits } from '@/lib/character-archive'
import type { Lab } from '@/lib/character-session'
import type { SheetRow } from '@/components/editorial/continuity-sheet'
import { useReviewStore } from '@/stores/review-store'

import { CastSamples, Moments, Portrait, type Audition } from './cast-samples'
import type { Appearance } from '@/lib/character-lab'
import type { Candidate } from '@/lib/cast-evidence'

const tabs = {dialogue:'Dialogue',picture:'On screen',scenes:'Scenes'}
type Tab = keyof typeof tabs
const button = 'shrink-0 rounded px-2 py-1.5 hover:bg-bg-hover disabled:opacity-40'
const field = 'h-8 min-w-0 flex-1 rounded border border-border bg-bg-primary px-2 text-text-primary'
const pageSize = 40
type ReviewTab = 'Voices'|'Faces'|'All'
const reviewTabs = new Map<string,ReviewTab>()
type Props = {
  musicReview?:React.ReactNode
  reviewKey?:string
  excludedCount?:number
  excluded?:string[]
  photos?:CastPortraits
  choosePhoto?:(name:string,photo?:CastPortraits[string])=>void
  reviewDecision?:(d:Decision)=>void;choices?:string[];dismiss?:Dismiss;ignored?:Decision[];restore?:(decision:Decision)=>void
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
  references?:{kind:'face'|'voice';name:string}[]
  projectNames:string[]
  scriptNames?:string[]
  link:(item:Candidate|Candidate[],name:string)=>void
  save:(i:number,name:string)=>Promise<void>
  audition:Audition
}
// A collapsed list must never ask the shared player to show its first frame.
function SampleDetails({label,children}:{label:string;children:React.ReactNode}){
  const [open,setOpen]=React.useState(false)
  return <details className="mb-2 rounded bg-bg-primary p-2" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary className="cursor-pointer text-accent">{label}</summary>
    {open&&children}
  </details>
}
function label(p:Profile) { return p.name || 'Unassigned' }

export function CharacterDirectory({musicReview,reviewKey,excludedCount,excluded,photos,choosePhoto,reviewDecision,choices,dismiss,ignored=[],restore,startFaces=false,tc,segments,scenes,lab,active,busy,canSave,candidates,projectNames,references,scriptNames,link,save,audition,correct}:Props) {
  const allProfiles = React.useMemo(()=>directory(segments,scenes,lab?.index.appearances??[],{
    ...Object.fromEntries(candidates.filter(c=>!c.voice&&c.automatic).map(c=>[c.id,c.name])),...lab?.labels},[...projectNames,...scriptNames??[],...candidates.map(c=>c.name||c.suggestion)]),[segments,scenes,lab,projectNames,scriptNames,candidates])
  const profiles=React.useMemo(()=>{
    const key=(s:string)=>s.normalize('NFKC').toLowerCase().trim().replace(/\s+/g,' ')
    const hidden=new Set(excluded?.map(key))
    return allProfiles.filter(p=>!hidden.has(key(p.name)))
  },[excluded,allProfiles])
  // Keep the original spellings and all saved data. A script mention alone
  // can be a heading, a transition or a genuine silent role.
  const [includeScript,setIncludeScript]=React.useState(false)
  const castOnly=React.useMemo(()=>{
    const known=new Set([...projectNames,...Object.values(lab?.labels??{}),
      ...candidates.map(c=>c.name||c.suggestion)])
    return profiles.filter(p=>p.dialogue.length||p.picture.length||known.has(p.name))
  },[profiles,projectNames,lab,candidates])
  const [ignoredView,setIgnoredView]=React.useState(false)
  const suggestedControls=React.useRef<((index:number)=>void)|null>(null)
  const pictureControls=React.useRef<((index:number)=>void)|null>(null)
  const [initial]=React.useState(()=>startFaces?'Faces':reviewKey?reviewTabs.get(reviewKey):undefined)
  const [unknown,setUnknown]=React.useState(!!initial)
  const [includeLinked,setIncludeLinked]=React.useState(!!initial&&initial!=='All')
  const [moreGroups,findMore]=React.useState(false)
  const [kind,setKind]=React.useState<'Voices'|'Faces'|'All'>(initial??'All')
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
  function portrait(name:string,items:Candidate[]){
    const pinned=photos?.[name]
    const group=pinned&&items.find(c=>c.id===pinned.id&&c.rows.some(r=>r.start<=pinned.at&&pinned.at<=r.end))
    return group&&pinned?{...pinned,group:Number(group.id.slice(1))}:items.find(c=>c.linked&&c.photo)?.photo??items.find(c=>c.photo)?.photo
  }
  const pending=candidates.filter(c=>!c.linked&&!c.carried&&(c.voice||!c.automatic))
  const progress=React.useMemo(()=>{
    let confirmed=0,unidentified=0,other=0
    for(const c of candidates){
      if(c.linked)confirmed+=c.rows.length
      else if(c.carried||(!c.voice&&c.automatic))other+=c.rows.length
      else unidentified+=c.rows.length
    }
    return {confirmed,unidentified,other}
  },[candidates])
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
  const suggested=React.useMemo(()=>chosen?(byName.get(chosen)??[]).filter(c=>!c.voice&&!c.linked&&!c.automatic):[],[byName,chosen])
  const suggestedRanges=React.useMemo(()=>{
    const ids=new Set(suggested.map(c=>c.id))
    const ranges:Appearance[]=[]
    let confirmedIndex=0
    for(const row of lab?.index.appearances??[]){
      if(!selected||!ids.has(row.id))continue
      while(confirmedIndex<selected.picture.length&&selected.picture[confirmedIndex].end<row.start)confirmedIndex++
      if(confirmedIndex<selected.picture.length&&selected.picture[confirmedIndex].start<=row.end)continue
      const last=ranges.at(-1)
      if(last&&last.end>=row.start)last.end=Math.max(row.end,last.end)
      else ranges.push({...row})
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
  const [scope,setScope]=React.useState('all')
  const library=React.useMemo(()=>new Set(projectNames),[projectNames])
  const coverage=React.useMemo(()=>{
    const counts=new Map<string,{face:number;voice:number}>()
    for(const ref of references??[]){
      const entry=counts.get(ref.name)??{face:0,voice:0}
      entry[ref.kind]++
      counts.set(ref.name,entry)
    }
    return counts
  },[references])
  const workload=React.useMemo(()=>new Map([...byName].map(([name,list])=>[name,list.filter(c=>!c.linked&&!c.carried&&(c.voice||!c.automatic))])),[byName])
  const roster = (includeScript?profiles:castOnly).filter(p=>{
    if(!label(p).toLowerCase().includes(query))return false
    const waiting=workload.get(p.name)??[]
    if(references&&scope==='noVoice')return !!p.name&&!!p.dialogue.length&&!coverage.get(p.name)?.voice
    if(references&&scope==='noFace')return !!p.name&&!!p.picture.length&&!coverage.get(p.name)?.face
    if(scope==='library')return library.has(p.name)
    if(scope==='local')return !!p.name&&!library.has(p.name)
    if(scope==='faces'||scope==='voices')return waiting.some(c=>!!c.voice===(scope==='voices'))
    return scope==='all'||waiting.length>0
  })
  if(scope==='pending')roster.sort((a,b)=>(workload.get(b.name)?.length??0)-(workload.get(a.name)?.length??0))
  const count = selected ? rows.length : roster.length
  const start = Math.min(page,Math.max(0,Math.ceil(count/pageSize)-1))*pageSize
  function reset() { search('');setPage(0);edit(null);findMore(false) }
  function ignoreAppearance(row:{start:number;end:number},items:Candidate[]){
    const id='groupId' in row?row.groupId:'id' in row?row.id:undefined
    const group=items.find(c=>c.id===id)
    const sample=group?.rows.find(r=>r.start===row.start)
    if(group&&sample)dismiss?.(group,'',sample)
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
  const linkedFaces=faces.filter(c=>c.linked||c.automatic)
  const showingOthers=moreGroups||(matching==='voice'?!voices.length:!faces.length)
  const current = active>=0 ? segments[active]?.speaker?.trim() || '' : null
  const here = profiles.find(p=>p.name===current)
  const common={dismiss,link,audition,names,busy,tc}
  const tools=React.useContext(SampleTools)
  const reviewFaces=tools?.faces
  const groupList=unidentified.filter(c=>!query||[
    (c.voice?'Voice ':'Face ')+(Number(c.id.slice(1))+1),c.name,c.suggestion,
  ].join(' ').toLowerCase().includes(query)||!c.voice&&c.rows.some(r=>
    reviewFaces?.get(faceKey(c.id,r.start))?.guesses.some(g=>g.name.toLowerCase().includes(query))))
  function openGroups(next:'Faces'|'Voices'|'All'){
    reset()
    setIgnoredView(false)
    if(reviewKey){
      if(reviewTabs.size>=30)reviewTabs.delete(reviewTabs.keys().next().value!)
      reviewTabs.set(reviewKey,next)
    }
    setKind(next)
    setIncludeLinked(next!=='All')
    setUnknown(true)
  }
  function cast(){
    if(reviewKey)reviewTabs.delete(reviewKey)
    reset()
    setUnknown(false)
    setIgnoredView(false)
    choose(null)
    match(null)
  }
  const nav=button+' aria-pressed:bg-accent-muted aria-pressed:text-text-primary'
  return <SampleTranscript.Provider value={segments}>
    {lab&&<nav aria-label="Character views" className="flex shrink-0 flex-wrap items-center gap-0.5 rounded-lg bg-bg-primary p-1 [&>button]:px-1.5 [&>button]:py-1">
      <button className={nav} aria-pressed={!unknown&&!selected&&!ignoredView} onClick={cast}>{selected&&!unknown&&!ignoredView?'← Cast':'Cast'}</button>
      {(['Faces','Voices'] as const).map(k=><button key={k} className={nav} aria-pressed={!ignoredView&&unknown&&includeLinked&&kind===k}
        onClick={()=>openGroups(k)}>All {k.toLowerCase()} ({candidates.filter(c=>c.voice===(k==='Voices')).length})</button>)}
      <button className={nav} aria-pressed={unknown&&!includeLinked&&!ignoredView} onClick={()=>openGroups('All')}>Unidentified ({pending.length})</button>
      {restore&&<button className={nav} aria-pressed={ignoredView} onClick={()=>{reset();setIgnoredView(true)}}>Ignored ({ignored.length})</button>}
    </nav>}
    {ignoredView?<div className="min-h-0 flex-1 overflow-y-auto">
      <h3 className="mb-2 text-sm font-medium text-text-primary">Ignored in this analysis</h3>
      {!ignored.length&&<p>No ignored samples or groups.</p>}
      {ignored.map((d,i)=><div key={d.at+'-'+i} className="flex items-center gap-2 border-b border-border py-2">
        <button className="min-w-0 flex-1 text-left hover:bg-bg-hover" disabled={busy||!reviewDecision} onClick={()=>reviewDecision?.(d)}>
          <strong>{d.id[0]==='V'?'Voice':'Face'} {Number(d.id.slice(1))+1}</strong>
          <div>{d.sample||!d.answer?decisionLabel(d,tc):'Entire group · '+decisionLabel(d,tc)}</div>
        </button>
        {d.sample&&<button className={button} onClick={()=>d.id[0]==='V'?audition(d.sample![0],d.sample![1]):seek(d.sample![0],true)}>{d.id[0]==='V'?'Play':'Show'}</button>}
        <button className={button+' text-accent'} disabled={busy} onClick={()=>restore?.(d)}>Restore</button>
      </div>)}
    </div>:<>
    <div className="flex flex-wrap items-center gap-1">
      {selected&&!unknown ? <>
        {!lab&&<button className={button} onClick={cast}>← Cast</button>}
        <Portrait photo={portrait(selected.name,faces)}/>
        <strong className="min-w-0 flex-1 truncate text-sm" style={{color:selected.name?speakerColor(selected.name):undefined}}>{label(selected)}</strong>
        {choosePhoto&&selected.name&&!!faces.length&&<details className="max-w-full">
          <summary className="cursor-pointer text-accent">Choose photo</summary>
          <div className="flex max-h-40 flex-wrap gap-1 overflow-auto py-1">
            {faces.map(c=>c.photo&&<button key={c.id} className={button} title={tc(c.photo.at)}
              aria-label={'Use face at '+tc(c.photo.at)} onClick={()=>choosePhoto(selected.name,{id:c.id,at:c.photo!.at,jpeg:c.photo!.jpeg})}>
              <Portrait photo={c.photo}/></button>)}
            {photos?.[selected.name]&&<button className={button} onClick={()=>choosePhoto(selected.name)}>Reset photo</button>}
          </div>
          <p>Saved for this cut on this device. You can also use an outlined face under On screen.</p>
        </details>}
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
        {(!lab||unknown)&&<strong className="text-sm text-text-primary">{unknown?(includeLinked?'Saved samples':'Unidentified'):'Cast'}</strong>}
        {!!tools?.suggestions?.size&&tools.confirmSuggestions&&<SuggestedMatches suggestions={tools.suggestions}
          key={JSON.stringify([tools.asset,tools.version])} confirm={tools.confirmSuggestions} tc={tc} audition={audition} busy={busy}/>}
        {!unknown&&lab&&<select aria-label="Cast review filter" className={nav+' bg-bg-secondary'} value={scope} onChange={e=>{setScope(e.target.value);setPage(0)}}>
          <option value="all">All cast</option><option value="pending">Most to check first</option>
          <option value="faces">Faces to check</option><option value="voices">Voices to check</option>
          {references&&<><option value="noVoice">Dialogue without voice reference</option>
            <option value="noFace">On screen without face reference</option></>}
          <option value="library">In project library</option><option value="local">No project reference</option>
        </select>}
        {!unknown&&profiles.length>castOnly.length&&<button className={nav} aria-pressed={includeScript}
          title="Show unverified names from Script Map and Continuity, including possible scene headings"
          onClick={()=>{setIncludeScript(!includeScript);setPage(0)}}>
          {includeScript?'Hide':'Include'} script only ({profiles.length-castOnly.length})
        </button>}
        {!unknown&&here&&<button className={button+' max-w-[50%] truncate'} onClick={()=>show(here)}>At playhead · {label(here)}</button>}
        {unknown&&selected&&<button className={button+' text-accent'} onClick={()=>{reset();setUnknown(false)}}>← {label(selected)}</button>}
      </>}
    </div>
    {unknown&&<div className="flex flex-wrap items-center gap-1">
      {kind!=='Faces'&&musicReview}
      {!includeLinked&&(['All','Voices','Faces'] as const).map(k=>
        <button key={k} className={nav} aria-pressed={kind===k} onClick={()=>setKind(k)}>{k}</button>)}
      <input type="search" className={field} value={filter} aria-label="Find a group" placeholder="Name or group number" onChange={e=>search(e.target.value)}/>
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
    <datalist id={names}>{(choices??profiles.map(p=>p.name).filter(Boolean)).map(name=><option key={name} value={name}/>)}</datalist>
    {lab&&excludedCount!=null&&<div className="text-xs text-text-secondary tabular-nums" aria-label="Face appearances and voice clips">
      {progress.confirmed} confirmed · {progress.unidentified} unidentified · {excludedCount} excluded{progress.other?' · '+progress.other+' automatic or carried':''}
    </div>}
    <div key={JSON.stringify([selected?.name,matching,tab,start,unknown?'':filter,unknown,kind,includeLinked])} className="min-h-0 flex-1 overflow-y-auto">
      {lab&&unknown&&<>
        {!!groupList.length&&<p className="mb-2 text-text-secondary">
          {kind==='Voices'?'Listen to the clip before naming it. Voice matches leave transcript speakers unchanged.':
            kind==='Faces'?'Check the outlined face. If there’s no box, use Find face or skip it.':
            'Start with a face or voice you recognize. Suggestions need your confirmation.'}
          {' '}Use the arrow beside Identify to name just one {kind==='Voices'?'clip':kind==='Faces'?'appearance':'sample'}.
        </p>}
        <CastSamples {...common} reviewKey={!query&&reviewKey?reviewKey+':'+kind+':'+includeLinked:undefined} items={groupList} />
        {!groupList.length&&<p className="p-2">{query?'No matching groups.':includeLinked?'This report has no samples in this category.':'No unidentified samples here.'}</p>}
      </>}
      {linking&&selected&&<>
        <p className="mb-2">{matching==='voice'
          ? 'Listen first. Link each voice that belongs to '+selected.name+'. To change transcript speakers, open Review.'
          : 'Choose a face to edit one appearance. Check a card to select all its appearances. Preview them before assigning a name.'}</p>
        {(matching==='voice'?voices:faces).length>0&&<button className={button+' text-accent'} aria-expanded={moreGroups}
          onClick={()=>findMore(!moreGroups)}>{moreGroups?'Hide other groups':matching==='voice'?'Find other voices':'Find more appearances'}</button>}
        {showingOthers&&!(matching==='voice'?otherVoices:possible).length&&<p>No other unlinked groups.</p>}
        {matching==='voice'?<>
          <CastSamples {...common} target={selected.name} items={showingOthers?[...voices,...otherVoices]:voices} dialogue={selected.dialogue}/>
          {!voices.length&&!otherVoices.length&&<p>No voice groups available here.</p>}
        </>:<>
          {!!linkedFaces.length&&<>
            <button className={button+' mb-2 block w-full bg-accent-muted text-text-primary'}
              onClick={()=>{reset();match(null);setTab('picture')}}>View {selected.picture.length} combined appearances</button>
            <SampleDetails label={`Manage ${linkedFaces.some(c=>c.automatic)?'linked and automatic':'linked'} faces (${linkedFaces.length})`}>
              <CastSamples {...common} items={linkedFaces}/>
            </SampleDetails>
          </>}
          <CastSamples {...common} target={selected.name} items={showingOthers?[...suggested,...possible]:suggested}/>
        </>}
      </>}
      {lab&&selected?.name&&!unknown&&!linking&&<>
        {tab==='picture'&&!!suggestedRanges.length&&<SampleDetails label={`Suggested appearances · ${suggestedRanges.length}`}>
          <Moments autoShow controls={suggestedControls} rows={suggestedRanges} voice={false} title="Suggested" busy={busy}
            exclude={dismiss?r=>ignoreAppearance(r,suggested):undefined} tc={tc} stop={()=>{}} audition={audition}/>
          <div className="max-h-44 overflow-auto">{suggestedRanges.map((r,i)=><button key={r.start} className={'block w-full text-left '+button} onClick={()=>suggestedControls.current?.(i)}>
            {tc(r.start)} – {tc(r.end)}
          </button>)}</div>
        </SampleDetails>}
        {tab==='picture'&&selected.picture.length>0&&<Moments autoShow choosePhoto={choosePhoto?(id,at,jpeg)=>choosePhoto(selected.name,{id,at,jpeg}):undefined} controls={pictureControls} busy={busy} exclude={dismiss?r=>ignoreAppearance(r,linkedFaces):undefined} rows={selected.picture} voice={false} title={selected.name} tc={tc} stop={()=>{}} audition={audition}/>}
        {tab==='picture'&&<strong className="block py-2">Confirmed appearances · {selected.picture.length}</strong>}
      </>}
      {!selected&&!unknown&&roster.slice(start,start+pageSize).map(p=>{
        const items=p.name?byName.get(p.name)??[]:[]
        const refs=coverage.get(p.name)
        const pending=workload.get(p.name)?.length??0
        return <button key={p.name} onClick={()=>show(p)}
        className={'flex w-full items-center gap-2 rounded px-2 py-3 text-left hover:bg-bg-hover '+(p===here?'bg-accent-muted':'')}>
        <Portrait photo={portrait(p.name,items)}/>
        <span className="min-w-0 flex-1 truncate text-sm font-medium"  style={{color:p.name?speakerColor(p.name):undefined}}>{label(p)}{library.has(p.name)&&<small className="block text-text-secondary">Project library{refs?' · '+refs.face+' face · '+refs.voice+' voice':references?' · No active references':''}</small>}</span>
        <span className="text-right">{p.dialogue.length} lines{p.picture.length?' · '+p.picture.length+' on screen':''}{p.scenes.length?' · '+p.scenes.length+' scenes':''}
          {!!items.length&&<span className="block text-accent">Voices {items.filter(c=>c.voice).length} · Faces {items.filter(c=>!c.voice).length} · {pending?pending+' to check':items.some(c=>c.automatic)?'Includes automatic':'Linked'}</span>}</span>
        <span aria-hidden>›</span>
      </button>})}
      {!unknown&&!linking&&selected&&rows.slice(start,start+pageSize).map((r,n)=>{
        const i = r.line
        const line = i===undefined?undefined:segments[i]
        return <div key={i??n} className={'rounded px-2 py-2 '+(i===active?'bg-accent-muted':'hover:bg-bg-hover')}>
          <div className="flex items-center gap-1">
            <button className="min-w-0 flex-1 text-left" onClick={()=>{
              if(tab==='picture'&&pictureControls.current)pictureControls.current(selected.picture.indexOf(r))
              else seek(r.start,true)
            }}>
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
        {query?(!selected&&!unknown&&!includeScript&&profiles.some(p=>label(p).toLowerCase().includes(query))
          ?'Try Include script only to see matching script names.':'No matches.'):selected&&tab==='picture'?'Open Faces and link a group to see appearances here.':
          selected&&tab==='scenes'&&!scenes.length?'No matching Continuity scenes loaded.':'No entries for this view.'}
      </div>}
    </div>
    </>}
  </SampleTranscript.Provider>
}
