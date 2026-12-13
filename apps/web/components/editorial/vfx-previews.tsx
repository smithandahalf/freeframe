'use client'

/**
 * Ready-made shot previews for tracker links (fork). Once the editor
 * confirms the picture sync, every visible VFX shot is rendered as a short
 * clip, so people on a link can play shots straight away. Clips follow sync,
 * handle and hide changes by themselves; a new AAF turns it off until the
 * sync is confirmed again.
 */
import * as React from 'react'
import useSWR from 'swr'
import { Check, Film, Loader2 } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import type { VfxPreviews } from '@/lib/vfx'
import { ProgressLine } from '@/components/shared/progress-line'

export function PreviewPrep({ assetId, canEdit, offsetKnown }: { assetId: string; canEdit: boolean; offsetKnown: boolean }) {
  const { data, mutate } = useSWR<VfxPreviews>(`/assets/${assetId}/vfx-previews`, (k: string) => api.get<VfxPreviews>(k), {
    refreshInterval: (d) => (d && (d.status === 'queued' || d.status === 'rendering') ? 3000 : 0),
    revalidateOnFocus: false,
  })
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const set = async (confirm: boolean) => {
    setBusy(true)
    setError(null)
    try {
      await mutate(await api.post<VfxPreviews>(`/assets/${assetId}/vfx-previews`, { confirm }), { revalidate: false })
    } catch (e) {
      setError(e instanceof ApiError ? e.detail : "Couldn't do that")
    } finally {
      setBusy(false)
    }
  }
  if (!data) return null
  const active = data.status === 'queued' || data.status === 'rendering'
  if (!canEdit && !data.confirmed) return null
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 text-xs text-text-tertiary print:hidden">
      {active ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
      ) : data.status === 'ready' ? (
        <Check className="h-3.5 w-3.5 text-emerald-400" />
      ) : (
        <Film className="h-3.5 w-3.5" />
      )}
      <span title="Short clips of each shot, with handles, for tracker links that play shots">
        {!data.confirmed
          ? 'Link previews: made when played'
          : active
            ? `Preparing link previews ${data.done} of ${data.total || '…'}`
            : data.status === 'ready'
              ? `Link previews ready (${data.total})`
              : data.error || 'Link previews: some failed'}
      </span>
      {canEdit && !data.confirmed && (
        <button
          type="button"
          disabled={busy || !offsetKnown}
          onClick={() => set(true)}
          title={offsetKnown ? 'Make every shot ready to play on tracker links' : 'Check the picture sync first'}
          className="text-accent hover:underline disabled:cursor-default disabled:opacity-50 disabled:no-underline"
        >
          Sync is right: prepare them
        </button>
      )}
      {canEdit && data.confirmed && !active && (
        <button type="button" disabled={busy} onClick={() => set(false)} className="text-text-tertiary hover:text-text-primary hover:underline">
          Turn off
        </button>
      )}
      {error && <span className="text-status-error">{error}</span>}
    </span>
  )
}

/** The bar under the tracker's heading while link previews are being made. */
export function PreviewProgress({ assetId }: { assetId: string }) {
  const { data } = useSWR<VfxPreviews>(`/assets/${assetId}/vfx-previews`, (k: string) => api.get<VfxPreviews>(k), {
    refreshInterval: (d) => (d && (d.status === 'queued' || d.status === 'rendering') ? 3000 : 0),
    revalidateOnFocus: false,
  })
  if (!data || !(data.status === 'queued' || data.status === 'rendering')) return null
  const fraction = data.status === 'queued' || !data.total ? null : data.done / data.total
  return (
    <ProgressLine
      className="mt-2 print:hidden"
      label={
        data.status === 'queued'
          ? 'Link previews: waiting for the worker…'
          : `Making link previews: ${data.done} of ${data.total} shots ready`
      }
      fraction={fraction}
    />
  )
}
