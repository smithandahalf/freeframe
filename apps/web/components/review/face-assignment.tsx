'use client'

import * as React from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import type { Candidate } from '@/lib/cast-evidence'

export type SampleSelection={clip?:import('@/lib/character-lab').Appearance['clip'];id:string;start:number;target?:string}
export const EditSample=React.createContext<((selection:SampleSelection)=>void)|null>(null)
const button='rounded border border-border px-3 py-2 hover:bg-bg-hover disabled:opacity-50'

export function SampleAssignment({item,start,target,tc,names,close,save,busy}:{
  item:Candidate;start:number;target?:string;tc:(n:number)=>string;names:string[]
  close:()=>void;save:(name:string,all:boolean)=>void;busy:boolean
}){
  const [all,setAll]=React.useState(false)
  const [draft,setDraft]=React.useState('')
  const options=[...new Set(names.filter(Boolean))].sort()
  const unit=item.voice?'clip':'appearance'
  const count=item.rows.length
  const group=all||count===1
  const suggested=item.linked?'':target||item.suggestion||''
  const name=draft.trim()||suggested
  return <Dialog.Root open onOpenChange={open=>{if(!open)close()}}>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-[110] bg-black/40"/>
      <Dialog.Content className="fixed left-1/2 top-1/2 z-[111] w-[min(25rem,94vw)] -translate-x-1/2 -translate-y-1/2 max-h-[90vh] space-y-3 overflow-auto rounded-xl border border-border bg-bg-secondary p-4 text-sm text-text-primary shadow-xl">
        <Dialog.Title className="font-semibold">{item.linked?'Change character':item.voice?'Identify voice':'Identify face'} · {tc(start)}</Dialog.Title>
        <Dialog.Description className="text-xs text-text-secondary">
          <strong className="mb-1 block text-base font-bold text-text-primary">{item.name||item.suggestion||'Unknown'}</strong>
          {!group?'Other '+unit+'s keep their names.':item.ref?'This also updates the project match.':'This affects only this cut.'}
        </Dialog.Description>
        {count>1&&<div className="flex gap-1 rounded-lg bg-bg-primary p-1 text-xs">
          {[false,true].map(value=><button key={String(value)} aria-pressed={all===value}
            className="flex-1 rounded py-2 aria-pressed:bg-accent-muted" onClick={()=>setAll(value)}>
            {value?'Entire group ('+count+')':'This '+unit}
          </button>)}
        </div>}
        <form className="space-y-3" onSubmit={e=>{e.preventDefault();if(name&&!busy)save(name,group)}}>
          <input className="w-full rounded border border-border bg-bg-primary p-2" maxLength={80}
            aria-label="Character name" placeholder={suggested||'Choose or type a character'} value={draft} onChange={e=>setDraft(e.target.value)}/>
          <div className="flex max-h-[22vh] flex-wrap gap-1 overflow-y-auto">
            {options.filter(n=>n!==item.name||!item.linked).filter(n=>n.toLowerCase().includes(draft.trim().toLowerCase())).map(n=>
              <button key={n} type="button" className={button+' text-xs aria-pressed:bg-accent-muted'} aria-pressed={name===n} onClick={()=>setDraft(n)}>{n}</button>)}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button className={button+' bg-accent-muted'} disabled={busy||!name||item.linked&&name===item.name}>
              {all?'Assign all '+count:'Assign this '+unit}{name?' to '+name:''}
            </button>
            {item.linked&&<button type="button" className={button} disabled={busy} onClick={()=>save('',group)}>
              {all?'Unlink all '+count:'Unlink this '+unit}
            </button>}
            <button type="button" className="ml-auto" onClick={close}>Cancel</button>
          </div>
        </form>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
