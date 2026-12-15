'use client'

/**
 * Picture sync for a cut (fork): finds where the AAF's shot starts fall in
 * the picture (lib/sync-check) and keeps the answer on the cut, so every
 * preview, the VFX tab and the music previews land on the right frame.
 * Runs by itself the first time an editor opens the VFX list of a cut, and
 * again on request.
 */
import * as React from 'react'
import useSWR from 'swr'
import { Check, Loader2, Minus, Plus, ScanLine } from 'lucide-react'
import { api } from '@/lib/api'
import { useVideoPlayer } from '@/hooks/use-video-player'
import { checkSync, type SyncResult } from '@/lib/sync-check'
import { cn } from '@/lib/utils'

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'

export function PictureSync({
  assetId,
  versionId,
  cuts,
  fps,
  offset,
  canEdit,
  onSave,
}: {
  assetId: string
  versionId: string | undefined
  /** Where shots start, seconds into the video (before any offset). */
  cuts: number[]
  fps: number
  /** The saved offset; null: never checked. */
  offset: number | null | undefined
  canEdit: boolean
  onSave: (frames: number) => Promise<void> | void
}) {
  const [want, setWant] = React.useState(false)
  // Set by hand (fork): when the check reads it wrong, or to commit it.
  const [adjust, setAdjust] = React.useState<number | null>(null)
  const [state, setState] = React.useState<'idle' | 'checking' | 'done' | 'unsure'>('idle')
  const [result, setResult] = React.useState<SyncResult | null>(null)
  // First time an editor opens this cut's list: check by itself.
  const auto = canEdit && offset === null && cuts.length >= 3
  const running = want || auto
  const { data } = useSWR<{ url: string }>(
    running && versionId && state !== 'done' && state !== 'unsure' ? `/assets/${assetId}/stream?version_id=${versionId}` : null,
    (k: string) => api.get<{ url: string }>(k),
    { revalidateOnFocus: false },
  )
  const src = data?.url ? (data.url.startsWith('/') ? `${API_URL}${data.url}` : data.url) : null
  const player = useVideoPlayer(src, { detached: true })
  const { videoRef } = player
  const cutsRef = React.useRef(cuts)
  const saveRef = React.useRef(onSave)
  React.useEffect(() => {
    cutsRef.current = cuts
    saveRef.current = onSave
  })

  React.useEffect(() => {
    const v = videoRef.current
    if (!v || !src) return
    let cancelled = false
    const run = async () => {
      setState('checking')
      const r = await checkSync(v, cutsRef.current, fps, 12, () => cancelled)
      if (cancelled) return
      setResult(r)
      setWant(false)
      if (r.frames === null) {
        setState('unsure')
        return
      }
      setState('done')
      await saveRef.current(r.frames)
    }
    if (v.readyState >= 1) void run()
    else v.addEventListener('loadedmetadata', () => void run(), { once: true })
    return () => {
      cancelled = true
    }
  }, [videoRef, src, fps])

  const label =
    state === 'checking'
      ? 'Checking picture sync…'
      : state === 'unsure'
        ? "Couldn't tell picture sync from the cuts"
        : offset === null || offset === undefined
          ? 'Picture sync not checked'
          : offset === 0
            ? 'Picture in sync with the AAF'
            : `Picture ${Math.abs(offset)} frame${Math.abs(offset) === 1 ? '' : 's'} ${offset > 0 ? 'late' : 'early'}: corrected`
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 text-xs text-text-tertiary print:hidden">
      {state === 'checking' ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
      ) : offset === 0 ? (
        <Check className="h-3.5 w-3.5 text-emerald-400" />
      ) : (
        <ScanLine className={cn('h-3.5 w-3.5', offset ? 'text-amber-300' : '')} />
      )}
      <span title={result ? `${result.agreed} of ${result.checked} cuts agreed` : 'Found by looking where the picture cuts at each shot start'}>
        {label}
      </span>
      {canEdit && state !== 'checking' && adjust === null && (
        <>
          <button
            type="button"
            onClick={() => {
              setState('idle')
              setWant(true)
            }}
            className="text-accent hover:underline"
          >
            {offset === null || offset === undefined ? 'Check' : 'Check again'}
          </button>
          <span className="text-text-tertiary/50">·</span>
          <button type="button" onClick={() => setAdjust(offset ?? 0)} className="text-accent hover:underline">
            Set by hand
          </button>
        </>
      )}
      {canEdit && adjust !== null && (
        <span className="inline-flex items-center gap-1">
          <span>Picture runs</span>
          <button type="button" aria-label="One frame earlier" onClick={() => setAdjust((a) => (a ?? 0) - 1)} className="rounded border border-border p-0.5 hover:bg-bg-hover">
            <Minus className="h-3 w-3" />
          </button>
          <input
            type="number"
            value={adjust}
            onChange={(e) => setAdjust(Math.round(Number(e.target.value) || 0))}
            className="w-12 rounded border border-border bg-bg-tertiary px-1 py-0.5 text-center text-xs text-text-primary"
          />
          <button type="button" aria-label="One frame later" onClick={() => setAdjust((a) => (a ?? 0) + 1)} className="rounded border border-border p-0.5 hover:bg-bg-hover">
            <Plus className="h-3 w-3" />
          </button>
          <span>{Math.abs(adjust) === 1 ? 'frame' : 'frames'} {adjust > 0 ? 'late' : adjust < 0 ? 'early' : '(in sync)'}</span>
          <button
            type="button"
            onClick={() => {
              const v = adjust
              setAdjust(null)
              setResult(null)
              setState('done')
              void onSave(v)
            }}
            className="rounded bg-accent px-2 py-0.5 font-medium text-white"
          >
            Save
          </button>
          <button type="button" onClick={() => setAdjust(null)} className="hover:text-text-primary">
            Cancel
          </button>
        </span>
      )}
      {canEdit && adjust !== null && (
        <span className="basis-full text-text-tertiary">
          To find it: open any VFX shot&apos;s quick look, turn on TC and press I to go to the shot&apos;s first frame. If
          you still see the shot before, step forward with → and count: that many frames late. If you&apos;re already into
          the shot, step back with ←: that many early. The quick look&apos;s −1f / +1f saves the same number.
        </span>
      )}
      {src && <video ref={videoRef} muted playsInline preload="auto" className="hidden" aria-hidden />}
    </span>
  )
}
