'use client'

/**
 * "Uploading 42%" / "Processing 30%" on an asset that isn't ready yet (fork).
 * The asset is on the server from the moment its upload starts, so it shows
 * in its folder right away, like Frame.io, and can be moved or shared before
 * it lands. The percent comes from this browser's own upload when there is
 * one, else from what the sending window reported to the server (another
 * computer, the Mac app): "Uploading 42% · Anna", or "stalled" when that
 * window stopped reporting.
 */
import * as React from 'react'
import { Loader2 } from 'lucide-react'
import { useUploadStore } from '@/stores/upload-store'
import { cn } from '@/lib/utils'
import { remoteUploadStuck, useProjectUploads, useRouteProjectId } from '@/lib/shared-uploads'

export function useUploadState(assetId: string, status: string | null | undefined) {
  const pct = useUploadStore((s) => {
    const f = s.files.find((x) => x.assetId === assetId && (x.status === 'uploading' || x.status === 'processing'))
    if (!f) return null
    return Math.round(f.status === 'uploading' ? f.progress : f.processingProgress)
  })
  const mine = useUploadStore((s) =>
    s.files.find((x) => x.assetId === assetId && (x.status === 'uploading' || x.status === 'processing'))?.status ?? null,
  )
  const shared = useProjectUploads(useRouteProjectId()).find((u) => u.asset_id === assetId)
  if (mine) return { phase: mine, pct, by: null as string | null, stalled: false }
  if (shared) {
    return {
      phase: shared.phase,
      pct: shared.percent === null ? null : Math.round(shared.percent),
      by: shared.by_name,
      stalled: remoteUploadStuck(shared),
    }
  }
  const phase = status === 'uploading' || status === 'processing' ? status : null
  return phase ? { phase, pct, by: null as string | null, stalled: false } : null
}

export function UploadStateBadge({
  assetId,
  status,
  variant = 'overlay',
  className,
}: {
  assetId: string
  status: string | null | undefined
  /** `overlay` on a card's picture, `inline` beside a name. */
  variant?: 'overlay' | 'inline'
  className?: string
}) {
  const state = useUploadState(assetId, status)
  if (!state) return null
  const label = state.phase === 'uploading' ? (state.stalled ? 'Upload stalled' : 'Uploading') : 'Processing'
  const text = (state.pct !== null ? `${label} ${state.pct}%` : `${label}…`) + (state.by ? ` · ${state.by.split(' ')[0]}` : '')
  if (variant === 'inline') {
    return (
      <span className={cn('inline-flex shrink-0 items-center gap-1 rounded-full bg-accent/15 px-2 py-0.5 text-[11px] text-accent', className)}>
        <Loader2 className="h-3 w-3 animate-spin" />
        {text}
      </span>
    )
  }
  return (
    <div className={cn('pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/50', className)}>
      <span className="inline-flex items-center gap-1.5 rounded-full bg-black/70 px-2.5 py-1 text-xs text-white">
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        {text}
      </span>
      {state.pct !== null && (
        <div className="h-1 w-1/2 overflow-hidden rounded-full bg-white/15">
          <div className="h-full rounded-full bg-accent transition-[width] duration-500" style={{ width: `${state.pct}%` }} />
        </div>
      )}
    </div>
  )
}
