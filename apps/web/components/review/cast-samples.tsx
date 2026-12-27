'use client'

import * as React from 'react'
import { samples, type Candidate } from '@/lib/cast-evidence'
import { useReviewStore } from '@/stores/review-store'

const button='rounded border border-border px-2 py-1 hover:bg-bg-hover disabled:opacity-50'
export type Audition=(start:number,end:number,sequence?:{signal:AbortSignal;done:(ok:boolean)=>void})=>void

export function Portrait({photo}:{photo:Candidate['photo']}) {
  // Crops never leave the device for image optimization.
  // eslint-disable-next-line @next/next/no-img-element
  return photo?<img alt="" width={44} height={44} className="size-14 shrink-0 rounded-lg object-cover" src={'data:image/jpeg;base64,'+photo.jpeg}/>:null
}

export function CastSamples({items,link,audition,names,busy,tc,target,dialogue}:{
  dialogue?:{start:number;end:number}[];target?:string;items:Candidate[];link:(c:Candidate|Candidate[],name:string)=>void;audition:Audition;names:string;busy:boolean;tc:(n:number)=>string
}){
  const [limit,more]=React.useState(target?8:3)
  const [playing,play]=React.useState('')
  const [editing,edit]=React.useState('')
  const [draft,type]=React.useState('')
  const [checked,check]=React.useState<string[]>([])
  const [batchName,setBatchName]=React.useState('')
  const destination=target||batchName.trim()
  const selected=items.filter(c=>!c.linked&&!c.voice&&checked.includes(c.id))
  const controller=React.useRef<AbortController|null>(null)
  React.useEffect(()=>()=>controller.current?.abort(),[])
  function stop(){controller.current?.abort();play('')}
  function listen(id:string,rows:{start:number;end:number}[]){
    stop()
    if(playing===id)return
    const {signal}=controller.current=new AbortController()
    const queue=samples(rows)
    function next(ok:boolean){
      if(signal.aborted)return
      const row=queue.shift()
      if(!ok||!row){play('');return}
      audition(row.start,Math.min(row.end,row.start+5),{signal,done:next})
    }
    play(id)
    next(true)
  }
  return <>
    {!!selected.length&&<div className="sticky top-0 z-10 mb-2 flex flex-wrap items-center gap-2 rounded bg-bg-secondary p-2">
      {!target&&<input className="min-w-24 flex-1 rounded border border-border bg-bg-primary p-1" aria-label="Character for selected faces"
        placeholder="Choose or type a character" maxLength={80} list={names} value={batchName} onChange={e=>setBatchName(e.target.value)}/>}
      <button className={button+' bg-accent-muted text-text-primary'} disabled={busy||!destination} onClick={()=>{
        stop()
        link(selected,destination)
        setBatchName('')
        check([])
      }}>Link {selected.length} face {selected.length===1?'group':'groups'}{destination?' to '+destination:''}</button>
      <button className={button} onClick={()=>{check([]);setBatchName('')}}>Clear</button>
    </div>}
    {!items.length&&!!dialogue?.length&&<button className={button} onClick={()=>listen('dialogue',dialogue)}>
      {playing==='dialogue'?'Stop':'▶ Play sample dialogue'}
    </button>}
    {items.slice(0,limit).map(c=>{
      const proposed=c.name||c.suggestion
      const title=(c.voice?'Voice ':'Face ')+(Number(c.id.slice(1))+1)
      const match=target||proposed
      return <div key={c.id} className="mb-2 flex items-center gap-3 rounded-lg border border-border bg-bg-primary p-2">
        {!c.linked&&!c.voice&&items.length>1&&<input type="checkbox" aria-label={'Select '+title} disabled={busy}
          checked={checked.includes(c.id)} onChange={e=>check(e.target.checked?[...checked,c.id]:checked.filter(id=>id!==c.id))}/>}
        <Portrait photo={c.photo}/>
        <div className="min-w-0 flex-1">
          <div className="font-medium text-text-primary">{title} · {c.rows.length} {c.voice?(c.rows.length===1?'clip':'clips'):(c.rows.length===1?'appearance':'appearances')}</div>
          <div className="my-1 break-words">{c.linked?'Linked to '+c.name:(c.suggestion?'Suggested for '+c.suggestion+' · ':'')+c.reason}</div>
          <Moments rows={c.rows} voice={c.voice} title={title} tc={tc} stop={stop} audition={audition}/>
          <div className="mt-1 flex flex-wrap items-center gap-1">
            {c.voice&&c.rows.length>1&&<button className={button} onClick={()=>listen(c.id,c.rows)}>{playing===c.id?'Stop':'▶ Play '+samples(c.rows).length+' samples'}</button>}
            {editing===c.id?<>
              <input className="min-w-24 flex-1 rounded border border-border bg-bg-secondary p-1" aria-label="Character name" maxLength={80} list={names} value={draft} onChange={e=>type(e.target.value)}/>
              <button disabled={busy||!draft.trim()} className={button} onClick={()=>{stop();check(checked.filter(id=>id!==c.id));link(c,draft.trim());edit('')}}>Confirm</button>
              <button onClick={()=>edit('')}>Cancel</button>
            </>:<>
              {match&&<button className={button+(c.linked?'':' bg-accent-muted text-text-primary')} disabled={busy} onClick={()=>{
                stop()
                check(checked.filter(id=>id!==c.id))
                link(c,c.linked?'':match)
              }}>{c.linked?'Unlink':target?'Link '+(c.voice?'voice':'face')+' to '+target:'Confirm '+proposed}</button>}
              <button className={button} disabled={busy} onClick={()=>{edit(c.id);type(proposed||target||'')}}>{target||proposed?'Change':'Identify'}</button>
            </>}
          </div>
        </div>
      </div>
    })}
    {items.length>limit&&<button className={button} onClick={()=>more(limit+10)}>Show more matches</button>}
  </>
}

export function Moments({rows,voice,title,tc,stop,audition}:{
  rows:{start:number;end:number}[];voice:boolean;title:string;tc:(n:number)=>string;stop:()=>void;audition:Audition
}){
  const seek=useReviewStore(s=>s.seekTo)
  const [cursor,setCursor]=React.useState(0)
  const current=Math.max(0,Math.min(cursor,rows.length-1))
  const unit=voice?'clip':'appearance'
  function show(index:number){
    stop()
    setCursor(index)
    const row=rows[index]
    if(voice)audition(row.start,row.end)
    else seek(row.start,true)
  }
  return <div className="flex flex-wrap items-center gap-1" role="group" aria-label={title+' '+unit+'s'}>
    <button className={button} onClick={()=>show(current)}>{voice?'Play clip':'Show in cut'}</button>
    {rows.length>1&&<button className={button} aria-label={'Previous '+unit} disabled={!current} onClick={()=>show(current-1)}>‹</button>}
    <span aria-live="polite" className="tabular-nums">{current+1} of {rows.length}</span>
    {rows.length>1&&<button className={button} aria-label={'Next '+unit} disabled={current===rows.length-1} onClick={()=>show(current+1)}>›</button>}
    {rows.length>1?<select className="min-w-0 max-w-full rounded bg-bg-secondary py-1 font-mono" aria-label={'Jump to '+unit}
      value={current} onChange={e=>show(Number(e.target.value))}>
      {rows.map((row,i)=><option key={i} value={i}>{i+1} · {tc(row.start)}</option>)}
    </select>:<span>{tc(rows[0].start)}</span>}
  </div>
}
