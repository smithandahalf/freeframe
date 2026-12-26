'use client'

import * as React from 'react'
import type { TranscriptSegment } from '@/lib/transcripts'
import { manifest, timingJob, openStudio, type SceneContext, type Decision, type Scope } from '@/lib/studio-review'
import { useAuthStore } from '@/stores/auth-store'

type Props = {
  project:string; asset:string; version:string; revision:string; segments:TranscriptSegment[]
  tc:(t:number)=>string; audition:(a:number,b:number)=>void
  approve:(i:number,name:string)=>Promise<string|false>
  canSave:boolean; scenes:SceneContext[]; loadingSheet:boolean
}
const btn='inline-flex min-h-8 items-center rounded border border-border px-2 hover:bg-bg-hover disabled:opacity-40'
const input='h-8 min-w-0 rounded border border-border bg-bg-primary px-2 text-text-primary'
const filters=['All','High','Review','Unknown'] as const
type Filter=typeof filters[number]
function kind(r:Decision):Filter {return r.level==='high'?'High':r.level==='medium'?'Review':'Unknown'}
function download(scope:Scope,segments:TranscriptSegment[],scenes?:SceneContext[]) {
  if(scenes&&!window.confirm('Save dialogue, line start and end times, character names and cut IDs in an unencrypted editor.json file? Use a private local folder.'))return
  const link=document.createElement('a')
  link.download=scenes?'editor.json':'job.json'
  link.href=URL.createObjectURL(new Blob([JSON.stringify(scenes?manifest(scope,segments,scenes):timingJob(scope,segments))],{type:'application/json'}))
  link.click()
  window.setTimeout(()=>URL.revokeObjectURL(link.href),30000)
}

export function StudioReview({project,asset,version,revision,segments,tc,audition,approve,canSave,scenes,loadingSheet}:Props) {
  const [batch,setBatch]=React.useState<{revision:string; rows:Decision[]}|null>(null)
  const [filter,select]=React.useState<Filter>('All')
  const [pos,move]=React.useState(0)
  const [busy,setBusy]=React.useState(false)
  const [notice,setNotice]=React.useState('')
  const [correction,setCorrection]=React.useState('')
  const file=React.useRef<HTMLInputElement>(null)
  const key=React.useRef<HTMLInputElement>(null)
  const scope=():Scope=>({project,asset,version,revision,origin:window.location.origin})
  React.useEffect(()=>{
    const reset=()=>{setBatch(null);setCorrection('');setNotice('')}
    window.addEventListener('pagehide',reset)
    return ()=>window.removeEventListener('pagehide',reset)
  },[])
  const rows=batch?.rows??[]
  const shown=filter==='All'?rows:rows.filter(r=>kind(r)===filter)
  const at=Math.min(pos,Math.max(0,shown.length-1))
  const row=shown[at]
  const change=(i:number)=>{move(i);setCorrection('');setNotice('')}
  async function unlock(){
    const f=file.current?.files?.[0], password=key.current?.value
    if(!f||!password){setNotice('Select a report and enter its key.');return}
    const user=useAuthStore.getState().user?.id
    if(!user)return
    setBusy(true)
    try {
      const list=await openStudio(f,password,scope(),segments)
      if(useAuthStore.getState().user?.id!==user)return
      setBatch({revision,rows:list});change(0);select('All')
    }catch(e){setNotice(e instanceof Error?e.message:'Cannot open report.')}
    finally{if(key.current)key.current.value='';setBusy(false)}
  }
  function remove(r:Decision,next:string) {
    setBatch(b=>b&&{revision:next,rows:b.rows.filter(x=>x.i!==r.i)})
    change(at)
  }
  async function confirmOne(r:Decision,name:string){
    if(!name||name.length>80||busy||!canSave||revision!==batch?.revision)return
    if(!window.confirm('Save “'+name+'” to this one line in the real transcript? This does not enroll a new reference.'))return
    setBusy(true)
    try {
      const next=await approve(r.i,name)
      if(next){remove(r,next);setNotice('Saved one speaker.')}
      else setNotice('Could not save. Check for transcript changes.')
    }catch{setNotice('Could not save. Check the transcript.')}
    finally{setBusy(false)}
  }
  return <section className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-1 py-2">
    <div className="flex flex-wrap items-center gap-2">
      <strong className="text-sm text-text-primary">Match saved references</strong>
      {batch&&<button disabled={busy} className={btn+' ml-auto'} onClick={()=>{setBatch(null);change(0)}}>Forget</button>}
    </div>
    {!canSave&&<p>Read only · This server does not support protected speaker saves.</p>}
    {notice&&<p role="status">{notice}</p>}
    {!batch?<>
      <p>For manual matching with saved character references, download both files (job.json and editor.json) in a private folder beside edit.mov. The editor file contains dialogue and names.</p>
      <div className="flex flex-wrap gap-2">
        <button className={btn} disabled={!revision} onClick={()=>download(scope(),segments)}>Download scan instructions</button>
        <button className={btn} disabled={!revision||loadingSheet} onClick={()=>download(scope(),segments,scenes)}>Download dialogue and names</button>
      </div>
      <p>{loadingSheet?'Checking Continuity…':scenes.length?'Includes matching Continuity context where available.':'No matching Continuity sheet. Only existing line scene IDs are included.'}</p>
      <p>Use the offline Studio helper with suggest --review-out. Select its encrypted report below. Use the report key, never the vault passphrase.</p>
      <input type="file" ref={file} accept=".ffreview" aria-label="Studio report"/>
      <input type="password" autoComplete="off" className={input} ref={key} placeholder="Report key" aria-label="Studio report key"/>
      <button className={btn} disabled={busy||!revision} onClick={()=>void unlock()}>Open in this tab</button>
      {!revision&&<p>Transcript revision unavailable. Refresh before exporting.</p>}
    </>:revision!==batch.revision?<p role="alert">The transcript changed. Forget this report and run a new analysis.</p>:<>
      <div className="flex flex-wrap gap-1">{filters.map(f=><button key={f} disabled={busy} aria-pressed={filter===f}
        className={btn+' aria-pressed:bg-accent-muted'} onClick={()=>{select(f);change(0)}}>
        {f} {f==='All'?rows.length:rows.filter(r=>kind(r)===f).length}</button>)}</div>
      {row?<div className="flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <button className={btn} disabled={busy||!at} onClick={()=>change(at-1)}>Previous</button>
          <span>{at+1} / {shown.length}</span>
          <button className={btn} disabled={busy||at+1>=shown.length} onClick={()=>change(at+1)}>Next</button>
          <button className={btn+' ml-auto'} onClick={()=>audition(row.start,row.end)}>▶ {tc(row.start)}</button>
        </div>
        <div className="rounded-lg bg-bg-primary p-3">
          <div>{row.speaker||'Unassigned'} · {row.level} confidence</div>
          <p className="mt-2 text-sm text-text-primary">{row.text}</p>
        </div>
        <strong className="text-sm text-text-primary">{row.name?'Suggested · '+row.name:row.possible?'Possible · '+row.possible:'Unknown speaker'}</strong>
        {row.presence.length>0&&<p>On screen · {row.presence.join(', ')}</p>}
        {row.motion.length>0&&<p>Mouth motion · {row.motion.join(', ')}</p>}
        {row.voice&&<p>Closest voice · {row.voice}</p>}
        {row.script&&<p>Script · {row.script}</p>}
        <details className="rounded border border-border px-2 py-1.5">
          <summary className="cursor-pointer">Evidence details</summary>
          <div className="mt-2 space-y-1 tabular-nums">
            <p>Clean speech · {row.cleanSeconds.toFixed(3)} s</p>
            <p>Voice groups · {row.groups.map(g=>'V'+g).join(', ')||'None'}</p>
            {row.voiceMatch&&<>
              <p>Voice similarity · {row.voiceMatch.score.toFixed(4)} · {row.voiceMatch.references} references used</p>
              <p>Runner-up margin · {row.voiceMatch.gap?.toFixed(4)??'No runner-up'}</p>
            </>}
            {row.scriptMatch&&<>
              <p>Script similarity · {row.scriptMatch.similarity.toFixed(3)}</p>
              <p>{row.scriptMatch.scene?'Scene matched':'No scene match'} · {row.scriptMatch.neighbors} matching adjacent lines</p>
            </>}
            <p>Similarity scores are not probabilities.</p>
          </div>
        </details>
        {row.support.length>0&&<p>Support · {row.support.join(', ')}</p>}
        {row.conflicts.length>0&&<p className="text-amber-400">Conflicts · {row.conflicts.join(', ')}</p>}
        {row.flags.length>0&&<p>{row.flags.join(' · ')}</p>}
        <div className="flex flex-wrap gap-2">
          {canSave&&row.name&&<button disabled={busy} className={btn+' text-accent'} onClick={()=>void confirmOne(row,row.name!)}>Confirm {row.name}</button>}
          <button disabled={busy} className={btn} onClick={()=>remove(row,revision)}>Dismiss</button>
        </div>
        {canSave&&<div className="flex gap-2">
          <input className={input+' flex-1'} value={correction} autoComplete="off" disabled={busy} maxLength={80}
            onChange={e=>setCorrection(e.target.value)} placeholder="Enter verified speaker" aria-label="Verified speaker"/>
          <button className={btn} disabled={busy||!correction.trim()} onClick={()=>void confirmOne(row,correction.trim())}>Save</button>
        </div>}
      </div>:<p>No remaining lines in this filter.</p>}
      <p>Leaving Studio clears this queue and dismissals. Saved speakers stay in the transcript.</p>
    </>}
  </section>
}
