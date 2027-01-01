'use client'

import { useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import Link from 'next/link'
import { PanelRight, X } from 'lucide-react'
import useSWR from 'swr'
import { api } from '@/lib/api'
import { useReviewStore } from '@/stores/review-store'
import { useAuthStore } from '@/stores/auth-store'
import { useEditHistory } from '@/lib/edit-history'
import { transcriptKey, type Transcript } from '@/lib/transcripts'
import { useSourceBase, type VfxList } from '@/lib/vfx'
import type { CueSheet } from '@/lib/cue-sheet'
import type { AdrList } from '@/lib/adr'
import { inspectCut, type ScriptData, type SheetData } from '@/lib/cut-inspector'
import { reviewHref } from '@/lib/review-tools'
import { SessionList } from './session-list'

type Props={project:string;asset:string;version?:string|null;review:boolean;cutId?:string|null}
const button='rounded-md border border-border px-2 py-1.5 text-xs hover:bg-bg-hover aria-pressed:border-teal-400/50 aria-pressed:bg-teal-400/10 aria-pressed:text-teal-300'
function read<T>(key:string){return api.get<T>(key)}
const options={revalidateOnFocus:false,shouldRetryOnError:false,keepPreviousData:false}
const stamp=(seconds:number)=>Math.floor(seconds/60)+':'+String(Math.floor(seconds%60)).padStart(2,'0')

export function CutInspector(props:Props){
  const current=useReviewStore(s=>props.review&&s.currentAsset?.id===props.asset&&s.currentVersion?.asset_id===props.asset?s.currentVersion.id:null)
  const user=useAuthStore(s=>s.user?.id)
  const version=props.review?current:props.version
  if(!user||!version)return null
  return <Launcher {...props} key={JSON.stringify([user,props.project,props.asset,version,props.cutId])} version={version}/>
}

function Launcher(props:Props & {version:string}){
  const [open,toggle]=useState(false)
  return <>
    <button type="button" className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-teal-300 hover:bg-bg-hover"
      aria-expanded={open} aria-label="Cut inspector" title="Overview, scenes, checks and notes" onClick={()=>toggle(!open)}>
      <PanelRight size={15}/>Inspect
    </button>
    {open&&createPortal(<Drawer {...props} close={()=>toggle(false)}/>,document.body)}
  </>
}

function Drawer({asset,project,version,review,cutId,close}:Props & {version:string;close:()=>void}){
  const cuts=useEditHistory(project)
  const choices=cuts?.filter(c=>c.asset_id===asset&&c.version_id===version)??[]
  const cut=cutId?choices.find(c=>c.id===cutId):choices.find(c=>c.current)??(choices.length===1?choices[0]:undefined)
  const key=transcriptKey(asset,version)
  const base='/assets/'+asset
  const track=cut?.current?base:cut?'/edit-history/'+cut.id:null
  const sheet=useSWR<SheetData>(base+'/continuity/sheet',read<SheetData>,options)
  const script=useSWR<ScriptData>(sheet.data?.version_id===version&&sheet.data.rows.some(r=>r.script_key)?key+'/script-actions':null,read<ScriptData>,options)
  const transcript=useSWR<Transcript>(key,read<Transcript>,options)
  const vfx=useSWR<VfxList>(track?track+'/vfx':null,read<VfxList>,options)
  const music=useSWR<CueSheet>(track?track+(cut?.current?'/cue-sheet':'/cues'):null,read<CueSheet>,options)
  const adr=useSWR<AdrList>(cut?base+'/adr?cut='+cut.id:null,read<AdrList>,options)
  const {fps,startFrames,hasStart,duration}=useSourceBase(asset,version)??{}
  const source=useMemo(()=>fps&&startFrames!==undefined?{fps,startFrames,hasStart,duration}:null,
    [fps,startFrames,hasStart,duration])
  const [tab,show]=useState('Overview')
  const [filter,search]=useState('')
  const [selection,pick]=useState('')
  const [left,dock]=useState(false)
  const [size,resize]=useState(360)
  const [limit,more]=useState(30)
  const [area,choose]=useState('')
  const data=useMemo(()=>inspectCut({asset,version,cut,source,vfx:vfx.error?undefined:vfx.data,
    music:music.error?undefined:music.data,adr:adr.error?undefined:adr.data,
    transcript:transcript.error?undefined:transcript.data,sheet:sheet.error?undefined:sheet.data,
    script:script.error?undefined:script.data}),[asset,version,cut,source,vfx.data,vfx.error,music.data,music.error,
      adr.data,adr.error,transcript.data,transcript.error,sheet.data,sheet.error,script.data,script.error])
  const scenes=data.scenes.filter(s=>s.index.includes(filter.trim().toLowerCase()))
  const selected=scenes.find(s=>s.row.id===selection)
  const checks=data.items.filter(i=>i.checks.length)
  const pending=checks.filter(i=>(!area||i.area===area)&&[i.title,...i.checks].join(' ').toLowerCase().includes(filter.trim().toLowerCase()))
  const busy=[sheet,script,transcript,vfx,music,adr].some(s=>s.isLoading)
  const label=cut?.version_name||cut?.asset_name||'Selected video'
  const go=(t:number)=>review?<button className={button} onClick={()=>{
    const state=useReviewStore.getState()
    if(state.currentAsset?.id===asset&&state.currentVersion?.id===version)state.seekTo(t,true)
  }}>Show at {stamp(t)}</button>:<Link prefetch={false} className={button} href={reviewHref(project,asset,version,null)+'&t='+t}>Review at {stamp(t)}</Link>
  function page(name:string,dept=''){show(name);choose(dept);search('');more(30)}
  return <section role="dialog" aria-label="Cut inspector" style={{width:size}}
    className={'fixed top-16 bottom-4 z-[85] flex max-w-[95vw] flex-col gap-3 rounded-xl border border-border bg-bg-elevated p-4 text-sm text-text-primary shadow-2xl print:hidden '+(left?'left-3':'right-3')}
    onKeyDown={e=>{if(e.defaultPrevented||!e.currentTarget.contains(e.target as Node))return
      e.stopPropagation()
      if(e.key==='Escape')close()}}>
    <div className="flex items-center gap-2">
      <strong className="flex-1 truncate" title={label}>{label} {cut?.version_number?'· v'+cut.version_number:''}</strong>
      <button className={button} onClick={()=>dock(!left)}>{left?'Right':'Left'}</button>
      <button aria-label="Close inspector" onClick={close}><X size={17}/></button>
    </div>
    <div className="flex flex-wrap gap-1">{['Overview','Scenes','Checks','Notes'].map(t=><button key={t} className={button} aria-pressed={tab===t} onClick={()=>page(t)}>{t}</button>)}</div>
    {busy?<p role="status">Checking this version…</p>:!!data.unavailable.length&&<p className="text-xs text-text-secondary">Unavailable for this cut · {data.unavailable.join(', ')}</p>}
    {(tab==='Scenes'||tab==='Checks')&&<input className="rounded-md border border-border bg-bg-primary p-2" aria-label="Search inspector" value={filter} placeholder={tab==='Scenes'?'Scene, character, dialogue or cue':'Search checks'} onChange={e=>{search(e.target.value);more(30)}}/>}
    <div key={tab+area} className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain">
      {tab==='Overview'&&<>
        <p className="text-xs text-text-secondary">Selected cut · {data.scenes.length} timed scenes · {checks.length} items to check</p>
        {['VFX','Music','ADR'].filter(d=>!data.unavailable.includes(d)).map(d=>{
          const n=data.items.filter(i=>i.area===d).length
          const count=checks.filter(i=>i.area===d).length
          return <button key={d} className={button+' w-full text-left'} onClick={()=>page('Checks',d)}>
            <span className="float-right text-amber-300">{count} to check</span>{d} · {n}
            <div className="my-2 h-1 rounded bg-bg-primary"><div className="h-full rounded bg-teal-400" style={{width:n?100*(n-count)/n+'%':0}}/></div>
          </button>
        })}
        <h3>Longest scenes</h3>
        {[...data.scenes].sort((a,b)=>(b.row.end-b.row.start)-(a.row.end-a.row.start)).slice(0,6).map(s=>
          <button key={s.row.id} className={button+' w-full text-left'} onClick={()=>{pick(s.row.id);page('Scenes')}}>
            <span className="float-right text-text-secondary">{(s.row.end-s.row.start).toFixed(1)}s</span>{s.heading}
          </button>)}
      </>}
      {tab==='Scenes'&&<>
        {selected&&<article className="space-y-2 rounded-lg border border-teal-400/40 bg-teal-400/5 p-3">
          <strong>{selected.heading}</strong>
          <p>{selected.row.characters.join(' · ')}</p>
          {go(selected.row.start)}
          <SessionList project={project} label="Queue scene" items={[{source:label,title:selected.heading,detail:stamp(selected.row.start)+' · '+version}]}/>
          {selected.action&&<><h4 className="text-xs text-teal-300">Screenplay</h4><p className="whitespace-pre-line">{selected.action}</p></>}
          {selected.row.description&&<><h4 className="text-xs text-teal-300">Continuity</h4><p>{selected.row.description}</p></>}
          {selected.dialogue.map((line,i)=><p className="border-l border-border pl-2" key={i}>{line}</p>)}
          {selected.linked.map(i=><p key={i.area+i.id} className="text-xs">{i.area} · {i.title}</p>)}
        </article>}
        {!scenes.length&&!busy&&<p>No matching scenes from this version’s Continuity sheet.</p>}
        {scenes.slice(0,limit).map(s=><button key={s.row.id} aria-pressed={s===selected} className={button+' w-full text-left'} onClick={e=>{pick(s.row.id);e.currentTarget.parentElement?.scrollTo(0,0)}}>{stamp(s.row.start)}　{s.heading}</button>)}
      </>}
      {tab==='Checks'&&<>
        {area&&<button className={button} onClick={()=>choose('')}>{area} ×</button>}
        {!!pending.length&&<SessionList project={project} label={'Queue '+pending.length+' checks'} items={pending.map(i=>({title:i.title,source:i.area,detail:[label,version,stamp(i.from),...i.checks].join(' · ')}))}/>}
        {!pending.length&&!busy&&<p>No matching checks in available lists.</p>}
        {pending.slice(0,limit).map(i=><div key={i.area+i.id} className="space-y-1 border-t border-border py-2">
          <p>{i.area} · {i.title}</p><p className="text-xs text-amber-300">{i.checks.join(' · ')}</p>{go(i.from)}
        </div>)}
      </>}
      {tab==='Notes'&&<><p>Keep a private checklist across tools. Export it before reloading or signing out.</p><SessionList project={project}/></>}
      {(tab==='Scenes'?scenes.length:tab==='Checks'?pending.length:0)>limit&&<button className={button} onClick={()=>more(limit+30)}>Show more</button>}
    </div>
    <label className="flex items-center gap-2 text-xs text-text-secondary">Panel width<input type="range" min="310" max="560" value={size} onChange={e=>resize(Number(e.target.value))}/></label>
    <p className="text-xs text-amber-200">Preview · saved project edits are live.</p>
  </section>
}
