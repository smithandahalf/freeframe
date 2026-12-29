'use client'

import * as React from 'react'
import Link from 'next/link'
import useSWR from 'swr'
import { ArrowUpRight, Check, Download, ListChecks, X } from 'lucide-react'
import { api } from '@/lib/api'
import { useAuthStore } from '@/stores/auth-store'
import { musicChecks, reviewCsv, reviewSearchText, reviewRows } from '@/lib/cut-review'
import { DIFF_KIND, type CutDiff } from '@/lib/cut-diff'
import { timecode, type CueSheet } from '@/lib/cue-sheet'
import { transcriptKey, type Transcript } from '@/lib/transcripts'
import { playheadKey, writePlayhead } from '@/lib/playhead'
import type { AdrList } from '@/lib/adr'
import type { VfxList } from '@/lib/vfx'
import type { DeliveryList } from '@/lib/vfx-deliveries'
import type { Comment } from '@/types'
import type { Doc } from './continuity-table'

const filters=['All','Needs review','VFX','Music','Dialogue','ADR','Continuity','Notes','Reviewed'] as const
const button='inline-flex items-center gap-1 rounded-md border border-border px-2 py-1.5 hover:bg-bg-hover disabled:opacity-50'
function useSource<T>(url:string|null) {
  return useSWR<T>(url,(key:string)=>api.get<T>(key),{revalidateOnFocus:false})
}
const transcript=(cut:CutDiff['to'])=>cut.version_id?transcriptKey(cut.asset_id,cut.version_id):null
function reviewToken(text:string) {
  // Keep only a local change fingerprint, never transcript or note contents.
  let a=0,b=0
  for(let i=0;i<text.length;i++){
    a=Math.imul(31,a)+text.charCodeAt(i)|0
    b=Math.imul(16777619,b)^text.charCodeAt(i)
  }
  return a.toString(36)+'.'+b.toString(36)
}

type Props={diff:CutDiff; project:string; selected:number|null; inspect:(i:number)=>void}
export function CutReview(props:Props) {
  const dialog=React.useRef<HTMLDialogElement>(null)
  const [open,setOpen]=React.useState(false)
  return <>
    <button type="button" className={button+' text-xs text-text-primary'} onClick={()=>{setOpen(true);dialog.current?.showModal()}}>
      <ListChecks size={15}/> Review changes
    </button>
    <dialog ref={dialog} aria-label="Review changes" onClose={()=>setOpen(false)} onKeyDown={e=>e.stopPropagation()}
      className="fixed m-auto h-[min(82vh,780px)] w-[min(94vw,920px)] overflow-hidden rounded-xl border border-border bg-bg-secondary text-left text-sm text-text-primary shadow-xl backdrop:bg-black/60">
      {open&&<ReviewBody {...props} close={()=>dialog.current?.close()}/>}
    </dialog>
  </>
}

function ReviewBody({diff,project,selected,inspect,close}:Props&{close:()=>void}) {
  const {from,to}=diff
  const uid=useAuthStore(s=>s.user?.id)
  const storage=uid?'ff:review-changes:'+JSON.stringify([uid,project,from.id,to.id,from.version_id,to.version_id]):null
  const [done,setDone]=React.useState<string[]>(()=>{
    try {
      const saved=storage && JSON.parse(localStorage.getItem(storage)??'[]')
      if(Array.isArray(saved))return saved.filter(v=>typeof v==='string')
    } catch {}
    return []
  })
  const [warning,setWarning]=React.useState('')
  const [filter,select]=React.useState<typeof filters[number]>('All')
  const [index,pick]=React.useState((selected??1)-1)
  const prev=useSource<Transcript>(transcript(from))
  const next=useSource<Transcript>(transcript(to))
  const oldMusic=useSource<CueSheet>('/edit-history/'+from.id+'/cues')
  const music=useSource<CueSheet>(to.current?'/assets/'+to.asset_id+'/cue-sheet':'/edit-history/'+to.id+'/cues')
  const vfx=useSource<VfxList>(to.current?'/assets/'+to.asset_id+'/vfx':'/edit-history/'+to.id+'/vfx')
  const delivery=useSource<DeliveryList>(to.current?'/projects/'+project+'/vfx-deliveries?cut='+to.asset_id:null)
  const adr=useSource<AdrList>('/assets/'+to.asset_id+'/adr?cut='+to.id)
  const continuity=useSource<Doc>('/assets/'+to.asset_id+'/continuity')
  const notes=useSource<Comment[]>(from.version_id?'/assets/'+from.asset_id+'/comments?version_id='+from.version_id:null)
  // A new AAF can arrive while the change list is open. Don't borrow
  // current tracker evidence from a different version in the stack.
  const cues=to.current&&music.data?.import?.version_id!==to.version_id?undefined:music.data?.cues
  const shots=to.current&&vfx.data?.import?.version_id!==to.version_id?undefined:vfx.data?.shots
  const sources=[prev,next,oldMusic,music,vfx,delivery,adr,continuity,notes]
  const loading=sources.some(s=>s.isLoading)
  const missing=[prev.data?.status!=='ready'&&'earlier transcript',next.data?.status!=='ready'&&'new transcript',
    !oldMusic.data?.cues&&'earlier music',!cues&&'new music',!shots&&'VFX',
    !delivery.data?.deliveries&&'delivery alignment',!adr.data?.lines&&'ADR',
    (!to.version_id||continuity.data?.version_id!==to.version_id)&&'continuity',!Array.isArray(notes.data)&&'notes'].filter(Boolean)
  const rows=React.useMemo(()=>reviewRows(diff,{
    before:prev.data?.status==='ready'?prev.data.segments:undefined,after:next.data?.status==='ready'?next.data.segments:undefined,
    oldMusic:oldMusic.data?.cues,music:cues,shots,deliveries:delivery.data?.deliveries,
    adr:adr.data?.lines,scenes:to.version_id&&continuity.data?.version_id===to.version_id?continuity.data.rows:undefined,
    notes:Array.isArray(notes.data)?notes.data:undefined,
  }).map(r=>({...r,token:reviewToken(JSON.stringify(r))})),[diff,prev.data,next.data,oldMusic.data,cues,shots,delivery.data,adr.data,to,continuity.data,notes.data])
  const marked=new Set(done)
  const matches=(r:typeof rows[number],f:typeof filters[number])=>({
    All:true,'Needs review':!marked.has(r.token),VFX:r.vfx.length>0,Music:!!(r.cues.length||r.oldCues.length||r.change.music.length),
    Dialogue:!!r.dialogue,ADR:!!r.adr.length,Continuity:!!r.scenes.length,Notes:!!r.notes.length,Reviewed:marked.has(r.token)
  })[f]
  const [query,search]=React.useState('')
  const indexText=React.useMemo(()=>rows.map(r=>reviewSearchText(r)+' '+timecode(r.change.new?.rec_in??r.change.at,to.fps)),[rows,to.fps])
  const terms=query.trim().toLowerCase().split(/\s+/)
  const results=query.trim()?rows.filter((_,i)=>terms.every(term=>indexText[i].includes(term))):rows
  const visible=results.filter(r=>matches(r,filter))
  const row=visible.find(r=>r.i===index)??visible[0]
  const remaining=visible.filter(r=>!marked.has(r.token)&&r!==row)
  const nextOpen=remaining.find(r=>r.i>row.i)??remaining[0]
  const list=React.useRef<HTMLDivElement>(null)
  React.useEffect(()=>{
    list.current?.querySelector('button[aria-pressed="true"]')?.scrollIntoView?.({block:'nearest'})
  },[row,filter,query])
  function toggle(){
    if(!row)return
    const updated=new Set(marked)
    if(updated.has(row.token))updated.delete(row.token)
    else updated.add(row.token)
    const values=rows.map(r=>r.token).filter(k=>updated.has(k))
    setDone(values)
    try{
      if(!storage)throw Error()
      localStorage.setItem(storage,JSON.stringify(values))
    } catch {setWarning('Review marks are temporary. Device storage is unavailable.')}
    if(filter==='Needs review'||filter==='Reviewed')pick(visible[visible.indexOf(row)+1]?.i??-1)
  }
  function download(){
    const a=document.createElement('a')
    a.href=URL.createObjectURL(new Blob([reviewCsv(visible)],{type:'text/csv;charset=utf-8'}))
    a.download='cut-changes-'+filter.toLowerCase().replaceAll(' ','-')+'.csv'
    a.click()
    setTimeout(()=>URL.revokeObjectURL(a.href),1000)
  }
  function link(tool:string,label:string,cut=to,rec=row.change.new?.rec_in??row.change.at){
    if(!cut.version_id)return null
    const page=tool==='screenplay'?'transcript':tool
    const q=new URLSearchParams()
    if(page==='transcript')q.set('version',cut.version_id)
    else if(page!=='continuity'&&!cut.current)q.set('cut',cut.id)
    if(tool==='screenplay')q.set('view','screenplay')
    return <Link className={button} href={'/projects/'+project+'/assets/'+cut.asset_id+'/'+page+'?'+q} onClick={e=>{
      if(e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return
      writePlayhead(playheadKey(cut.asset_id,cut.version_id),Math.max(0,(rec-cut.start_frame+(cut.frame_offset??0)+0.5)/cut.fps),cut.fps)
      close()
    }}>{label}<ArrowUpRight size={13}/></Link>
  }
  return <div className="flex h-full flex-col gap-3 p-4 text-xs">
    <div className="flex items-center gap-3">
      <h2 className="text-base font-semibold">Review changes</h2>
      <span className="text-text-secondary">{rows.filter(r=>marked.has(r.token)).length} of {rows.length} reviewed on this device</span>
      <button type="button" disabled={!visible.length||loading} className={'ml-auto '+button} onClick={download}><Download size={14}/> Export {visible.length} changes</button>
      <button type="button" aria-label="Close review" onClick={close}><X size={18}/></button>
    </div>
    <div className="flex flex-wrap gap-1">
      <input type="search" className="rounded border border-border bg-bg-primary px-2 py-1" placeholder="Shot, dialogue, cue, note…" aria-label="Search changes" value={query} onChange={e=>search(e.target.value)}/>
      {filters.map(f=><button type="button" key={f} aria-pressed={filter===f}
      className={'rounded-md px-2 py-1.5 '+(filter===f?'bg-accent-muted text-accent':'text-text-secondary hover:bg-bg-hover')}
      onClick={()=>select(f)}>{f} {results.filter(r=>matches(r,f)).length}</button>)}</div>
    {loading?<p role="status">Checking both cuts…</p>:!!missing.length&&<p className="text-amber-300">Unavailable · {missing.join(', ')}</p>}
    {warning&&<p role="alert">{warning}</p>}
    <div className="grid min-h-0 flex-1 grid-cols-[34%_1fr] gap-4">
      <div ref={list} className="overflow-auto rounded-lg border border-border bg-bg-primary p-1">
        {!visible.length&&<p className="p-3">No changes in this filter.</p>}
        {visible.map(r=><button key={r.token} type="button" onClick={()=>pick(r.i)} aria-pressed={row===r}
          className={'block w-full rounded-md p-2 text-left '+(r===row?'bg-accent-muted':'hover:bg-bg-hover')}>
          <span className="text-text-secondary">#{r.i+1} · {DIFF_KIND[r.change.kind].label} {marked.has(r.token)&&'✓'}</span>
          <span className="block truncate font-medium">{r.name}</span>
          <span className="font-mono text-text-tertiary">{timecode(r.change.new?.rec_in??r.change.at,to.fps)}</span>
        </button>)}
      </div>
      {row&&<section key={row.i} className="min-w-0 space-y-3 overflow-auto break-words pr-2">
        <div className="flex flex-wrap gap-2">
          <button type="button" className={button+' bg-accent-muted'} onClick={()=>{close();inspect(row.i)}}>Compare in Gang</button>
          <button type="button" disabled={!nextOpen||loading} className={button} onClick={()=>pick(nextOpen.i)}>Next unreviewed</button>
          <button type="button" disabled={loading} className={button} onClick={toggle}><Check size={14}/>{marked.has(row.token)?'Reopen':'Mark reviewed'}</button>
        </div>
        <h3 className="text-base font-semibold">{row.name}</h3>
        <p>{row.trim||DIFF_KIND[row.change.kind].label} · Shift {row.change.shift}f</p>
        <div className="flex flex-wrap gap-2">{row.change.old&&link('sync','Earlier source',from,row.change.old.rec_in)}
          {row.change.new&&link('sync','New source')}{!!row.vfx.length&&link('vfx','VFX')}{!!row.cues.length&&link('cue-sheet','Music')}
          {row.change.old&&!!row.oldCues.length&&link('cue-sheet','Earlier music',from,row.change.old.rec_in)}
          {!!row.adr.length&&link('adr','ADR')}{!!row.scenes.length&&link('continuity','Continuity')}
          {row.change.new&&link('screenplay','Screenplay')}</div>
        {row.vfx.map((v,i)=><p className="rounded bg-bg-tertiary p-2" key={i}>{v}</p>)}
        {row.oldCues.map(c=><p key={c.id}>Earlier music · {c.cue_number} {c.source_name}</p>)}
        {row.cues.map(c=><p key={'new'+c.id}>New music · {c.cue_number} {c.source_name} · {musicChecks(c,cues?.filter(v=>!v.hidden&&v.source_name===c.source_name).length??0)}</p>)}
        {row.dialogue&&<><h4 className="font-semibold">{row.dialogue} · check against picture</h4>
          <p className="text-text-secondary">Earlier · {row.before?.map(s=>s.text).join(' ')||'—'}</p>
          <p>New · {row.after?.map(s=>s.text).join(' ')||'—'}</p></>}
        {row.adr.map(l=><p key={l.id}>ADR {l.number} · {l.character} · {l.line}</p>)}
        {row.scenes.map(s=><p key={s.key}>Scene {s.number} · {s.heading}</p>)}
        {row.notes.map(n=><p key={n.id}>Open note on earlier cut · {n.body}</p>)}
      </section>}
    </div>
  </div>
}
