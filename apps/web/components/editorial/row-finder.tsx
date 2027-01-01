'use client'

import { matchWords } from '@/lib/tool-search'

import { useMemo, useRef, useState, type RefObject } from 'react'
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react'
import { revealIn } from '@/lib/scroll-follow'

export type Finder = {
  /** References to immutable row data and any other inputs to fields(). */
  data?: unknown
  rate?: number
  names?: unknown
  metadata?: unknown
  count: number
  fields: (i: number) => unknown[]
  target: (i: number) => string
  load?: (i: number) => void
}

export function findRows(source: Finder, query: string) {
  const text = query.trim().toLowerCase()
  if (!text) return []
  if (/^#\d+$/.test(text)) {
    const i = Number(text.slice(1)) - 1
    return i >= 0 && i < source.count ? [i] : []
  }
  const matches = matchWords(text)
  const result: number[] = []
  for (let i=0; i<source.count; i++) {
    if (matches(source.fields(i))) result.push(i)
  }
  return result
}

export function RowFinder({source,list}:{source:Finder;list:RefObject<HTMLElement | null>}) {
  const [open,setOpen] = useState(false)
  const [query,setQuery] = useState('')
  const [index,setIndex] = useState(-1)
  const pending = useRef(0)
  const data = source.data ?? source
  // Inline field readers change on every playhead tick. Only their inputs
  // affect matches. Use the latest target/load functions when navigating.
  const results = useMemo(()=>open?findRows(source,query):[],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [open,query,data,source.count,source.rate,source.names,source.metadata])
  if (!open) return <button type="button" aria-label="Find in list" title="Find in list without moving the player"
    className="pointer-events-auto flex h-6 items-center gap-1 rounded-full border border-border bg-bg-secondary px-2 text-xs text-text-secondary hover:text-text-primary"
    onClick={()=>setOpen(true)}><Search size={12}/> Find</button>
  const pos = index < results.length ? index : -1
  function step(direction:number) {
    if (!results.length) return
    const next = ((pos < 0 && direction < 0 ? 0 : pos) + direction + results.length) % results.length
    setIndex(next)
    const i = results[next]
    source.load?.(i)
    const target = source.target(i)
    const id = ++pending.current
    function show(attempt:number) {
      if (!list.current || id !== pending.current) return
      const row = list.current.querySelector(target)
      if (row && (!row.hasAttribute('aria-hidden') || attempt===0)) {
        revealIn(list.current,row,{block:'center'})
        if (!row.hasAttribute('aria-hidden')) {
          if (!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) row.animate?.([{outline:'2px solid var(--accent)',outlineOffset:'-2px'},{outline:'2px solid transparent',outlineOffset:'-2px'}],1800)
          return
        }
      }
      if (attempt<16) requestAnimationFrame(()=>show(attempt+1))
    }
    requestAnimationFrame(()=>show(0))
  }
  function close() { pending.current++; setOpen(false); setIndex(-1); setQuery('') }
  return <div className="pointer-events-auto flex min-w-0 items-center gap-1 rounded-lg border border-border bg-bg-elevated px-2 py-1 text-xs text-text-primary shadow-lg">
    <input autoFocus type="search" aria-label="Find in list" placeholder="Text or #row" className="w-32 min-w-0 bg-transparent"
      value={query} onChange={e=>{pending.current++;setQuery(e.target.value);setIndex(-1)}}
      onKeyDown={e=>{
        e.stopPropagation()
        if (e.key==='Escape') {e.preventDefault();close()}
        if (e.key==='Enter') {e.preventDefault();step(e.shiftKey?-1:1)}
      }}/>
    {query && <span role="status" className="shrink-0 tabular-nums">{pos>=0 ? (pos+1)+'/' : ''}{results.length}</span>}
    <button type="button" aria-label="Previous match" disabled={!results.length} onClick={()=>step(-1)}><ChevronUp size={16}/></button>
    <button type="button" aria-label="Next match" disabled={!results.length} onClick={()=>step(1)}><ChevronDown size={16}/></button>
    <button type="button" aria-label="Close list search" onClick={close}><X size={14}/></button>
  </div>
}
