'use client'

/** "Copy to project…" (fork): a list of the projects you can edit, to send
 *  a copy of a script or titles into. */
import * as React from 'react'
import * as Popover from '@radix-ui/react-popover'
import useSWR from 'swr'
import { Check, Copy, Loader2 } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import type { Project } from '@/types'
import { cn } from '@/lib/utils'

export function CopyToProject({
  currentProjectId,
  onCopy,
  label = 'Copy to project…',
  compact = false,
}: {
  currentProjectId: string
  /** Do the copy; the message says where it went. */
  onCopy: (projectId: string) => Promise<string | void>
  label?: string
  compact?: boolean
}) {
  const [open, setOpen] = React.useState(false)
  const { data } = useSWR<Project[]>(open ? '/projects' : null, (k: string) => api.get<Project[]>(k))
  const [busy, setBusy] = React.useState<string | null>(null)
  const [done, setDone] = React.useState<string | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const projects = (Array.isArray(data) ? data : []).filter(
    (p) => p.id !== currentProjectId && !p.is_workspace && (p.role === 'owner' || p.role === 'editor'),
  )
  return (
    <Popover.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o)
        if (o) {
          setDone(null)
          setError(null)
        }
      }}
    >
      <Popover.Trigger asChild>
        <button
          type="button"
          title={label}
          aria-label={label}
          className={cn(
            compact
              ? 'rounded-md p-2 text-text-tertiary hover:bg-white/10 hover:text-text-primary'
              : 'inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-bg-tertiary px-3 text-xs font-medium text-text-primary hover:bg-bg-hover',
          )}
        >
          <Copy className={compact ? 'h-4 w-4' : 'h-3.5 w-3.5'} />
          {!compact && label}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={6} className="z-50 max-h-80 w-72 overflow-y-auto rounded-lg border border-border bg-bg-elevated p-1 shadow-xl">
          <p className="px-2.5 pb-1 pt-1.5 text-[11px] text-text-tertiary">Copy into a project you can edit. This one stays where it is.</p>
          {!data && <p className="px-2.5 py-2 text-xs text-text-tertiary">Loading…</p>}
          {data && projects.length === 0 && <p className="px-2.5 py-2 text-xs text-text-tertiary">No projects you can edit.</p>}
          {projects.map((p) => (
            <button
              key={p.id}
              type="button"
              disabled={!!busy}
              onClick={async () => {
                setBusy(p.id)
                setError(null)
                try {
                  const msg = await onCopy(p.id)
                  setDone(msg || `Copied to ${p.name}`)
                } catch (err) {
                  setError(err instanceof ApiError ? err.detail : "Couldn't copy it")
                } finally {
                  setBusy(null)
                }
              }}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm text-text-primary hover:bg-bg-hover disabled:opacity-50"
            >
              <span className="min-w-0 flex-1 truncate">{p.name}</span>
              {busy === p.id && <Loader2 className="h-3.5 w-3.5 animate-spin text-text-tertiary" />}
            </button>
          ))}
          {done && (
            <p className="flex items-center gap-1.5 px-2.5 py-2 text-xs text-status-success">
              <Check className="h-3.5 w-3.5" /> {done}
            </p>
          )}
          {error && <p className="px-2.5 py-2 text-xs text-status-error">{error}</p>}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
