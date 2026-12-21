'use client'

/**
 * ↑ / ↓ through a review panel (fork), on its own for the WebKit and Chrome
 * tests in CI: the review page's video hook on the 23.976 test clip (each
 * frame shows its number), a cue list stepped by the same hook the Cues,
 * VFX and Transcript panels use, and the page's key decision. Off unless the
 * app was built with NEXT_PUBLIC_PLAYER_HARNESS=1, so it never ships live.
 */
import * as React from 'react'
import { notFound } from 'next/navigation'
import { useVideoPlayer } from '@/hooks/use-video-player'
import { PanelNavProvider, ROW_CLASS, rowProps, usePanelNav, type PanelNav } from '@/components/review/panel-nav'
import { reviewArrow, type ReviewTab } from '@/lib/review-keys'
import type { NavItem } from '@/lib/panel-nav'
import { cn } from '@/lib/utils'
import { useReviewStore } from '@/stores/review-store'

const FPS = 24000 / 1001
const at = (frame: number) => frame / FPS

// Overlaps, identical starts and a hidden cue, in no particular order.
const CUES = [
  { id: 'c5', in: 160, out: 196 },
  { id: 'c1', in: 24, out: 72 },
  { id: 'c2', in: 96, out: 144 },
  { id: 'c3', in: 96, out: 120 },
  { id: 'hidden', in: 130, out: 140, hidden: true },
  { id: 'c6', in: 180, out: 190 },
  // Three short shots, four frames each, back to back.
  { id: 's1', in: 200, out: 204 },
  { id: 's2', in: 204, out: 208 },
  { id: 's3', in: 208, out: 212 },
]

export default function PanelsHarness() {
  if (process.env.NEXT_PUBLIC_PLAYER_HARNESS !== '1') notFound()
  return <Harness />
}

function Harness() {
  const { videoRef, seek } = useVideoPlayer('/harness/frames.m3u8')
  // A scrub: the player's own seek, as the progress bar does.
  React.useEffect(() => {
    ;(window as unknown as { __scrub?: (t: number) => void }).__scrub = seek
  }, [seek])
  const [tab, setTab] = React.useState<ReviewTab>('cues')
  const [files, setFiles] = React.useState(0)
  const slot = React.useRef<PanelNav | null>(null)
  const register = React.useCallback((nav: PanelNav | null) => {
    slot.current = nav
  }, [])
  const media = React.useCallback(() => document.querySelector<HTMLVideoElement>('[data-testid="video"]'), [])
  React.useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const act = reviewArrow(e, { tab, compare: false })
      if (!act) return
      e.preventDefault()
      if (act.kind === 'panel') slot.current?.step(act.dir)
      else setFiles((n) => n + act.dir)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [tab])
  return (
    <div className="min-h-screen bg-bg-primary p-6 text-text-primary">
      <div data-testid="panels" className="max-w-xl">
        <video ref={videoRef} tabIndex={0} muted playsInline className="w-full" data-testid="video" />
      </div>
      <p data-testid="files">{files}</p>
      <div className="flex gap-2">
        {(['comments', 'cues'] as const).map((t) => (
          <button key={t} type="button" data-testid={`tab-${t}`} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
        <input data-testid="search" placeholder="Search" className="border border-border px-2" />
      </div>
      <PanelNavProvider register={register} media={media}>{tab === 'cues' && <Cues />}</PanelNavProvider>
    </div>
  )
}

function Cues() {
  const listRef = React.useRef<HTMLUListElement>(null)
  const items = React.useMemo<NavItem[]>(
    () =>
      CUES.filter((c) => !c.hidden).map((c) => ({ key: c.id, start: at(c.in), end: at(c.out), seek: at(c.in) + 0.5 / FPS })),
    [],
  )
  const { navKey, selected, mark } = usePanelNav({ items, frame: 1 / FPS, listRef })
  return (
    <ul ref={listRef} data-testid="cues" className="h-24 overflow-y-auto">
      {CUES.filter((c) => !c.hidden).map((c) => (
        <li key={c.id} data-nav-key={c.id} data-on={navKey === c.id ? '1' : undefined}>
          {/* The viewer's shared row (fork): lit edge to edge, one at a time. */}
          <button
            type="button"
            data-testid={`row-${c.id}`}
            {...rowProps(selected === c.id)}
            className={cn(ROW_CLASS, 'block w-full rounded-lg px-2 py-3 text-left text-text-secondary')}
            onClick={() => {
              const t = at(c.in) + 0.5 / FPS
              mark(c.id, t)
              useReviewStore.getState().seekTo(t)
            }}
          >
            {c.id}
          </button>
        </li>
      ))}
    </ul>
  )
}
