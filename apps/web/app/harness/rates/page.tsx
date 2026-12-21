'use client'

/**
 * The Review player at each frame rate, for the browser tests (fork): the
 * real VideoPlayer, a frame-numbered clip per rate (e2e/players/fixtures/
 * rate-clips), the version's rate in its file details and the timecode answer
 * from the test (it answers the API). Buttons switch to another version at
 * another rate, as the version menu does. Off unless the app was built with
 * NEXT_PUBLIC_PLAYER_HARNESS=1, so it never ships live.
 */
import * as React from 'react'
import { notFound } from 'next/navigation'
import { ReviewProvider } from '@/components/review/review-provider'
import { VideoPlayer } from '@/components/review/video-player'
import { useReviewStore } from '@/stores/review-store'
import type { Asset, AssetVersion } from '@/types'

/** Each clip: its folder and the rate its file says (as the server stores
 *  it: the stream's own fraction as a number). */
const CLIPS: Record<string, { dir: string; fps: number }> = {
  '23.976': { dir: 'r23976', fps: 24000 / 1001 },
  '24': { dir: 'r24', fps: 24 },
  '25': { dir: 'r25', fps: 25 },
  '29.97': { dir: 'r2997', fps: 30000 / 1001 },
  '30': { dir: 'r30', fps: 30 },
  '59.94': { dir: 'r5994', fps: 60000 / 1001 },
  '60': { dir: 'r60', fps: 60 },
}

export default function RatesHarness() {
  if (process.env.NEXT_PUBLIC_PLAYER_HARNESS !== '1') notFound()
  return <Harness />
}

function Harness() {
  const [rate, setRate] = React.useState<string | null>(null)
  // The rate to open on, from ?rate= (read after mount: no window on the server).
  React.useEffect(() => {
    const t = setTimeout(() => setRate(new URLSearchParams(window.location.search).get('rate') ?? '24'), 0)
    return () => clearTimeout(t)
  }, [])
  // The version on screen, as the review page sets it, before the player
  // mounts, so it opens knowing its own rate and its place.
  const [shown, setShown] = React.useState<string | null>(null)
  React.useEffect(() => {
    if (!rate) return
    const clip = CLIPS[rate]
    const s = useReviewStore.getState()
    s.setCurrentAsset({ id: 'h', name: `rate-${rate}`, asset_type: 'video' } as unknown as Asset)
    s.setCurrentVersion({ id: `v-${clip.dir}`, version_number: 1, processing_status: 'ready', files: [{ fps: clip.fps }] } as unknown as AssetVersion)
    const t = setTimeout(() => setShown(rate), 0)
    return () => clearTimeout(t)
  }, [rate])
  React.useEffect(() => {
    ;(window as unknown as { __seekTo?: (t: number) => void }).__seekTo = (t: number) => useReviewStore.getState().seekTo(t, true)
  }, [])

  const clip = shown ? CLIPS[shown] : null
  return (
    <div className="min-h-screen bg-bg-primary p-6 text-text-primary">
      <div className="mb-3 flex gap-2">
        {Object.keys(CLIPS).map((r) => (
          <button
            key={r}
            type="button"
            data-testid={`rate-${r}`}
            aria-pressed={shown === r}
            onClick={() => setRate(r)}
            className="rounded border border-border px-2 py-1 text-xs aria-pressed:bg-bg-hover"
          >
            {r}
          </button>
        ))}
      </div>
      {clip && (
        <ReviewProvider assetId="h">
          <div data-testid="rate-player" data-rate={shown} className="h-[420px] max-w-3xl">
            <VideoPlayer
              assetId="h"
              initialStreamUrl={`${window.location.origin}/harness/rate-clips/${clip.dir}/frames.m3u8`}
              rememberPlace
            />
          </div>
        </ReviewProvider>
      )}
    </div>
  )
}
