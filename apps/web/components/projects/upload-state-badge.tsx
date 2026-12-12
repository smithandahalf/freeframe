'use client'

/**
 * "Uploading 42%" / "Processing 30%" on an asset that isn't ready yet (fork).
 * The asset is on the server from the moment its upload starts, so it shows
 * in its folder right away, like Frame.io, and can be moved or shared before
 * it lands. The percent comes from this browser's own upload when there is
 * one; someone else's upload just reads "Uploading…".
 */
import * as React from 'react'
import { Loader2 } from 'lucide-react'
import { useUploadStore } from '@/stores/upload-store'
import { cn } from '@/lib/utils'

export function useUploadState(assetId: string, status: string | null | undefined) {
  const pct = useUploadStore((s) => {
    const f = s.files.find((x) => x.assetId === assetId && (x.status === 'uploading' || x.status === 'processing'))
    if (!f) return null
    return Math.round(f.status === 'uploading' ? f.progress : f.processingProgress)
  })
  const mine = useUploadStore((s) =>
    s.files.find((x) => x.assetId === assetId && (x.status === 'uploading' || x.status === 'processing'))?.status ?? null,
  )
  const phase = mine ?? (status === 'uploading' || status === 'processing' ? status : null)
  return phase ? { phase, pct } : null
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
  const label = state.phase === 'uploading' ? 'Uploading' : 'Processing'
  const text = state.pct !== null ? `${label} ${state.pct}%` : `${label}…`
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
