'use client'

/**
 * Which scene on the scene list a continuity row is (fork): for footage the
 * script doesn't place on its own, a pickup or an added insert, or to point
 * a row at a renumbered or added scene. The row then shows that scene's
 * number and heading, and its summary and story day from the list.
 */
import * as React from 'react'
import * as Popover from '@radix-ui/react-popover'
import useSWR from 'swr'
import { ListTree, Search, X } from 'lucide-react'
import { api } from '@/lib/api'
import { cn } from '@/lib/utils'

type ListRow = { key: string; number: string; heading: string; added?: boolean; edit: { number?: string; heading?: string; summary?: string } }

function ScriptScenes({
  projectId,
  script,
  q,
  onPick,
}: {
  projectId: string
  script: { id: string; name: string }
  q: string
  onPick: (ref: string, number: string, heading: string) => void
}) {
  const { data } = useSWR<{ rows: ListRow[] }>(`/projects/${projectId}/scripts/${script.id}/breakdown`, (k: string) => api.get<{ rows: ListRow[] }>(k))
  const rows = (data?.rows ?? []).filter((r) => {
    if (!q.trim()) return true
    const t = `${r.edit.number ?? r.number} ${r.edit.heading ?? r.heading} ${r.edit.summary ?? ''}`.toLowerCase()
    return q.toLowerCase().split(/\s+/).every((w) => t.includes(w))
  })
  if (!data) return <p className="px-2 py-1 text-xs text-text-tertiary">Reading {script.name}…</p>
  return (
    <div>
      <p className="px-2 pb-1 pt-2 text-[10px] uppercase tracking-wider text-text-tertiary">{script.name}</p>
      {rows.slice(0, 200).map((r) => {
        const number = r.edit.number ?? r.number
        const heading = r.edit.heading ?? r.heading
        return (
          <button
            key={r.key}
            type="button"
            onClick={() => onPick(`${script.id}::${r.key}`, number, heading)}
            className="flex w-full items-baseline gap-2 rounded px-2 py-1 text-left text-xs hover:bg-bg-hover"
          >
            <span className="w-10 shrink-0 font-mono text-text-secondary">{number}</span>
            <span className="min-w-0 flex-1 truncate text-text-primary">{heading}</span>
            {r.added && <span className="shrink-0 text-[10px] text-accent">added</span>}
          </button>
        )
      })}
    </div>
  )
}

export function SceneRefPicker({
  projectId,
  scripts,
  current,
  onPick,
}: {
  projectId: string
  scripts: { id: string; name: string }[]
  current?: string
  onPick: (change: { scene_ref: string; number?: string; heading?: string }) => void
}) {
  const [open, setOpen] = React.useState(false)
  const [q, setQ] = React.useState('')
  if (!scripts.length) return null
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          title={current ? 'Matched to a scene on the scene list: change' : 'Which scene on the scene list this is'}
          className={cn('rounded p-1 hover:bg-bg-hover hover:text-text-primary print:hidden', current ? 'text-accent' : 'text-text-tertiary')}
        >
          <ListTree className="h-3.5 w-3.5" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={4} className="z-50 w-[min(26rem,92vw)] rounded-lg border border-border bg-bg-elevated p-2 shadow-xl">
          <div className="relative">
            <Search className="absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-tertiary" />
            <input
              autoFocus
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Find a scene on the scene list"
              className="h-8 w-full rounded-md border border-border bg-bg-tertiary pl-7 pr-2 text-sm text-text-primary focus:border-accent focus:outline-none"
            />
          </div>
          <div className="mt-1 max-h-80 overflow-y-auto">
            {scripts.map((s) => (
              <ScriptScenes
                key={s.id}
                projectId={projectId}
                script={s}
                q={q}
                onPick={(ref, number, heading) => {
                  onPick({ scene_ref: ref, number, heading })
                  setOpen(false)
                }}
              />
            ))}
          </div>
          {current && (
            <button
              type="button"
              onClick={() => {
                onPick({ scene_ref: '', number: '', heading: '' })
                setOpen(false)
              }}
              className="mt-1 flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-left text-xs text-text-secondary hover:bg-bg-hover"
            >
              <X className="h-3.5 w-3.5" /> Not matched: back to what the script placed
            </button>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
