'use client'

import * as React from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import type {Suggestion,Suggestions} from '@/lib/cast-suggestions'
import type {Audition} from './cast-samples'
import {ClipText,FramePreview} from './sample-media'

const control='rounded border border-border px-2 py-1 hover:bg-bg-hover disabled:opacity-50'
const size=8
type Props={suggestions:Suggestions;confirm:(chosen:Suggestion[])=>Promise<boolean>;tc:(at:number)=>string;audition:Audition;busy:boolean}

export function SuggestedMatches(props:Props){
  const [open,show]=React.useState(false)
  const [kind,filter]=React.useState('All')
  const [name,choose]=React.useState('')
  const [page,go]=React.useState(0)
  const entries=React.useMemo(()=>[...props.suggestions.values()].sort((a,b)=>
    a.name.localeCompare(b.name)||a.at-b.at),[props.suggestions])
  const rows=entries.filter(e=>(kind==='All'||(kind==='Voices')===e.row.speaking)&&(!name||e.name===name))
  const current=Math.min(page,Math.max(0,Math.ceil(rows.length/size)-1))
  const visible=rows.slice(current*size,(current+1)*size)
  return <Dialog.Root open={open} onOpenChange={value=>{if(!props.busy){show(value);go(0);filter('All');choose('')}}}>
    <Dialog.Trigger className={control+' text-accent'} disabled={props.busy}>Review suggestions ({entries.length})</Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-[115] bg-black/60"/>
      <Dialog.Content className="fixed left-1/2 top-1/2 z-[116] flex max-h-[90vh] w-[min(52rem,94vw)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-xl border border-border bg-bg-secondary p-4 text-sm text-text-primary shadow-xl">
        <div className="flex items-center justify-between">
          <Dialog.Title className="text-lg font-semibold">Review suggestions</Dialog.Title>
          <Dialog.Close disabled={props.busy} className={control}>Close</Dialog.Close>
        </div>
        <Dialog.Description className="text-text-secondary">Check each outlined face or play the voice clip. Only checked samples on this page will change. Transcript speakers stay the same.</Dialog.Description>
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label="Sample type" className="rounded bg-bg-primary p-2" value={kind} onChange={e=>{filter(e.target.value);go(0)}}>
            {['All','Faces','Voices'].map(k=><option key={k}>{k}</option>)}
          </select>
          <select aria-label="Suggested character" className="min-w-0 flex-1 rounded bg-bg-primary p-2" value={name} onChange={e=>{choose(e.target.value);go(0)}}>
            <option value="">All characters</option>
            {[...new Set(entries.map(e=>e.name))].map(n=><option key={n}>{n}</option>)}
          </select>
          <button className={control} disabled={!current} onClick={()=>go(current-1)}>Previous</button>
          {rows.length?current*size+1+'–'+Math.min(rows.length,(current+1)*size)+' of '+rows.length:'No matches'}
          <button className={control} disabled={(current+1)*size>=rows.length} onClick={()=>go(current+1)}>Next</button>
        </div>
        <SuggestionPage key={JSON.stringify([kind,name,current,visible.map(e=>e.token)])}
          {...props} rows={visible} close={()=>show(false)}/>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}

function SuggestionPage({rows,confirm,busy,tc,audition,close}:Props&{rows:Suggestion[];close:()=>void}){
  const [ready,allow]=React.useState(new Set<string>())
  const [picked,pick]=React.useState(new Set<string>())
  const [playing,play]=React.useState('')
  const [failed,fail]=React.useState(false)
  const active=React.useRef<AbortController|null>(null)
  React.useEffect(()=>()=>active.current?.abort(),[])
  function mark(token:string){allow(old=>new Set(old).add(token))}
  function listen({row,token}:Suggestion){
    active.current?.abort()
    if(playing===token){play('');return}
    const {signal}=active.current=new AbortController()
    play(token)
    audition(row.start,row.end,{signal,last:true,done:ok=>{
      if(signal.aborted)return
      play('')
      if(ok)mark(token)
    }})
  }
  const chosen=rows.filter(e=>picked.has(e.token)&&ready.has(e.token))
  return <>
    <div className="grid min-h-0 gap-2 overflow-auto sm:grid-cols-2">
      {rows.map(e=><section className="space-y-1 rounded border border-border p-2" key={e.token}>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={picked.has(e.token)} disabled={busy||!ready.has(e.token)}
            onChange={()=>pick(old=>{
              const next=new Set(old)
              if(next.has(e.token))next.delete(e.token);else next.add(e.token)
              return next
            })}/>
          <strong>{e.name}</strong> · {e.row.speaking?'Voice':'Face'} · {tc(e.at)}
        </label>
        {e.row.speaking?<>
          <button className={control} disabled={busy} onClick={()=>listen(e)}>{playing===e.token?'Stop':ready.has(e.token)?'Play again':'Play clip'}</button>
          <ClipText start={e.row.start} end={e.row.end}/>
        </>:<FramePreview at={e.at} box={e.row.box??e.row.located?.box} onReady={()=>mark(e.token)}/>}
        <p className="text-xs text-text-secondary">{e.why}</p>
      </section>)}
    </div>
    {failed&&<p role="alert">Could not confirm this selection. Reopen the list to check the latest suggestions.</p>}
    <div className="flex flex-wrap gap-2">
      <button className={control} disabled={busy||!ready.size} onClick={()=>pick(new Set(ready))}>Select loaded faces and played clips ({ready.size})</button>
      <button className={control} disabled={busy||!picked.size} onClick={()=>pick(new Set())}>Clear</button>
      <button className={control+' ml-auto bg-accent-muted'} disabled={busy||!chosen.length} onClick={async()=>{
        active.current?.abort()
        play('')
        if(await confirm(chosen))close()
        else fail(true)
      }}>Confirm selected ({chosen.length})</button>
    </div>
  </>
}
