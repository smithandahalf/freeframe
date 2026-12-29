'use client'

import * as React from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import {reviewSet,type ReviewFace} from '@/lib/face-review'
import {FramePreview} from './sample-media'
import {SampleTools} from './face-assignment'

const button='rounded border border-border px-2 py-1 hover:bg-bg-hover disabled:opacity-50'

export function FaceBatch({seed,tc,busy}:{seed:ReviewFace;tc:(n:number)=>string;busy:boolean}){
  const tools=React.useContext(SampleTools)
  const name=seed.anchor||seed.guesses[0]?.name
  const all=tools?.faces
  const rows=React.useMemo(()=>all?reviewSet(all,seed,name):[],[all,seed,name])
  if(rows.length<(seed.anchor?1:2)||!tools?.confirmFaces)return null
  const scope=JSON.stringify([tools.asset,tools.version,name,rows.map(r=>[r.key,r.at,r.row.box??r.row.located?.box])])
  return <BatchDialog key={scope} {...{rows,seed,name,tc,busy}} confirm={tools.confirmFaces}/>
}

function BatchDialog({rows,seed,name,tc,busy,confirm}:{
  rows:ReviewFace[];seed:ReviewFace;name:string;tc:(n:number)=>string;busy:boolean
  confirm:(rows:ReviewFace[],name:string)=>Promise<boolean>
}){
  const [open,setOpen]=React.useState(false)
  const [ready,setReady]=React.useState(new Set<string>())
  const [picked,pick]=React.useState(new Set<string>())
  const [error,fail]=React.useState(false)
  const chosen=rows.filter(r=>picked.has(r.key)&&ready.has(r.key))
  return <Dialog.Root open={open} onOpenChange={value=>{
    if(busy)return
    setOpen(value);setReady(new Set());pick(new Set());fail(false)
  }}>
    <Dialog.Trigger disabled={busy} className={button+' text-accent'}>Review {rows.length} possible {rows.length===1?'match':'matches'}</Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-[115] bg-black/60"/>
      <Dialog.Content className="fixed left-1/2 top-1/2 z-[116] flex max-h-[88vh] w-[min(56rem,94vw)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-xl border border-border bg-bg-secondary p-4 text-sm text-text-primary">
        <Dialog.Title className="text-lg font-semibold">Is this {name}?</Dialog.Title>
        <Dialog.Description className="text-text-secondary">Check each outlined face. Only selected appearances in this cut will change.</Dialog.Description>
        <div className="grid min-h-0 grid-cols-1 gap-3 overflow-auto sm:grid-cols-2">
          {rows.map(r=><div key={r.key} className={'rounded-lg border p-2 text-xs '+(picked.has(r.key)?'border-teal-400 bg-teal-400/10':'border-border')}>
            <label className="mb-2 flex items-center gap-2">
              <input type="checkbox" disabled={busy||!ready.has(r.key)} checked={picked.has(r.key)} onChange={()=>pick(old=>{
                const next=new Set(old)
                if(next.has(r.key))next.delete(r.key);else next.add(r.key)
                return next
              })}/>
              {tc(r.at)} · {r.key===seed.key?'Current appearance':r.clip&&seed.clip===r.clip?'Same source clip':'Same scene'}
            </label>
            <FramePreview at={r.at} box={r.row.box??r.row.located?.box} onReady={()=>setReady(old=>new Set(old).add(r.key))}/>
            <p className="text-text-secondary">{r.guesses[0].why}</p>
          </div>)}
        </div>
        {error&&<p role="alert">Could not save this selection. Close and review the matches again.</p>}
        <div className="flex flex-wrap gap-2">
          <button disabled={busy} className={button} onClick={()=>pick(new Set(ready))}>Select all loaded ({ready.size})</button>
          <button disabled={busy} className={button} onClick={()=>pick(new Set())}>Clear</button>
          <Dialog.Close disabled={busy} className={'ml-auto '+button}>Cancel</Dialog.Close>
          <button className={button+' bg-accent-muted'} disabled={!chosen.length||busy} onClick={async()=>{
            if(await confirm(chosen,name))setOpen(false)
            else fail(true)
          }}>Confirm {chosen.length} as {name}</button>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
