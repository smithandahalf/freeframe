'use client'

/**
 * Export (fork): Excel with a thumbnail per row, Excel without, or a
 * FileMaker package, for the VFX list, cue sheet and continuity.
 */
import * as React from 'react'
import * as Popover from '@radix-ui/react-popover'
import { ChevronDown, Database, FileSpreadsheet, Loader2, Sheet } from 'lucide-react'
import type { ExportFormat } from '@/lib/tracker-export'
import { cn } from '@/lib/utils'

export function ExportMenu({
  run,
  compact,
  inline,
  thumbnails = true,
  className,
}: {
  run: (format: ExportFormat, thumbs: boolean) => Promise<void>
  /** A small text link (tracker links) instead of a button. */
  compact?: boolean
  /** Just the list, for a toolbar's Share & export menu (fork). */
  inline?: boolean
  /** Offer the thumbnail options (off where there's no picture). */
  thumbnails?: boolean
  className?: string
}) {
  const [open, setOpen] = React.useState(false)
  const [busy, setBusy] = React.useState<string | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const go = async (label: string, format: ExportFormat, thumbs: boolean) => {
    setBusy(label)
    setError(null)
    try {
      await run(format, thumbs)
      setOpen(false)
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't export")
    } finally {
      setBusy(null)
    }
  }
  const items: { label: string; hint: string; icon: React.ElementType; format: ExportFormat; thumbs: boolean }[] = [
    ...(thumbnails
      ? [{ label: 'Excel with thumbnails', hint: 'A still on every row (takes a little longer)', icon: FileSpreadsheet, format: 'xlsx' as const, thumbs: true }]
      : []),
    { label: thumbnails ? 'Excel, no thumbnails' : 'Excel', hint: 'Opens in Excel, Numbers or Google Sheets', icon: Sheet, format: 'xlsx', thumbs: false },
    { label: 'FileMaker', hint: 'XML, the stills and import steps, in a zip', icon: Database, format: 'filemaker', thumbs: thumbnails },
  ]
  const list = (
    <>
      {items.map((i) => (
        <button
          key={i.label}
          type="button"
          disabled={!!busy}
          onClick={() => go(i.label, i.format, i.thumbs)}
          className="flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-white/5 disabled:opacity-60"
        >
          {busy === i.label ? <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-accent" /> : <i.icon className="mt-0.5 h-4 w-4 shrink-0 text-text-tertiary" />}
          <span>
            <span className="block text-sm text-text-primary">{busy === i.label ? 'Preparing…' : i.label}</span>
            <span className="block text-[11px] text-text-tertiary">{i.hint}</span>
          </span>
        </button>
      ))}
      {error && <p className="px-2.5 pb-1.5 pt-1 text-xs text-status-error">{error}</p>}
    </>
  )
  if (inline) return list
  return (
    <Popover.Root open={open} onOpenChange={(o) => !busy && setOpen(o)}>
      <Popover.Trigger asChild>
        {compact ? (
          <button type="button" className={cn('inline-flex items-center gap-1 text-xs text-accent hover:underline', className)}>
            <FileSpreadsheet className="h-3 w-3" /> Export
          </button>
        ) : (
          <button
            type="button"
            className={cn(
              'inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-bg-secondary px-3 text-sm text-text-primary hover:bg-bg-hover',
              className,
            )}
          >
            <FileSpreadsheet className="h-3.5 w-3.5" /> Export <ChevronDown className="h-3.5 w-3.5 opacity-60" />
          </button>
        )}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={6} className="z-50 w-72 rounded-xl border border-white/10 bg-[#1a1a1f] p-1.5 shadow-2xl">
          {items.map((i) => (
            <button
              key={i.label}
              type="button"
              disabled={!!busy}
              onClick={() => go(i.label, i.format, i.thumbs)}
              className="flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-white/5 disabled:opacity-60"
            >
              {busy === i.label ? <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-accent" /> : <i.icon className="mt-0.5 h-4 w-4 shrink-0 text-text-tertiary" />}
              <span>
                <span className="block text-sm text-text-primary">{busy === i.label ? 'Preparing…' : i.label}</span>
                <span className="block text-[11px] text-text-tertiary">{i.hint}</span>
              </span>
            </button>
          ))}
          {error && <p className="px-2.5 pb-1.5 pt-1 text-xs text-status-error">{error}</p>}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
