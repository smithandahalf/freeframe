'use client'

import { useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { create } from 'zustand'
import { useReviewStore } from '@/stores/review-store'
import { useAuthStore } from '@/stores/auth-store'
import { downloadSheet, empty, revise, type History, type Task } from '@/lib/workspace-tools'

type Mark = { project:string; label:string; owner:string }
const useLists=create<{boards:Record<string,History>;mark?:Mark}>(()=>({boards:{}}))
useAuthStore.subscribe?.((next,old)=>{
  if(next.user?.id!==old.user?.id) useLists.setState({boards:{},mark:undefined})
})
const button='rounded-md border border-border px-2 py-1 text-xs hover:bg-bg-hover disabled:opacity-40'
type Props = {project?:string; items?:Task[]; label?:string}

export function SessionList(props:Props) {
  const owner=useAuthStore(s=>s.user?.id)
  return owner ? <PrivateList {...props} key={JSON.stringify([owner,props.project])} owner={owner}/> : null
}

function PrivateList({owner,project,items=[],label='Session list'}:Props & {owner:string}) {
  const mark=useLists(s=>s.mark)
  const available=mark && mark.owner===owner && (!project||project===mark.project) ? mark : undefined
  const [using,setUsing]=useState<Mark>()
  const anchor=available&&using===available?available:undefined
  const destination=project??anchor?.project
  const key=JSON.stringify([owner,destination])
  const state=useLists(s=>s.boards[key]??empty)
  const [query,setQuery]=useState('')
  const [status,setStatus]=useState('All')
  const [editing,edit]=useState<{task:Task; value:string}>()
  const visible = state.now.map((task,index)=>({task,index})).filter(({task})=>
    (status==='All'||!!task.done===(status==='Done')) &&
    [task.title, task.detail, task.source].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
  const [note,setNote]=useState('')
  const [open,setOpen]=useState(false)
  const [picture,setPicture]=useState<Mark>()
  function toggle(next:boolean){
    setOpen(next)
    edit(undefined);setQuery('');setStatus('All')
    setUsing(undefined)
    setPicture(undefined)
    if(!next||!project||!owner)return
    const {currentAsset:a,currentVersion:v,playheadTime:t}=useReviewStore.getState()
    if(a?.project_id===project&&v?.asset_id===a.id&&Number.isFinite(t)&&t>=0&&
      window.location.pathname.split('/assets/')[1]?.split('/')[0]===a.id){
      setPicture({owner,project,label:a.name+' · v'+v.version_number+' · '+t.toFixed(3)+' s'})
    }
  }
  function change(value:Task[]|'undo'|'redo'){
    edit(undefined)
    useLists.setState(s=>({boards:{...s.boards,[key]:revise(s.boards[key]??empty,value)}}))
  }
  return <Dialog.Root open={open} onOpenChange={toggle}>
    <Dialog.Trigger asChild><button type="button" className={button}>{label} {state.now.length||''}</button></Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-[110] bg-black/60"/>
      <Dialog.Content className="fixed left-1/2 top-[12vh] z-[111] flex max-h-[76vh] w-[min(94vw,620px)] -translate-x-1/2 flex-col gap-3 rounded-xl border border-border bg-bg-elevated p-4 text-sm text-text-primary shadow-xl" onKeyDown={e=>{if(e.key!=='Escape')e.stopPropagation()}}>
        <div className="flex items-center justify-between"><Dialog.Title className="font-semibold">{destination?'Project':'Library'} session list</Dialog.Title><Dialog.Close className={button}>Close</Dialog.Close></div>
        <Dialog.Description className="text-xs text-text-secondary">Private to this tab until reload or sign out. Export to keep a copy. Changes here affect only this list.</Dialog.Description>
        {picture&&picture.project===project&&picture.owner===owner&&<button type="button" className={button}
          onClick={()=>{useLists.setState({mark:picture});setUsing(picture)}}>Pin for spotting · {picture.label}</button>}
        {available&&<div className="flex items-center justify-between gap-2 text-xs">
          <label><input type="checkbox" checked={!!anchor} onChange={e=>setUsing(e.target.checked?available:undefined)}/> Add to project at {available.label}</label>
          <button type="button" className={button} onClick={()=>useLists.setState({mark:undefined})}>Unpin</button>
        </div>}
        <form className="flex gap-2" onSubmit={e=>{
          e.preventDefault()
          if (!items.length&&!note.trim()) return
          const entries=items.length?items.map(t=>({...t,detail:[t.detail,note.trim()].filter(Boolean).join(' · ')})):[{title:note.trim(),detail:'',source:'Note'}]
          const placed=anchor?entries.map(t=>({...t,detail:[anchor.label,t.detail].filter(Boolean).join(' · ')})):entries
          change([...placed,...state.now])
          setQuery('');setStatus('All');setNote('')
        }}>
          <input className="min-w-0 flex-1 rounded border border-border bg-bg-secondary px-2" aria-label="Session note" placeholder={items.length?'Optional placement or direction':'Add an editorial note'} value={note} onChange={e=>setNote(e.target.value)}/>
          <button className={button} disabled={!items.length&&!note.trim()}>Add {items.length||'note'}</button>
        </form>
        <div className="flex flex-wrap items-center gap-2">
          <button className={button} disabled={!state.past.length} onClick={()=>change('undo')}>Undo</button>
          <button className={button} disabled={!state.future.length} onClick={()=>change('redo')}>Redo</button>
          <button className={button} disabled={!state.now.length} onClick={()=>downloadSheet('Review-session',[['Source','Item','Direction','Status'],...state.now.map(t=>[t.source,t.title,t.detail,t.done?'Done':'Open'])])}>Export TSV</button>
          <span role="status">{state.now.filter(t=>!t.done).length} open</span>
        </div>
        {!!state.now.length && <div className="flex flex-wrap items-center gap-1">
          <input type="search" aria-label="Filter session items" placeholder="Find a cue, note or source"
            className="min-w-0 flex-1 rounded border border-border bg-bg-secondary px-2 py-1 text-xs"
            value={query} onChange={e=>setQuery(e.target.value)}/>
          {['All','Open','Done'].map(value=><button key={value} className={button+' aria-pressed:bg-accent-muted aria-pressed:text-accent'}
            aria-pressed={value===status} onClick={()=>setStatus(value)}>{value}</button>)}
          {state.now.some(t=>t.done)&&<button className={button} onClick={()=>change(state.now.filter(t=>!t.done))}>Clear done</button>}
        </div>}
        {!visible.length && <p className="py-3 text-center text-xs text-text-secondary">{state.now.length?'No matching items':'Add a note here or queue items from a tool.'}</p>}
        <ul className="min-h-0 divide-y divide-border overflow-auto">{visible.map(({task:t,index:i})=><li key={i} className="flex items-center gap-2 py-2">
          {editing?.task===t ? <form className="flex min-w-0 flex-1 gap-1" onSubmit={event=>{
            event.preventDefault()
            const value=editing.value.trim()
            if(t.source==='Note'&&!value)return
            change(state.now.map((v,j)=>j===i ? {...v,...(t.source==='Note'?{title:value}:{detail:value})}:v))
          }}>
            <input autoFocus className="min-w-0 flex-1 rounded border border-border bg-bg-secondary px-2"
              aria-label="Edit session item" value={editing.value} onChange={e=>edit({task:t,value:e.target.value})}/>
            <button className={button}>Save</button>
            <button type="button" className={button} onClick={()=>edit(undefined)}>Cancel</button>
          </form> : <>
          <label className="flex min-w-0 flex-1 items-center gap-2"><input type="checkbox" checked={!!t.done} onChange={()=>change(state.now.map((v,j)=>j===i?{...v,done:!v.done}:v))}/>
            <span className="break-words min-w-0"><span className={t.done?'line-through':''}>{t.title}</span><small className="block text-text-secondary">{t.source} · {t.detail}</small></span>
          </label>
          <button className={button} disabled={i===0} aria-label={'Move to top '+t.title}
            onClick={()=>change([t,...state.now.filter((_,j)=>i!==j)])}>Top</button>
          <button className={button} aria-label={'Edit '+t.title} onClick={()=>edit({task:t,value:t.source==='Note'?t.title:t.detail})}>Edit</button>
          <button className={button} aria-label={'Remove '+t.title} onClick={()=>change(state.now.filter((_,j)=>i!==j))}>Remove</button></>}
        </li>)}</ul>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
