'use client'

/** Compare scripts (fork): any two of the current text, a saved draft, or
 *  another script in the project (a White draft against its Blue revision,
 *  say), inline or side by side. Changed words are marked, unchanged
 *  stretches fold away, and the scenes that changed are listed to jump to. */
import * as React from 'react'
import useSWR from 'swr'
import * as Dialog from '@radix-ui/react-dialog'
import { ArrowRight, Columns2, Loader2, Rows3, X } from 'lucide-react'
import { api } from '@/lib/api'
import { shown, type ScreenplayDoc, type ScreenplaySummary, type ScreenplayVersion, type ScriptElement } from '@/lib/screenplay'
import { diffDrafts, wordDiff, type DiffRow } from '@/lib/screenplay-tools'
import { cn } from '@/lib/utils'

type Row = DiffRow & { scene: string; at: number }
type ViewRow = Row | { kind: 'fold'; n: number }

const INDENT: Record<string, string> = {
  character: 'pl-[38%]',
  parenthetical: 'pl-[30%] pr-[25%]',
  dialogue: 'pl-[20%] pr-[15%]',
  transition: 'text-right',
}

function useSide(value: string, sid: string, current: ScriptElement[], open: boolean) {
  const key = !open || value === 'now' ? null : value.startsWith('v:') ? `/screenplays/${sid}/versions/${value.slice(2)}` : `/screenplays/${value.slice(2)}`
  const { data, isLoading } = useSWR<{ doc: ScreenplayDoc }>(key, (k: string) => api.get<{ doc: ScreenplayDoc }>(k))
  if (value === 'now') return { els: current, loading: false }
  return { els: data ? data.doc.elements ?? [] : null, loading: isLoading }
}

export function CompareDialog({
  open,
  onOpenChange,
  sid,
  projectId,
  versions,
  current,
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
  sid: string
  projectId?: string
  versions: ScreenplayVersion[]
  current: ScriptElement[]
}) {
  const { data: scripts } = useSWR<ScreenplaySummary[]>(open && projectId ? `/projects/${projectId}/screenplays` : null, (k: string) => api.get<ScreenplaySummary[]>(k))
  const others = (scripts ?? []).filter((s) => s.id !== sid)
  const [from, setFrom] = React.useState('')
  const [to, setTo] = React.useState('now')
  const [sideBySide, setSideBySide] = React.useState(true)
  const a = from || (versions[0] ? `v:${versions[0].id}` : others[0] ? `s:${others[0].id}` : 'now')
  const A = useSide(a, sid, current, open)
  const B = useSide(to, sid, current, open)
  const listRef = React.useRef<HTMLDivElement>(null)

  const rows: Row[] = React.useMemo(() => {
    if (!A.els || !B.els) return []
    let scene = 'Before the first scene'
    return diffDrafts(A.els, B.els).map((r, at) => {
      const h = r.new?.type === 'scene' ? r.new : r.old?.type === 'scene' ? r.old : null
      if (h) scene = `${h.num ? `${h.num} ` : ''}${shown(h)}`.slice(0, 70)
      return { ...r, scene, at }
    })
  }, [A.els, B.els])
  const counts = rows.reduce((acc, r) => ({ ...acc, [r.kind]: (acc[r.kind] ?? 0) + 1 }), {} as Record<string, number>)
  const changedScenes = [...new Map(rows.filter((r) => r.kind !== 'same').map((r) => [r.scene, r.at])).entries()]

  // Fold unchanged runs, keeping one line of context each side.
  const view: ViewRow[] = []
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].kind !== 'same') {
      view.push(rows[i])
      continue
    }
    let j = i
    while (j < rows.length && rows[j].kind === 'same') j++
    const run = j - i
    if (run <= 3) rows.slice(i, j).forEach((r) => view.push(r))
    else {
      if (i > 0) view.push(rows[i])
      view.push({ kind: 'fold', n: run - (i > 0 ? 1 : 0) - (j < rows.length ? 1 : 0) })
      if (j < rows.length) view.push(rows[j - 1])
    }
    i = j - 1
  }

  const jump = (at: number) => {
    const el = listRef.current?.querySelector(`[data-at="${at}"]`)
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }

  const options = (
    <>
      <option value="now">Current text</option>
      {versions.length > 0 && (
        <optgroup label="Saved drafts">
          {versions.map((v) => (
            <option key={v.id} value={`v:${v.id}`}>
              {v.label}
              {v.created_at ? ` (${new Date(v.created_at).toLocaleDateString()})` : ''}
            </option>
          ))}
        </optgroup>
      )}
      {others.length > 0 && (
        <optgroup label="Other scripts in this project">
          {others.map((s) => (
            <option key={s.id} value={`s:${s.id}`}>
              {s.title}
            </option>
          ))}
        </optgroup>
      )}
    </>
  )
  const loading = A.loading || B.loading
  const ready = !!A.els && !!B.els

  const cell = (e: ScriptElement | undefined, tone: 'old' | 'new' | 'same', words?: { t: string; mark: boolean }[]) =>
    e ? (
      <div className={cn('whitespace-pre-wrap', INDENT[e.type], e.type === 'scene' && 'font-bold')}>
        {words
          ? words.map((w, i) => (
              <span key={i} className={w.mark ? (tone === 'old' ? 'rounded-sm bg-red-500/30 text-red-200 line-through' : 'rounded-sm bg-emerald-500/30 text-emerald-100') : undefined}>
                {w.t}
              </span>
            ))
          : shown(e)}
      </div>
    ) : null

  const body = (r: Row, n: number) => {
    const wd = r.kind === 'changed' ? wordDiff(shown(r.old!), shown(r.new!)) : null
    const oldWords = wd?.old.map((w) => ({ t: w.t, mark: w.gone }))
    const newWords = wd?.new.map((w) => ({ t: w.t, mark: w.added }))
    const tint = (k: 'old' | 'new') =>
      r.kind === 'same' ? 'text-text-tertiary' : r.kind === 'changed' ? (k === 'old' ? 'bg-red-500/[0.07] text-red-200/90' : 'bg-emerald-500/[0.07] text-emerald-100') : k === 'old' ? 'bg-red-500/10 text-red-300' : 'bg-emerald-500/10 text-emerald-200'
    if (sideBySide) {
      return (
        <div key={n} data-at={r.at} className="grid grid-cols-2 gap-3">
          <div className={cn('rounded px-2 py-0.5', r.old && tint('old'), r.kind === 'removed' && 'line-through')}>{cell(r.old, r.kind === 'same' ? 'same' : 'old', oldWords)}</div>
          <div className={cn('rounded px-2 py-0.5', r.new && tint('new'))}>{cell(r.new, r.kind === 'same' ? 'same' : 'new', newWords)}</div>
        </div>
      )
    }
    if (r.kind === 'changed') {
      return (
        <div key={n} data-at={r.at}>
          <div className={cn('rounded px-2 py-0.5', tint('old'))}>{cell(r.old, 'old', oldWords)}</div>
          <div className={cn('rounded px-2 py-0.5', tint('new'))}>{cell(r.new, 'new', newWords)}</div>
        </div>
      )
    }
    return (
      <div key={n} data-at={r.at} className={cn('rounded px-2 py-0.5', tint(r.kind === 'removed' ? 'old' : 'new'), r.kind === 'removed' && 'line-through')}>
        {cell(r.new ?? r.old, 'same')}
      </div>
    )
  }

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/70" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex h-[90vh] w-[min(84rem,97vw)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border border-border bg-bg-secondary p-5 shadow-2xl">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <Dialog.Title className="mr-2 text-base font-semibold text-text-primary">Compare</Dialog.Title>
            <Dialog.Description className="sr-only">Changes between two versions of a script</Dialog.Description>
            <select value={a} onChange={(e) => setFrom(e.target.value)} className="max-w-[16rem] rounded-md border border-border bg-bg-tertiary px-2 py-1 text-sm text-text-primary">
              {options}
            </select>
            <ArrowRight className="h-4 w-4 text-text-tertiary" />
            <select value={to} onChange={(e) => setTo(e.target.value)} className="max-w-[16rem] rounded-md border border-border bg-bg-tertiary px-2 py-1 text-sm text-text-primary">
              {options}
            </select>
            <span className="flex-1" />
            {ready && (
              <span className="text-xs text-text-tertiary">
                <span className="text-emerald-400">+{counts.added ?? 0}</span> · <span className="text-red-400">−{counts.removed ?? 0}</span> · <span className="text-amber-300">~{counts.changed ?? 0}</span>
              </span>
            )}
            <div className="flex rounded-md border border-border p-0.5">
              <button type="button" title="Side by side" aria-pressed={sideBySide} onClick={() => setSideBySide(true)} className={cn('rounded p-1', sideBySide ? 'bg-bg-hover text-text-primary' : 'text-text-tertiary')}>
                <Columns2 className="h-3.5 w-3.5" />
              </button>
              <button type="button" title="Inline" aria-pressed={!sideBySide} onClick={() => setSideBySide(false)} className={cn('rounded p-1', !sideBySide ? 'bg-bg-hover text-text-primary' : 'text-text-tertiary')}>
                <Rows3 className="h-3.5 w-3.5" />
              </button>
            </div>
            <Dialog.Close className="rounded p-1 text-text-tertiary hover:bg-white/10" aria-label="Close">
              <X className="h-4 w-4" />
            </Dialog.Close>
          </div>
          <div className="flex min-h-0 flex-1 gap-3">
            {ready && changedScenes.length > 0 && (
              <nav className="hidden w-52 shrink-0 overflow-y-auto rounded-lg border border-border bg-bg-primary p-1 md:block">
                <p className="px-2 py-1 text-[11px] font-medium uppercase tracking-wide text-text-tertiary">Changed scenes ({changedScenes.length})</p>
                {changedScenes.map(([scene, at]) => (
                  <button key={scene + at} type="button" onClick={() => jump(at)} className="block w-full truncate rounded px-2 py-1 text-left text-xs text-text-secondary hover:bg-bg-hover hover:text-text-primary" title={scene}>
                    {scene}
                  </button>
                ))}
              </nav>
            )}
            <div
              ref={listRef}
              className="min-h-0 flex-1 overflow-auto rounded-lg border border-border bg-bg-primary p-3 text-[13px] leading-snug"
              style={{ fontFamily: '"Courier Prime", "Courier New", Courier, monospace' }}
            >
              {sideBySide && ready && (
                <div className="sticky top-0 z-10 -mx-3 -mt-3 mb-2 grid grid-cols-2 gap-3 border-b border-border bg-bg-primary px-5 py-1.5 font-sans text-[11px] uppercase tracking-wide text-text-tertiary">
                  <span>Before</span>
                  <span>After</span>
                </div>
              )}
              {!versions.length && !others.length && <p className="font-sans text-sm text-text-tertiary">Save a draft (Drafts › Save draft) or import another script into this project, then compare.</p>}
              {a === to && <p className="font-sans text-sm text-text-tertiary">Pick two different versions.</p>}
              {loading && (
                <p className="flex items-center gap-2 font-sans text-sm text-text-tertiary">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> Comparing…
                </p>
              )}
              {ready && a !== to && rows.every((r) => r.kind === 'same') && <p className="font-sans text-sm text-text-tertiary">No changes.</p>}
              {ready &&
                a !== to &&
                view.map((r, n) =>
                  r.kind === 'fold' ? (
                    <p key={n} className="my-1 text-center font-sans text-[11px] text-text-tertiary">
                      … {r.n} unchanged …
                    </p>
                  ) : (
                    body(r as Row, n)
                  ),
                )}
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
