'use client'

/** Find and replace in the screenplay (fork). ⌘/Ctrl+F opens it. "Character
 *  cues only" renames a character everywhere they speak. */
import * as React from 'react'
import { ChevronDown, ChevronUp, X } from 'lucide-react'
import { findMatches, replaceAll, replaceOne, type FindOptions, type Match } from '@/lib/screenplay-tools'
import type { ScriptElement } from '@/lib/screenplay'
import { cn } from '@/lib/utils'

export function FindBar({
  elements,
  canEdit,
  onClose,
  onGo,
  onReplace,
}: {
  elements: ScriptElement[]
  canEdit: boolean
  onClose: () => void
  /** Show a match: focus its line and select it. */
  onGo: (m: Match) => void
  onReplace: (next: ScriptElement[]) => void
}) {
  const [query, setQuery] = React.useState('')
  const [by, setBy] = React.useState('')
  const [opts, setOpts] = React.useState<FindOptions>({ caseSensitive: false, wholeWord: false, cuesOnly: false })
  const [at, setAt] = React.useState(0)
  const [note, setNote] = React.useState<string | null>(null)
  const matches = React.useMemo(() => findMatches(elements, query, opts), [elements, query, opts])
  const cur = matches.length ? Math.min(at, matches.length - 1) : -1
  const input = React.useRef<HTMLInputElement>(null)
  React.useEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [])
  const go = (d: number) => {
    if (!matches.length) return
    const n = (cur + d + matches.length) % matches.length
    setAt(n)
    onGo(matches[n])
  }
  const toggle = (k: keyof FindOptions, label: string) => (
    <button
      type="button"
      onClick={() => setOpts((o) => ({ ...o, [k]: !o[k] }))}
      className={cn('rounded px-1.5 py-0.5 text-[11px]', opts[k] ? 'bg-accent/20 text-accent' : 'text-text-tertiary hover:bg-white/10')}
      aria-pressed={opts[k]}
    >
      {label}
    </button>
  )
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-border bg-bg-secondary px-4 py-2 text-sm print:hidden">
      <input
        ref={input}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value)
          setAt(0)
          setNote(null)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            go(e.shiftKey ? -1 : 1)
          }
          if (e.key === 'Escape') onClose()
        }}
        placeholder="Find"
        className="h-8 w-48 rounded-md border border-border bg-bg-tertiary px-2 text-text-primary outline-none focus:border-accent"
      />
      <span className="w-16 text-xs text-text-tertiary">{query ? (matches.length ? `${cur + 1} of ${matches.length}` : 'None') : ''}</span>
      <button type="button" onClick={() => go(-1)} className="rounded p-1 text-text-tertiary hover:bg-white/10" aria-label="Previous"><ChevronUp className="h-4 w-4" /></button>
      <button type="button" onClick={() => go(1)} className="rounded p-1 text-text-tertiary hover:bg-white/10" aria-label="Next"><ChevronDown className="h-4 w-4" /></button>
      {toggle('caseSensitive', 'Aa')}
      {toggle('wholeWord', 'Whole word')}
      {toggle('cuesOnly', 'Character cues only')}
      {canEdit && (
        <>
          <input
            value={by}
            onChange={(e) => setBy(e.target.value)}
            placeholder="Replace with"
            className="h-8 w-48 rounded-md border border-border bg-bg-tertiary px-2 text-text-primary outline-none focus:border-accent"
          />
          <button
            type="button"
            disabled={cur < 0}
            onClick={() => {
              onReplace(replaceOne(elements, matches[cur], by))
              setNote(null)
            }}
            className="rounded-md border border-border px-2 py-1 text-xs text-text-primary hover:bg-white/5 disabled:opacity-40"
          >
            Replace
          </button>
          <button
            type="button"
            disabled={!matches.length}
            onClick={() => {
              const r = replaceAll(elements, query, by, opts)
              onReplace(r.elements)
              setNote(`Replaced ${r.count}`)
            }}
            className="rounded-md border border-border px-2 py-1 text-xs text-text-primary hover:bg-white/5 disabled:opacity-40"
          >
            Replace all
          </button>
        </>
      )}
      {note && <span className="text-xs text-text-tertiary">{note}</span>}
      <span className="flex-1" />
      <button type="button" onClick={onClose} className="rounded p-1 text-text-tertiary hover:bg-white/10" aria-label="Close find"><X className="h-4 w-4" /></button>
    </div>
  )
}
