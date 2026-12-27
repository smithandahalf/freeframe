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
  dialogue?:{start:number;end:number}[];target?:string;items:Candidate[];link:(c:Candidate,name:string)=>void;audition:Audition;names:string;busy:boolean;tc:(n:number)=>string
}){
  const [limit,more]=React.useState(target?8:3)
  const [playing,play]=React.useState('')
  const [editing,edit]=React.useState('')
  const [draft,type]=React.useState('')
  const seek=useReviewStore(s=>s.seekTo)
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
    {!items.length&&!!dialogue?.length&&<button className={button} onClick={()=>listen('dialogue',dialogue)}>
      {playing==='dialogue'?'Stop':'▶ Play sample dialogue'}
    </button>}
    {items.slice(0,limit).map(c=>{
      const proposed=c.name||c.suggestion
      const at=c.photo?.at??c.rows[0].start
      return <div key={c.id} className="mb-2 flex items-center gap-3 rounded-lg border border-border bg-bg-primary p-2">
        <Portrait photo={c.photo}/>
        <div className="min-w-0 flex-1">
          <div className="font-medium text-text-primary">{c.voice?'Voice':'Face'} · {c.rows.length} {c.voice?'clips':'appearances'}</div>
          <div className="my-1 break-words">{c.suggestion&&'Suggested · '}{c.reason} · {tc(at)}</div>
          <div className="flex flex-wrap items-center gap-1">
            {c.voice?<button className={button} onClick={()=>listen(c.id,c.rows)}>{playing===c.id?'Stop':'▶ Play '+samples(c.rows).length+' samples'}</button>:
              <button className={button} onClick={()=>{stop();seek(at,true)}}>Show in cut</button>}
            {editing===c.id?<>
              <input className="min-w-24 flex-1 rounded border border-border bg-bg-secondary p-1" aria-label="Character name" maxLength={80} list={names} value={draft} onChange={e=>type(e.target.value)}/>
              <button disabled={busy||!draft.trim()} className={button} onClick={()=>{stop();link(c,draft.trim());edit('')}}>Confirm</button>
              <button onClick={()=>edit('')}>Cancel</button>
            </>:<>
              {proposed&&<button className={button+' text-accent'} disabled={busy} onClick={()=>{stop();link(c,c.linked?'':proposed)}}>{c.linked?'Unlink':'Confirm '+proposed}</button>}
              <button className={button} disabled={busy} onClick={()=>{edit(c.id);type(target??'')}}>{proposed?'Change':target?'Link to '+target:'Identify'}</button>
            </>}
          </div>
        </div>
      </div>
    })}
    {items.length>limit&&<button className={button} onClick={()=>more(limit+10)}>Show more matches</button>}
  </>
}
