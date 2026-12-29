'use client'

import * as React from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import type {Suggestion,Suggestions} from '@/lib/cast-suggestions'
import type {Audition} from './cast-samples'
import {missingOutlineMessage} from '@/lib/face-review'
import {SampleTools} from './face-assignment'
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
  const faces=React.useContext(SampleTools)?.faces
  const missing=open&&kind!=='Voices'&&missingOutlineMessage(faces,name)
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
        <Dialog.Description className="text-text-secondary">Check each outlined face or play the voice clip. Change a name to select that sample. Confirm before leaving this page. Transcript speakers stay the same.</Dialog.Description>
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
        {missing&&<p className="text-xs text-text-secondary">{missing}</p>}
        <SuggestionPage key={JSON.stringify([kind,name,current,visible.map(e=>e.token)])}
          {...props} rows={visible} close={()=>show(false)}/>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}

function SuggestionPage({rows,confirm,busy,tc,audition,close}:Props&{rows:Suggestion[];close:()=>void}){
  const names=React.useContext(SampleTools)?.names
  const [edits,edit]=React.useState(new Map<string,string>())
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
  const bulk=rows.filter(e=>ready.has(e.token)&&!e.disputed)
  const chosen=rows.filter(e=>picked.has(e.token)&&ready.has(e.token)).map(e=>{
    const correctedName=edits.get(e.token)
    return correctedName&&correctedName!==e.name?{...e,correctedName}:e
  })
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
          <strong>{edits.get(e.token)??e.name}</strong> · {e.row.speaking?'Voice':'Face'} · {tc(e.at)}
        </label>
        {e.row.speaking?<>
          <button className={control} disabled={busy} onClick={()=>listen(e)}>{playing===e.token?'Stop':ready.has(e.token)?'Play again':'Play clip'}</button>
          <ClipText start={e.row.start} end={e.row.end}/>
        </>:<FramePreview at={e.at} box={e.row.box??e.row.located?.box} onReady={()=>mark(e.token)}/>}
        {names&&names.length>1&&<label className="flex items-center gap-2 text-xs">
          Character
          <select className="min-w-0 flex-1 rounded border border-border bg-bg-primary p-1 text-sm disabled:opacity-50"
            aria-label={'Character for '+(e.row.speaking?'voice':'face')+' at '+tc(e.at)}
            disabled={busy||!ready.has(e.token)} value={edits.get(e.token)??e.name}
            onChange={event=>{
              const name=event.target.value
              edit(old=>new Map(old).set(e.token,name))
              pick(old=>new Set(old).add(e.token))
            }}>
            {names.map(n=><option key={n}>{n}</option>)}
          </select>
        </label>}
        <p className="text-xs text-text-secondary">{edits.has(e.token)&&edits.get(e.token)!==e.name?'Original suggestion · '+e.name+' · ':''}{e.why}</p>
      </section>)}
    </div>
    {failed&&<p role="alert">Could not confirm this selection. Reopen the cut to load the latest decisions before trying again.</p>}
    <div className="flex flex-wrap gap-2">
      <button className={control} disabled={busy||!bulk.length} onClick={()=>pick(old=>new Set([...old,...bulk.map(e=>e.token)]))}>Select loaded faces and played clips ({bulk.length})</button>
      <button className={control} disabled={busy||!picked.size} onClick={()=>{pick(new Set());edit(new Map())}}>Clear</button>
      <button className={control+' ml-auto bg-accent-muted'} disabled={busy||!chosen.length} onClick={async()=>{
        active.current?.abort()
        play('')
        if(await confirm(chosen))close()
        else {pick(new Set());fail(true)}
      }}>Confirm selected ({chosen.length})</button>
    </div>
  </>
}
