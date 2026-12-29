'use client'

import * as React from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import {missingOutlineMessage,reviewSet,type ReviewFace} from '@/lib/face-review'
import {FramePreview} from './sample-media'
import {SampleTools} from './face-assignment'

const button='rounded border border-border px-2 py-1 hover:bg-bg-hover disabled:opacity-50'

export function FaceBatch({seed,tc,busy}:{seed:ReviewFace;tc:(n:number)=>string;busy:boolean}){
  const tools=React.useContext(SampleTools)
  const name=seed.anchor||seed.guesses[0]?.name
  const all=tools?.faces
  const rows=React.useMemo(()=>all?reviewSet(all,seed,name):[],[all,seed,name])
  if(rows.length<(seed.anchor?1:2)||!tools?.confirmFaces)return null
  const scope=JSON.stringify([tools.asset,tools.version,name,seed.key,seed.shot?.a,seed.shot?.b,seed.scene?.start,seed.scene?.end,rows.map(r=>[r.key,r.at,r.row.start,r.row.end,r.shot?.a,r.shot?.b,r.scene?.start,r.scene?.end,r.row.box??r.row.located?.box])])
  return <BatchDialog key={scope} {...{rows,seed,name,tc,busy}} confirm={tools.confirmFaces}/>
}

export function BatchDialog({rows,seed,name,tc,busy,confirm,manual=false}:{
  manual?:boolean
  rows:ReviewFace[];seed:ReviewFace;name:string;tc:(n:number)=>string;busy:boolean
  confirm:(rows:ReviewFace[],name:string)=>Promise<boolean>
}){
  const tools=React.useContext(SampleTools)
  const photo=tools?.portraits?.get(name)
  const [open,setOpen]=React.useState(false)
  const [ready,setReady]=React.useState(new Set<string>())
  const [picked,pick]=React.useState(new Set<string>())
  const [error,fail]=React.useState(false)
  // A source clip can occur in several different edits. Use the actual
  // timeline intervals, never its filename or the printed scene number.
  const groups=[
    {label:'This shot',items:rows.filter(r=>seed.shot&&r.shot===seed.shot)},
    {label:'This scene',items:rows.filter(r=>seed.scene&&r.scene===seed.scene)},
    ...manual?(!seed.shot?[{label:'Nearby',items:rows.filter(r=>!r.shot&&Math.abs(seed.at-r.at)<=3)}]:[]):[{label:'All matches',items:rows}],
  ].filter(g=>g.items.length>=(seed.anchor?1:2))
  const [scope,setScope]=React.useState(0)
  const group=groups[scope]??groups[0]
  const visible=group.items
  const missing=open&&missingOutlineMessage(tools?.faces,name,seed,group.label)
  const loaded=visible.filter(r=>ready.has(r.key))
  const visualOnly=manual&&group.label==='This scene'
  const selectable=visualOnly?loaded.filter(r=>r.guesses[0]?.visual):loaded
  const chosen=loaded.filter(r=>picked.has(r.key))
  return <Dialog.Root open={open} onOpenChange={value=>{
    if(busy)return
    setScope(0);setOpen(value);setReady(new Set());pick(new Set());fail(false)
  }}>
    <Dialog.Trigger disabled={busy} className={button+' text-accent'}>{manual?'Review nearby faces':'Review '+rows.length+' possible '+(rows.length===1?'match':'matches')}</Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-[115] bg-black/60"/>
      <Dialog.Content className="fixed left-1/2 top-1/2 z-[116] flex max-h-[88vh] w-[min(56rem,94vw)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-xl border border-border bg-bg-secondary p-4 text-sm text-text-primary">
        <Dialog.Title className="flex items-center gap-2 text-lg font-semibold">
          {/* eslint-disable-next-line @next/next/no-img-element -- locally saved cast photo */}
          {photo&&<img src={'data:image/jpeg;base64,'+photo} alt="" className="size-10 rounded object-cover"/>}
          Is this {name}?
        </Dialog.Title>
        <Dialog.Description className="text-text-secondary">{manual?'These faces appear near your selection or in the same scene. Unknown faces need your review. Only checked faces will change.':'Check each outlined face. Only selected appearances in this cut will change.'}</Dialog.Description>
        {(manual||groups.length>1)&&<div role="group" aria-label="Review range" className="flex flex-wrap gap-2">
          {groups.map((g,i)=><button type="button" key={g.label} className={button+' aria-pressed:bg-accent-muted'}
            aria-pressed={i===scope} disabled={busy} onClick={()=>{
              if(i!==scope){setScope(i);pick(new Set());setReady(new Set());fail(false)}
            }}>{g.label} ({g.items.length})</button>)}
        </div>}
        {missing&&<p className="text-xs text-text-secondary">{missing}</p>}
        <div key={scope} className="grid min-h-0 grid-cols-1 gap-3 overflow-auto sm:grid-cols-2">
          {visible.map(r=><div key={r.key}
            className={'rounded-lg border p-2 text-xs focus-within:ring-2 focus-within:ring-teal-400 '+
              (!busy&&ready.has(r.key)?'cursor-pointer hover:border-teal-400/60 ':'')+
              (picked.has(r.key)?'border-teal-400 bg-teal-400/10':'border-border')}
            onClick={event=>{
              if((event.target as Element).closest('label,input,button,a,select,textarea'))return
              event.currentTarget.querySelector<HTMLInputElement>('input[type=checkbox]')?.click()
            }}>
            <label className="mb-2 flex cursor-inherit items-center gap-2">
              <input type="checkbox" disabled={busy||!ready.has(r.key)} checked={picked.has(r.key)} onChange={()=>pick(old=>{
                const next=new Set(old)
                if(next.has(r.key))next.delete(r.key);else next.add(r.key)
                return next
              })}/>
              {tc(r.at)} · {r.key===seed.key?'Current appearance':seed.shot&&r.shot===seed.shot?'Same shot':seed.scene&&r.scene===seed.scene?'Same scene':manual?'Nearby':'Same source clip'}
            </label>
            <FramePreview at={r.at} box={r.row.box??r.row.located?.box} onReady={()=>setReady(old=>new Set(old).add(r.key))}/>
            <p className="text-text-secondary">{r.guesses[0]?.why??'Unknown · check this face'}</p>
          </div>)}
        </div>
        {error&&<p role="alert">Could not save this selection. Reopen the cut to load the latest decisions before trying again.</p>}
        <div className="flex flex-wrap gap-2">
          <button disabled={busy} className={button} onClick={()=>pick(new Set(selectable.map(r=>r.key)))}>{visualOnly?'Select visual matches ('+selectable.length+')':'Select all loaded ('+loaded.length+')'}</button>
          <button disabled={busy} className={button} onClick={()=>pick(new Set())}>Clear</button>
          <Dialog.Close disabled={busy} className={'ml-auto '+button}>Cancel</Dialog.Close>
          <button className={button+' bg-accent-muted'} disabled={!chosen.length||busy} onClick={async()=>{
            if(await confirm(chosen,name))setOpen(false)
            else {pick(new Set());fail(true)}
          }}>Confirm {chosen.length} as {name}</button>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
