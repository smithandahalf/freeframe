'use client'

/** The cut a tracker is about (fork): its name (opens it), "Current cut" when
 *  it's the one the project's tools open, and the AAF it was read from. */
import * as React from 'react'
import Link from 'next/link'
import useSWR from 'swr'
import { Film } from 'lucide-react'
import { api } from '@/lib/api'
import { cn } from '@/lib/utils'

export function CutBadge({
  projectId,
  assetId,
  name,
  href,
  history,
  aaf,
  sync,
  older = false,
  from,
  note,
  className,
}: {
  projectId: string
  assetId: string
  name?: string | null
  href: string
  history?: React.ReactNode
  /** The imported sequence's name. */
  aaf?: string | null
  sync?: React.ReactNode
  /** An older cut from the history is on screen: its own name, no "Current cut". */
  older?: boolean
  /** This page's own address: the cut's back arrow returns here. */
  from?: string
  /** What couldn't be established placing the cut in its picture (fork,
   *  lib/record-clock clockNote): shown under the name. */
  note?: string | null
  className?: string
}) {
  const { data: current } = useSWR<{ asset_id: string | null }>(
    `/projects/${projectId}/current-cut`,
    (k: string) => api.get<{ asset_id: string | null }>(k),
    { revalidateOnFocus: false, shouldRetryOnError: false },
  )
  const isCurrent = !older && current?.asset_id === assetId
  return (
    <span className={cn('ff-cut-badge inline-flex min-w-0 max-w-full flex-wrap items-center gap-x-2 gap-y-1', className)}>
      <Link
        href={from ? `${href}${href.includes('?') ? '&' : '?'}from=${encodeURIComponent(from)}` : href}
        title="Open the cut"
        className="inline-flex h-7 min-w-0 max-w-full items-center gap-1.5 rounded-md border border-border bg-bg-tertiary px-2 py-0.5 text-sm font-medium text-text-primary hover:border-accent/60 print:border-0 print:bg-transparent print:px-0 print:text-black"
      >
        <Film className="h-3.5 w-3.5 shrink-0 text-text-tertiary print:hidden" />
        <span className="truncate">{name || 'This cut'}</span>
      </Link>
      {older && (
        <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-300 print:hidden">Older cut</span>
      )}
      {isCurrent && (
        <span className="rounded-full bg-accent/15 px-2 py-0.5 text-[11px] font-medium text-accent print:hidden" title="The cut the project's tools open">
          Current cut
        </span>
      )}
      {history}
      {(aaf || sync) && (
        <span className="inline-flex min-w-0 items-center gap-1 text-xs text-text-tertiary">
          {sync && <span className="print:hidden">{sync}</span>}
          <span className={cn(!!sync && 'hidden print:inline', 'rounded bg-white/10 px-1 py-px text-[10px] font-semibold uppercase tracking-wide text-text-secondary print:bg-transparent')}>AAF</span>
          <span className="max-w-[clamp(9rem,24vw,32rem)] truncate print:max-w-none" title={aaf ?? undefined}>{aaf}</span>
        </span>
      )}
      {note && <span data-testid="clock-note" className="basis-full text-xs text-text-tertiary">{note}</span>}
    </span>
  )
}
