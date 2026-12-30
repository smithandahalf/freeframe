'use client'

import { useState } from 'react'
import { useSWRConfig } from 'swr'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import type { SheetRow } from '@/components/editorial/continuity-sheet'
import { api } from '@/lib/api'
import { transcriptKey, type Transcript, type TranscriptSegment } from '@/lib/transcripts'
import { useReviewStore } from '@/stores/review-store'

type Snapshot = {version_id:string|null; rows:SheetRow[]; job?:{state?:string}}
export type Correction =
  | {kind:'line'; index:number; line:TranscriptSegment; revision:string; count:number}
  | {kind:'scene'; row:SheetRow; sheet:Snapshot; revision:string; move?:{start:number; index:number; after:boolean}}

const field='mt-1 block w-full rounded border border-border bg-bg-primary p-2 text-sm text-text-primary'
const action='rounded border border-border px-2 py-1 hover:bg-bg-hover'
const fields=['number','int_ext','location','dn','description'] as const

export function correctScene(rows:SheetRow[], draft:SheetRow, remove:boolean) {
  const sorted=[...rows].sort((a,b)=>a.start-b.start)
  const index=sorted.findIndex(r=>r.id===draft.id)
  const row=sorted[index]
  if(!row)throw Error('Scene no longer available.')
  const previous=sorted[index-1]
  const shared=previous && Math.abs(previous.end-row.start)<0.001
  const move=draft.start!==row.start
  if(!remove && move && (!Number.isFinite(draft.start) || draft.start<0 || draft.start>=row.end ||
    (previous && (draft.start<=previous.start || (!shared && draft.start<previous.end))) ||
    (sorted[index+1] && draft.start>=sorted[index+1].start)))
    throw Error('Choose a start within this scene or the adjoining previous scene.')
  const by={...row.by}
  for(const key of fields)if(row[key]!==draft[key])by[key]='you'
  return rows.flatMap(r=>{
    if(r.id===row.id)return remove?[]:[{...draft,by}]
    if(shared && previous.id===r.id && (remove || move))return [{...r,end:remove?row.end:draft.start}]
    return [r]
  })
}

export function ScreenplayEdit({names,target,asset,version,segments,tc,close}:{
  names?:string[];target:Correction; asset:string; version:string; segments:TranscriptSegment[]
  tc:(t:number)=>string; close:(message?:string)=>void
}) {
  const {mutate}=useSWRConfig()
  const [error,setError]=useState('')
  const [remove,setRemove]=useState(false)
  const move=target.kind==='scene'?target.move:undefined
  const [scene,setScene]=useState(target.kind==='scene' ? {...target.row,start:move?.start??target.row.start} : null)
  const [speaker,setSpeaker]=useState(target.kind==='line'?target.line.speaker??'':'')
  const [text,setText]=useState(target.kind==='line'?target.line.text:'')
  const previous=target.kind==='scene'?segments.filter(s=>s.start<target.row.start).at(-1):null
  const key=transcriptKey(asset,version)
  const sheetKey='/assets/'+asset+'/continuity/sheet'
  async function save(){
    setError('')
    try{
      if(target.kind==='line'){
        const changes:{speaker?:string|null;text?:string}={}
        const words=text.trim().replace(/\s+/g,' ')
        if(!words)throw Error('Enter the words spoken on this line.')
        if(text!==target.line.text)changes.text=words
        if(speaker.trim()!==(target.line.speaker??''))changes.speaker=speaker.trim()||null
        if(!Object.keys(changes).length)throw Error('Change the speaker or the words first.')
        const fresh=await api.get<Transcript>(key)
        if(!target.revision || fresh.status!=='ready' || fresh.updated_at!==target.revision ||
          fresh.segments.length!==target.count || JSON.stringify(fresh.segments[target.index])!==JSON.stringify(target.line)){
          await mutate(key,fresh,{revalidate:false})
          throw Error('The transcript changed. Close and reopen this line to review it.')
        }
        const result=await api.patch<Transcript>(key+'/segments/'+target.index,{...changes,expect_count:target.count})
        await mutate(key,result,{revalidate:false})
        close('Saved to the transcript.')
      }else if(scene){
        const rows=correctScene(target.sheet.rows,scene,remove)
        const fresh=await api.get<Snapshot>(sheetKey)
        if(fresh.version_id!==version || JSON.stringify(fresh.rows)!==JSON.stringify(target.sheet.rows)){
          await mutate(sheetKey,fresh,{revalidate:false})
          throw Error('Continuity changed. Close and reopen this scene to review it.')
        }
        if(['running','queued','stopping'].includes(fresh.job?.state??''))throw Error('Wait for Continuity to finish, then try again.')
        if(!remove && scene.start!==target.row.start){
          const transcript=await api.get<Transcript>(key)
          if(transcript.status!=='ready'||!target.revision||transcript.updated_at!==target.revision)
            throw Error('The transcript changed. Refresh before moving this scene.')
        }
        const result=await api.put<Snapshot>(sheetKey,{rows})
        await mutate(sheetKey,result,{revalidate:false})
        if(result.version_id!==version)throw Error('The current cut changed. Check Continuity before continuing.')
        close(move?'Scene moved to '+tc(scene.start)+' in Screenplay and Continuity.':remove?'Scene break removed from Continuity. Dialogue kept.':'Scene saved to Continuity.')
      }
    }catch(e){
      setError(e instanceof Error?e.message:'Could not save. Check your connection and try again.')
      throw e
    }
  }
  return <ConfirmDialog open onOpenChange={open=>{if(!open)close()}} onConfirm={save} error={error}
    title={move?'Move scene heading?':remove?'Remove scene break?':scene?'Edit scene':'Edit line'}
    description={move?'Updates the scene boundary in Continuity and the tools that use it. Dialogue timing stays the same.':remove?'This deletes the scene row, including its notes and links, from Continuity. An adjoining previous scene will extend through this one. Dialogue and the source script stay intact.':
      scene?'Changes are shared with Continuity for this cut.':'Changes are shared with the transcript for this cut.'}
    variant={remove?'danger':'default'} confirmLabel={move?'Move scene':remove?'Remove scene break':scene?'Save scene':'Save line'}>
    <div className="max-h-[50dvh] space-y-3 overflow-y-auto text-xs text-text-secondary">
      {move && target.kind==='scene'?<>
        <p className="text-sm font-bold text-text-primary">{[target.row.number,target.row.int_ext,target.row.location,target.row.dn].filter(Boolean).join(' ')||'Scene'}</p>
        <p>{tc(target.row.start)} → {tc(move.start)}</p>
        <p>{move.after?'After':'Before'} “{segments[move.index]?.text}”</p>
      </>:!scene?<>
        <label className="block">Speaker<input list="screenplay-speakers" className={field} value={speaker} maxLength={80} placeholder="Unknown" onChange={e=>setSpeaker(e.target.value)} /></label>
        <datalist id="screenplay-speakers">{names?.map(n=><option key={n} value={n}/>)}</datalist>
        <label className="block">Dialogue<textarea className={field} rows={5} maxLength={2000} value={text} onChange={e=>setText(e.target.value)} /></label>
      </>:remove?<p>{[scene.number,scene.location,scene.description,scene.notes].filter(Boolean).join(' · ')}</p>:<>
        <div className="grid grid-cols-3 gap-2">
          <label>Number<input className={field} maxLength={120} value={scene.number} onChange={e=>setScene({...scene,number:e.target.value})}/></label>
          <label>INT / EXT<select className={field} value={scene.int_ext} onChange={e=>setScene({...scene,int_ext:e.target.value})}>
            {['','INT','EXT','INT/EXT'].map(v=><option value={v} key={v}>{v||'—'}</option>)}</select></label>
          <label>Day / night<input className={field} maxLength={120} value={scene.dn} onChange={e=>setScene({...scene,dn:e.target.value})}/></label>
        </div>
        <label className="block">Location<input className={field} maxLength={120} value={scene.location} onChange={e=>setScene({...scene,location:e.target.value})}/></label>
        <label className="block">Description<textarea className={field} rows={4} maxLength={4000} value={scene.description} onChange={e=>setScene({...scene,description:e.target.value})}/></label>
        <button type="button" className={action} onClick={()=>setScene({...scene,description:''})}>Clear description</button>
        <p>Scene starts at {tc(scene.start)}</p>
        <div className="flex flex-wrap gap-2">
          {previous&&<button type="button" className={action} onClick={()=>setScene({...scene,start:previous.start})}>Before previous line</button>}
          <button type="button" className={action} onClick={()=>setScene({...scene,start:useReviewStore.getState().playheadTime})}>At playhead</button>
        </div>
        <button type="button" className="text-status-error hover:underline" onClick={()=>{setError('');setRemove(true)}}>Remove scene break…</button>
      </>}
    </div>
  </ConfirmDialog>
}
