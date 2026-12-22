'use client'

/**
 * Frame-accurate playback (fork, #386), on its own for the WebKit and Chrome
 * tests in CI: the players' own video hook (useVideoPlayer, the same one
 * Review, Cut List, Opticals, ADR, Transcript, Continuity, Picture Changes,
 * Compare and Quick Look use) on frame-numbered ladders at every rate, each
 * frame showing its own number. Off unless the app was built with
 * NEXT_PUBLIC_PLAYER_HARNESS=1, so it never ships live.
 *
 *   ?rate=24|23976|25|2997|30|5994|60   which ladder
 *   &start=<frame>                       open there (a restored playhead)
 *   &panes=2                             two players, as Compare has
 *   &steady=1                            the quick look's options
 *   &mark=1                              an editorial tools' player instead
 *                                        (MarkPlayer: steps, In/Out, the
 *                                        Universal Playhead), `window.__mp`
 *   &look=<first>-<last>                 a quick look of those frames, alone
 *
 * `window.__pb[i]` drives pane i: seek, play, pause, setQuality, setPlaybackRate,
 * setVolume, and section(a, b, fps): a double-clicked row in the Cut List,
 * Opticals or Picture tabs (lib/play-section); `window.__pbState[i]` is its state. `window.__pbMount(false)`
 * closes the players and `(true)` opens them again.
 */
import * as React from 'react'
import { notFound } from 'next/navigation'
import { ShotPreview } from '@/components/editorial/shot-preview'
import { useVideoPlayer } from '@/hooks/use-video-player'
import { MarkPlayer, type MarkPlayerHandle } from '@/components/editorial/mark-player'
import { useReviewStore } from '@/stores/review-store'
import { playheadKey, rememberedSeconds } from '@/lib/playhead'
import { playSection } from '@/lib/play-section'
import { frameReports } from '@/lib/video-frames'

const RATES: Record<string, [number, number]> = {
  '23976': [24000, 1001],
  '24': [24, 1],
  '25': [25, 1],
  '2997': [30000, 1001],
  '30': [30, 1],
  '5994': [60000, 1001],
  '60': [60, 1],
}

export default function PlaybackHarness() {
  if (process.env.NEXT_PUBLIC_PLAYER_HARNESS !== '1') notFound()
  return <Harness />
}

type Cfg = { rate: string; start: number | null; panes: number; steady: boolean; mark: boolean; look: [number, number] | null }

function Harness() {
  const [cfg, setCfg] = React.useState<Cfg | null>(null)
  const [mounted, setMounted] = React.useState(true)
  React.useEffect(() => {
    const t = setTimeout(() => {
      const q = new URLSearchParams(window.location.search)
      const start = q.get('start')
      setCfg({
        rate: q.get('rate') ?? '24',
        start: start === null ? null : Number(start),
        panes: Number(q.get('panes') ?? '1'),
        steady: q.get('steady') === '1',
        mark: q.get('mark') === '1',
        look: q.get('look') ? (q.get('look')!.split('-').map(Number) as [number, number]) : null,
      })
    }, 0)
    ;(window as unknown as { __pbMount?: (on: boolean) => void }).__pbMount = setMounted
    return () => clearTimeout(t)
  }, [])
  if (!cfg || !mounted) return <div data-testid="closed" />
  if (cfg.mark) return <MarkPane cfg={cfg} />
  if (cfg.look) {
    const [num, den] = RATES[cfg.rate] ?? RATES['24']
    const [a, z] = cfg.look
    return (
      <ShotPreview
        assetId=""
        versionId={undefined}
        src={`/harness/ladder/r${cfg.rate}/master.m3u8`}
        fps={num / den}
        shot={{ key: `${a}`, title: 'Shot', start: ((a + 0.5) * den) / num, end: ((z + 1) * den) / num, frames: z + 1 - a }}
        onClose={() => {}}
      />
    )
  }
  return (
    <div className="flex flex-col gap-4 p-6">
      {Array.from({ length: cfg.panes }, (_, i) => (
        <Pane key={i} index={i} cfg={cfg} />
      ))}
    </div>
  )
}

function Pane({ index, cfg }: { index: number; cfg: Cfg }) {
  const [num, den] = RATES[cfg.rate] ?? RATES['24']
  const src = `/harness/ladder/r${cfg.rate}/master.m3u8`
  const startAt = React.useCallback(
    () => (cfg.start === null ? null : ((cfg.start + 0.5) * den) / num),
    [cfg.start, num, den],
  )
  const p = useVideoPlayer(src, { detached: cfg.panes > 1 || cfg.steady, steady: cfg.steady, startAt, fps: num / den })
  const { videoRef, seek, play, pause, setQuality, setPlaybackRate, setVolume } = p
  React.useEffect(() => {
    const w = window as unknown as { __pb?: unknown[] }
    const section = (a: number, b: number, fps: number) => playSection(videoRef.current, (t) => seek(t), a, b, fps)
    ;(w.__pb ??= [])[index] = { seek, play, pause, setQuality, setPlaybackRate, setVolume, section, frames: () => (videoRef.current ? frameReports(videoRef.current) : null) }
  }, [index, seek, play, pause, setQuality, setPlaybackRate, setVolume, videoRef])
  React.useEffect(() => {
    const w = window as unknown as { __pbState?: unknown[] }
    ;(w.__pbState ??= [])[index] = {
      qualityLevels: p.qualityLevels,
      currentQuality: p.currentQuality,
      selectedQuality: p.selectedQuality,
      isPlaying: p.isPlaying,
      currentTime: p.currentTime,
      playbackRate: p.playbackRate,
      volume: p.volume,
      error: p.error,
    }
    ;(window as unknown as { __playhead?: () => number }).__playhead = () => useReviewStore.getState().playheadTime
  })
  return (
    <video
      ref={videoRef}
      data-testid={`video-${index}`}
      muted
      playsInline
      preload="metadata"
      style={{ width: 384, height: 64, background: '#000' }}
    />
  )
}

/** The editorial tools' player on the ladder, its marks and its remembered place. */
function MarkPane({ cfg }: { cfg: Cfg }) {
  const [num, den] = RATES[cfg.rate] ?? RATES['24']
  const ref = React.useRef<MarkPlayerHandle | null>(null)
  const [marks, setMarks] = React.useState<{ in: number | null; out: number | null }>({ in: null, out: null })
  React.useEffect(() => {
    const w = window as unknown as Record<string, unknown>
    w.__mp = ref.current
    w.__marks = marks
    w.__remembered = () => rememberedSeconds(playheadKey('pbh', `r${cfg.rate}`))
  })
  return (
    <div className="max-w-xl p-6">
      <MarkPlayer
        ref={ref}
        remember
        restore={false}
        assetId="pbh"
        versionId={`r${cfg.rate}`}
        src={`/harness/ladder/r${cfg.rate}/master.m3u8`}
        fps={num / den}
        tc={(t) => t.toFixed(4)}
        marks={marks}
        onMarks={setMarks}
        ranges={[]}
        picked={null}
        onPick={() => {}}
      />
    </div>
  )
}
