'use client'

import * as Dialog from '@radix-ui/react-dialog'
import { useState } from 'react'
import { ClipboardList, X } from 'lucide-react'
import { handoff, reviewRows, type Entry } from '@/lib/turnover'
import { downloadSheet } from '@/lib/workspace-tools'
import { SessionList } from './session-list'

type Props = {
  project: string
  area: string
  cut: string
  column: string
  build: () => Entry[]
}
const button = 'rounded-md border border-border px-2.5 py-1.5 text-xs hover:bg-bg-hover disabled:opacity-40'
const field = 'min-w-0 rounded-md border border-border bg-bg-secondary px-2 py-1.5 text-sm'
const size = 50

export function Turnover(props: Props) {
  return <Dialog.Root>
    <Dialog.Trigger asChild>
      <button className={button+' inline-flex items-center gap-1 print:hidden'} type="button">
        <ClipboardList size={14}/> Turnover
      </button>
    </Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-[100] bg-black/65"/>
      <Dialog.Content className="fixed left-1/2 top-1/2 z-[101] flex max-h-[90dvh] w-[min(94vw,920px)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-xl border border-border bg-bg-elevated p-4 text-sm text-text-primary shadow-2xl"
        onKeyDown={e => { if (e.key !== 'Escape') e.stopPropagation() }}>
        <Board {...props} key={JSON.stringify([props.project,props.cut,props.area])}/>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}

// Mounted only while open. Keep the current tracker order and never serialize callbacks.
function Board({project,area,cut,column,build}: Props) {
  const [query, search] = useState('')
  const [group, filter] = useState('')
  const [reason, focus] = useState('')
  const [selected, select] = useState(new Set<string>())
  const [page, go] = useState(0)
  const [notice, report] = useState('')
  const rows = build()
  const scoped = reviewRows(rows,query,group,'')
  const matches = reason ? reviewRows(scoped,'','',reason) : scoped
  const groups = Array.from(new Set(rows.map(r => r.group))).sort()
  const flags = Array.from(new Set(rows.flatMap(r => r.flags))).sort()
  const chosen = matches.filter(r => selected.has(r.id))
  const packet = handoff(area,cut,column,selected.size ? chosen : matches)
  const pages = Math.max(1,Math.ceil(matches.length/size))
  const index = Math.min(page,pages-1)
  const count = packet.tasks.length
  function reset() {
    select(new Set())
    go(0)
    report('')
  }
  return <>
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <Dialog.Title className="text-lg font-semibold">{area} turnover</Dialog.Title>
        <p className="truncate text-xs text-text-secondary">{cut}</p>
      </div>
      <Dialog.Close aria-label="Close turnover" className={button}><X size={16}/></Dialog.Close>
    </div>
    <Dialog.Description className="text-xs text-text-secondary">
      Checks use the current list and filters. They never change approval or delivery status.
    </Dialog.Description>
    <div className="flex flex-wrap items-center gap-2">
      {['','*'].map(value => <button type="button" key={value} aria-pressed={reason===value}
        className={button+' aria-pressed:bg-accent aria-pressed:text-white'}
        onClick={() => {reset();focus(value)}}>
        {value ? 'To check · '+scoped.filter(r=>r.flags.length).length : 'All · '+scoped.length}
      </button>)}
      <select className={field} aria-label="Reason" value={reason} onChange={e=>{reset();focus(e.target.value)}}>
        <option value="">All checks</option><option value="*">Any flag</option>
        {flags.map(f=><option key={f}>{f}</option>)}
      </select>
      <select className={field+' max-w-48'} aria-label={column} value={group} onChange={e=>{reset();filter(e.target.value)}}>
        <option value="">All · {column}</option>
        {groups.map(g=><option key={g}>{g}</option>)}
      </select>
      <input type="search" className={field+' flex-1 basis-36'} aria-label="Search turnover" placeholder="Search list…" value={query}
        onChange={e=>{reset();search(e.target.value)}}/>
    </div>
    <div className="flex items-center gap-2 text-xs text-text-secondary">
      <button className={button} disabled={!matches.length && !selected.size} onClick={()=>{report('');select(selected.size?new Set():new Set(matches.map(r=>r.id)))}}>
        {selected.size?'Clear selection':'Select all '+matches.length}
      </button>
      <span className="mr-auto" aria-live="polite">{chosen.length ? chosen.length+' selected' : matches.length+' matching'}</span>
      {pages>1&&<>
        <button className={button} disabled={!index} onClick={()=>go(index-1)}>Previous</button>
        {index+1} / {pages}
        <button className={button} disabled={index+1>=pages} onClick={()=>go(index+1)}>Next</button>
      </>}
    </div>
    <div key={JSON.stringify([query,reason,group,index])} className="min-h-0 divide-y divide-border overflow-auto rounded-lg border border-border bg-bg-primary">
      {!matches.length&&<p className="p-6 text-center text-text-secondary">No matching items</p>}
      {matches.slice(index*size,(index+1)*size).map(r=>
        <div key={r.id} className={'flex items-center gap-3 p-3 '+(selected.has(r.id)?'bg-teal-500/10':'hover:bg-bg-hover')}>
          <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
            <input type="checkbox" checked={selected.has(r.id)} onChange={()=>{
              const next = new Set(selected)
              if (next.has(r.id)) next.delete(r.id)
              else next.add(r.id)
              select(next)
              report('')
            }}/>
            <span className="min-w-0 break-words">
              <span className="block font-medium">{r.title}</span>
              <span className="block text-xs text-text-secondary">{[r.start,r.group,r.status].filter(Boolean).join(' · ')}</span>
              {r.detail&&<span className="block text-xs text-text-secondary">{r.detail}</span>}
              {r.flags.length>0&&<span className="mt-1 block text-xs text-amber-300">{r.flags.join(' · ')}</span>}
            </span>
          </label>
          {r.locate&&<Dialog.Close className={button} onClick={r.locate}>Locate</Dialog.Close>}
        </div>)}
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <span className="mr-auto text-xs text-text-secondary">{selected.size?'Selected only':'All matches'} · {count}</span>
      <span role="status" className="text-xs">{notice}</span>
      <button className={button} disabled={!count} onClick={async()=>{
        try { await navigator.clipboard.writeText(packet.summary); report('Copied') }
        catch { report('Clipboard unavailable') }
      }}>Copy counts</button>
      <button className={button} disabled={!count} onClick={()=>downloadSheet(area+'-turnover',packet.sheet)}>Export TSV</button>
      {!!count&&<SessionList project={project} items={packet.tasks} label="Session list"/>}
    </div>
  </>
}
