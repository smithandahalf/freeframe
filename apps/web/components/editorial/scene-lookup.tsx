'use client'

/**
 * Find a scene in the scripts from a few words (fork): type "Trophy case
 * scene" or "sc 23", pick the scene that fits, and its short summary fills
 * the scene description. The summary is the one written in the script's
 * breakdown, else a line from the script; ✦ writes a proper one (and keeps
 * it in the breakdown for next time) when AI is set up.
 */
import * as React from 'react'
import * as Popover from '@radix-ui/react-popover'
import { Loader2, Search, Sparkles } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { cn } from '@/lib/utils'

interface Found {
  script_id: string
  script: string
  key: string
  number: string
  heading: string
  page?: number | null
  summary: string
  written: boolean
}

export function SceneLookup({
  projectId,
  assetId,
  initial,
  onPick,
  className,
}: {
  projectId: string
  assetId?: string
  /** What the field says now: the first search. */
  initial?: string
  onPick: (summary: string) => void
  className?: string
}) {
  const [open, setOpen] = React.useState(false)
  const [q, setQ] = React.useState('')
  const [results, setResults] = React.useState<Found[] | null>(null)
  const [ai, setAi] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const [writing, setWriting] = React.useState<string | null>(null)
  const [error, setError] = React.useState<string | null>(null)

  const run = React.useCallback(
    async (text: string) => {
      if (text.trim().length < 2) {
        setResults(null)
        return
      }
      setBusy(true)
      setError(null)
      try {
        const p = new URLSearchParams({ q: text, ...(assetId ? { asset_id: assetId } : {}) })
        const r = await api.get<{ results: Found[]; ai: boolean }>(`/projects/${projectId}/scene-lookup?${p}`)
        setResults(r.results)
        setAi(r.ai)
      } catch (e) {
        setError(e instanceof ApiError ? e.message : "Couldn't search the scripts")
      } finally {
        setBusy(false)
      }
    },
    [projectId, assetId],
  )
  // Search as you type, a moment after the last key.
  React.useEffect(() => {
    if (!open) return
    const t = setTimeout(() => void run(q), 300)
    return () => clearTimeout(t)
  }, [q, open, run])

  const write = async (f: Found) => {
    setWriting(f.key)
    setError(null)
    try {
      const r = await api.post<{ summary: string }>(`/projects/${projectId}/scene-lookup/summary`, { script_id: f.script_id, key: f.key })
      setResults((rs) => rs?.map((x) => (x.key === f.key && x.script_id === f.script_id ? { ...x, summary: r.summary, written: true } : x)) ?? rs)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Couldn't write a summary")
    } finally {
      setWriting(null)
    }
  }

  return (
    <Popover.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o)
        if (o) {
          setQ(initial ?? '')
          setResults(null)
        }
      }}
    >
      <Popover.Trigger asChild>
        <button
          type="button"
          title="Find the scene in the script and fill in its summary"
          aria-label="Find the scene in the script"
          className={cn('rounded p-1 text-text-tertiary hover:bg-bg-hover hover:text-text-primary print:hidden', className)}
        >
          <Search className="h-3.5 w-3.5" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content sideOffset={4} align="start" className="z-50 w-[min(26rem,92vw)] rounded-lg border border-border bg-bg-elevated p-2 shadow-xl">
          <div className="relative">
            <Search className="absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-tertiary" />
            <input
              autoFocus
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder='A few words: "Trophy case", "sc 23"'
              className="h-8 w-full rounded-md border border-border bg-bg-tertiary pl-7 pr-7 text-sm text-text-primary focus:border-accent focus:outline-none"
            />
            {busy && <Loader2 className="absolute right-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 animate-spin text-text-tertiary" />}
          </div>
          {error && <p className="mt-2 px-1 text-xs text-status-error">{error}</p>}
          {results && results.length === 0 && !busy && (
            <p className="mt-2 px-1 text-xs text-text-tertiary">No scene in the scripts fits. The cut&apos;s scripts are the ones picked for its transcript, else the project&apos;s screenplays.</p>
          )}
          {results && results.length > 0 && (
            <ul className="mt-2 max-h-80 overflow-y-auto">
              {results.map((f) => (
                <li key={`${f.script_id}|${f.key}`} className="rounded hover:bg-bg-hover">
                  <button
                    type="button"
                    onClick={() => {
                      onPick(f.summary)
                      setOpen(false)
                    }}
                    className="block w-full px-2 py-1.5 text-left"
                  >
                    <span className="block truncate text-[11px] text-text-tertiary">
                      {f.number ? `Sc ${f.number} · ` : ''}
                      {f.heading}
                      {f.page ? ` · p${f.page}` : ''}
                    </span>
                    <span className={cn('block text-sm', f.written ? 'text-text-primary' : 'text-text-secondary')}>{f.summary || '—'}</span>
                  </button>
                  {!f.written && ai && (
                    <button
                      type="button"
                      onClick={() => void write(f)}
                      disabled={writing !== null}
                      className="mb-1 ml-2 inline-flex items-center gap-1 text-[11px] text-accent hover:underline disabled:opacity-50"
                    >
                      {writing === f.key ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />} Write a short summary
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
