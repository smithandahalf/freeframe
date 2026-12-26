'use client'

/** History wraps the name when available. Only the Review tab opens the viewer. */
import * as React from 'react'
import useSWR from 'swr'
import { Film } from 'lucide-react'
import { api } from '@/lib/api'
import { cn } from '@/lib/utils'
import { useEditHistory } from '@/lib/edit-history'

export function CutBadge({
  projectId,
  assetId,
  name,
  history,
  aaf,
  sync,
  older = false,
  showCurrent = true,
  note,
  className,
}: {
  projectId: string
  assetId: string
  name?: string | null
  history?: (label: React.ReactNode) => React.ReactNode
  /** The imported sequence's name. */
  aaf?: string | null
  sync?: React.ReactNode
  /** An older cut from the history is on screen: its own name, no "Current cut". */
  older?: boolean
  showCurrent?: boolean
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
  const isCurrent = showCurrent && !older && current?.asset_id === assetId
  const cuts = useEditHistory(aaf && !older ? projectId : undefined)
  const live = cuts?.find(c=>c.asset_id===assetId && c.current) ?? cuts?.find(c=>c.asset_id===assetId)
  const title = live?.version_name || name || 'This cut'
  const label = <>
    <Film aria-hidden className="h-3.5 w-3.5 shrink-0 text-text-tertiary print:hidden" />
    <span className="min-w-0 truncate" title={title}>{title}</span>
    {isCurrent && <span role="img" aria-label="Current cut" title="Current cut for this project" className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent print:hidden" />}
  </>
  return (
    <span className={cn('ff-cut-badge inline-flex min-w-0 max-w-full flex-wrap items-center gap-x-2 gap-y-1', className)}>
      {history ? history(label) : <span className="ff-cut-label">{label}</span>}
      {older && (
        <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-300 print:hidden">Older cut</span>
      )}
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
