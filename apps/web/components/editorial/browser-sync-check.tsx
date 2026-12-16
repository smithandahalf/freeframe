'use client'

/**
 * Picture sync measured in this browser (fork): plays the same stream the
 * viewer and quick looks play, and finds where its picture cuts around the
 * AAF's cuts. The server's check reads the uploaded file and the stream's
 * timing; this one reads what this player actually shows, so where the two
 * disagree, this is the one that matches what you see here.
 */
import * as React from 'react'
import useSWR from 'swr'
import { Loader2 } from 'lucide-react'
import { api } from '@/lib/api'
import { useVideoPlayer } from '@/hooks/use-video-player'
import { checkSync, type SyncResult } from '@/lib/sync-check'

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'

export function BrowserSyncCheck({
  assetId,
  versionId,
  cuts,
  fps,
  canEdit,
  onUse,
}: {
  assetId: string
  versionId: string | undefined
  /** Where the AAF's picture cuts fall, seconds into the video, before any sync. */
  cuts: number[]
  fps: number
  canEdit: boolean
  onUse: (frames: number) => void
}) {
  const [run, setRun] = React.useState(0)
  const [state, setState] = React.useState<'idle' | 'checking' | 'done'>('idle')
  const [result, setResult] = React.useState<SyncResult | null>(null)
  const { data } = useSWR<{ url: string }>(
    run > 0 && versionId ? `/assets/${assetId}/stream?version_id=${versionId}` : null,
    (k: string) => api.get<{ url: string }>(k),
    { revalidateOnFocus: false },
  )
  const src = data?.url ? (data.url.startsWith('/') ? `${API_URL}${data.url}` : data.url) : null
  const { videoRef } = useVideoPlayer(src, { detached: true })
  const cutsRef = React.useRef(cuts)
  React.useEffect(() => {
    cutsRef.current = cuts
  })

  React.useEffect(() => {
    const v = videoRef.current
    if (!v || !src || run === 0) return
    let cancelled = false
    const go = async () => {
      setState('checking')
      const r = await checkSync(v, cutsRef.current, fps, 12, () => cancelled)
      if (cancelled) return
      setResult(r)
      setState('done')
    }
    if (v.readyState >= 1) void go()
    else v.addEventListener('loadedmetadata', () => void go(), { once: true })
    return () => {
      cancelled = true
    }
  }, [videoRef, src, fps, run])

  const late = (n: number) => (n === 0 ? 'in sync' : `${Math.abs(n)} frame${Math.abs(n) === 1 ? '' : 's'} ${n > 0 ? 'late' : 'early'}`)
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-text-tertiary">
      {state === 'checking' ? (
        <span className="inline-flex items-center gap-1.5">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Measuring in this browser…
        </span>
      ) : (
        <button type="button" onClick={() => setRun((n) => n + 1)} disabled={cuts.length < 3} className="text-accent hover:underline disabled:text-text-tertiary">
          {state === 'done' ? 'Measure again in this browser' : 'Measure in this browser'}
        </button>
      )}
      {state === 'done' && result && (
        <span>
          {result.frames === null
            ? `Couldn't tell here (${result.agreed} of ${result.checked} cuts agreed).`
            : `This browser shows the picture ${late(result.frames)} (${result.agreed} of ${result.checked} cuts agreed).`}
        </span>
      )}
      {state === 'done' && result?.frames !== null && result?.frames !== undefined && canEdit && (
        <button type="button" onClick={() => onUse(result.frames!)} className="rounded bg-accent px-2 py-0.5 font-medium text-white hover:bg-accent/90">
          Use {result.frames}
        </button>
      )}
      <video ref={videoRef} muted playsInline preload="auto" className="hidden" aria-hidden />
    </div>
  )
}
