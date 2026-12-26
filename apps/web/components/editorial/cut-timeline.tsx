'use client'

/**
 * The Cut list's timeline (fork): a tall bar with every shot as a block,
 * named where there's room, the picked one lit, dissolves drawn across their
 * cuts and fades from or to black as ramps. Zoom with − / + or ⌘-scroll or a
 * pinch (at the pointer), scroll sideways to move along, or drag the strip
 * under it. Click or drag to go there (playing carries on); double-click a
 * shot to go to its first frame. It follows the playhead as it plays. A row
 * double-clicked in a list (`focus`) zooms to fit and is lit.
 */
import { useWorkspacePref } from '@/hooks/use-workspace-pref'
import { TimelineRuler, ReelMarks, type ReelMarker } from './timeline-ruler'
import * as React from 'react'
import { cn } from '@/lib/utils'
import { isSideways, useNoBackSwipe } from '@/lib/no-back-swipe'
import { ZoomSlider } from '@/components/editorial/zoom-slider'

export type TimelineFx = { dissolves: [number, number][]; fades: [number, number, 'in' | 'out'][] }

/** Zoom: 2 to the power z, from 1× (z 0) to 4096× for Cut List; whole numbers are
 *  the slider's notches, and it zooms smoothly between them. */
const factor = (z: number) => Math.pow(2, z)

export function CutTimeline({
  cuts,
  names, reels,
  picked,
  fps = 24, tc,
  fitPicked = false,
  onPick,
  onSeek,
  time,
  duration,
  fx,
  controls,
  focus,
  lit,
  hot,
}: {
  /** Where each cut is, seconds into the video. */
  cuts: number[]
  names: string[]
  reels?: ReelMarker[]
  picked: number | null
  fps?: number
  tc?: (seconds: number) => string
  fitPicked?: boolean
  /** A shot double-clicked: go to its first frame. */
  onPick: (i: number) => void
  /** Clicked or dragged: go to this second (playing carries on). */
  onSeek: (t: number) => void
  time: () => number
  duration: () => number
  /** Dissolves and fades, in seconds. */
  fx?: TimelineFx
  /** Filled with zoom controls, for the tool's keys (= − 0). */
  controls?: React.MutableRefObject<{ zoom: (dir: 1 | -1) => void; whole: () => void } | null>
  /** A stretch to zoom to and light (fork), seconds; `key` changes for each
   *  double-click, so the same row zooms again. */
  focus?: { a: number; b: number; key: number } | null
  /** The row picked in a list (fork), seconds: lit softly. */
  lit?: [number, number] | null
  /** Shots to draw in a bold colour (fork): those with opticals. */
  hot?: boolean[]
}) {
  const ZMAX = fitPicked ? 12 : 8
  const [manual, saveZoom] = useWorkspacePref<number>('opticals:zoom', 0, 8)
  const [fittedLevel, setFittedLevel] = React.useState(0)
  const [zi, setZi] = fitPicked ? [fittedLevel, setFittedLevel] as const : [manual, saveZoom] as const
  useNoBackSwipe()
  const [start, setStart] = React.useState(0)
  const [now, setNow] = React.useState(0)
  const [dur, setDur] = React.useState(0)
  const barRef = React.useRef<HTMLDivElement>(null)
  const drag = React.useRef(false)
  const [scrubbing, setScrubbing] = React.useState(false)
  const pinch = React.useRef<{ pts: Map<number, number>; d0: number | null }>({ pts: new Map(), d0: null })
  const view = React.useRef({ zi, start, dur })
  React.useEffect(() => {
    view.current = { zi, start, dur }
  })

  const end = dur || (cuts.length ? cuts[cuts.length - 1] + 4 : 1)
  const len = end / factor(zi)
  const clampStart = (s: number, l = len) => Math.max(0, Math.min(Math.max(0, end - l), s))
  const v0 = zi < 0.001 ? 0 : clampStart(start)

  // Scrolled by hand (fork): the view stays where it was put until the
  // playhead next jumps (a row picked, a click) or starts playing.
  const held = React.useRef(false)

  // The playhead, every frame; a zoomed view turns the page as it passes,
  // only when the playhead moves: paused, the view goes wherever it's scrolled.
  React.useEffect(() => {
    let raf = 0
    let last: number | null = null
    let still = true
    const tick = () => {
      const t = time()
      const d = duration()
      setNow(t)
      if (d && Math.abs(d - view.current.dur) > 0.01) setDur(d)
      const step = last === null ? 0 : Math.abs(t - last)
      last = t
      const moving = step > 1e-4
      if (moving && (step > 0.5 || still)) held.current = false
      still = !moving
      const { zi: z, start: s, dur: dd } = view.current
      if (z > 0.001 && !drag.current && moving && !held.current) {
        const e = dd || d || 1
        const l = e / factor(z)
        if (t < s || t > s + l) setStart(Math.max(0, Math.min(Math.max(0, e - l), t - l * 0.1)))
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [time, duration])

  // A shot picked in the list comes into view (adjusted while rendering).
  const [seenPicked, setSeenPicked] = React.useState(picked)
  if (picked !== seenPicked) {
    setSeenPicked(picked)
    if (!fitPicked && picked !== null && zi > 0.001) {
      const a = cuts[picked] ?? 0
      const b = cuts[picked + 1] ?? end
      if (a < v0 || b > v0 + len) setStart(clampStart((a + b) / 2 - len / 2))
    }
  }

  // Keep the pointer's time mapping stable throughout a drag. Manual zoom
  // survives until a different shot becomes current.
  const aFit = picked === null ? undefined : cuts[picked]
  const bFit = picked === null ? undefined : cuts[picked + 1] ?? end
  const fitKey = fitPicked && aFit !== undefined && bFit !== undefined && bFit > aFit
    ? JSON.stringify([picked, aFit, bFit, end]) : null
  const fitted = React.useRef<string | null>(null)
  React.useLayoutEffect(() => {
    if (scrubbing || fitted.current === fitKey) return
    fitted.current = fitKey
    if (!fitKey || aFit === undefined || bFit === undefined) return
    const z = Math.max(0, Math.min(ZMAX, Math.log2(end / (2 * (bFit - aFit)))))
    const span = end / factor(z)
    setZi(z)
    setStart(Math.max(0, Math.min(end - span, (aFit + bFit - span) / 2)))
  }, [scrubbing, fitKey, aFit, bFit, end, ZMAX])

  // A row picked in a list (fork) comes into view when zoomed.
  const litKey = lit ? `${lit[0]}-${lit[1]}` : null
  const [seenLit, setSeenLit] = React.useState(litKey)
  if (litKey !== seenLit) {
    setSeenLit(litKey)
    if (lit && zi > 0.001 && (lit[0] < v0 || lit[1] > v0 + len)) setStart(clampStart((lit[0] + lit[1]) / 2 - len / 2))
  }

  // A row double-clicked in the list (fork): zoom so it fills about half the
  // bar, centred (adjusted while rendering).
  const [seenFocus, setSeenFocus] = React.useState(focus?.key ?? null)
  if ((focus?.key ?? null) !== seenFocus) {
    setSeenFocus(focus?.key ?? null)
    if (focus) {
      const span = Math.max(1 / fps, focus.b - focus.a)
      const z = Math.max(0, Math.min(ZMAX, Math.log2(end / (span * 2))))
      const l2 = end / factor(z)
      setZi(z)
      setStart(Math.max(0, Math.min(Math.max(0, end - l2), (focus.a + focus.b) / 2 - l2 / 2)))
    }
  }

  const tAt = (clientX: number) => {
    const r = barRef.current?.getBoundingClientRect()
    if (!r) return 0
    return v0 + Math.max(0, Math.min(1, (clientX - r.left) / r.width)) * len
  }
  const zoomAt = (clientX: number, dir: 1 | -1) => {
    const next = Math.max(0, Math.min(ZMAX, dir > 0 ? Math.floor(zi + 1e-6) + 1 : Math.ceil(zi - 1e-6) - 1))
    if (next === zi) return
    const tp = tAt(clientX)
    const l2 = end / factor(next)
    held.current = true
    setZi(next)
    setStart(Math.max(0, Math.min(Math.max(0, end - l2), tp - (tp - v0) * (l2 / len))))
  }
  const zoomButton = (dir: 1 | -1) => {
    const next = Math.max(0, Math.min(ZMAX, dir > 0 ? Math.floor(zi + 1e-6) + 1 : Math.ceil(zi - 1e-6) - 1))
    const l2 = end / factor(next)
    setZi(next)
    setStart(Math.max(0, Math.min(Math.max(0, end - l2), now - l2 / 2)))
  }

  React.useEffect(() => {
    if (!controls) return
    controls.current = { zoom: (d) => zoomButton(d), whole: () => { setZi(0); setStart(0) } }
  })

  // ⌘-scroll zooms, sideways scroll moves along: a listener that can stop
  // the page scrolling (React's wheel can't).
  const wheel = React.useRef<(e: WheelEvent) => void>(() => {})
  React.useEffect(() => {
    wheel.current = (e: WheelEvent) => {
      if (e.metaKey || e.ctrlKey) {
        e.preventDefault()
        if (Math.abs(e.deltaY) > 2) zoomAt(e.clientX, e.deltaY < 0 ? 1 : -1)
        return
      }
      const side = e.shiftKey && e.deltaY ? e.deltaY : e.deltaX
      if (isSideways(e)) {
        // Never "back" a page (Mac swipe), zoomed or not.
        e.preventDefault()
        if (zi < 0.001) return
        const w = barRef.current?.getBoundingClientRect().width || 1
        held.current = true
        setStart(previous => clampStart(clampStart(previous) + side * (len / w)))
      }
    }
  })
  React.useEffect(() => {
    const el = barRef.current
    if (!el) return
    const on = (e: WheelEvent) => wheel.current(e)
    el.addEventListener('wheel', on, { passive: false })
    return () => el.removeEventListener('wheel', on)
  }, [])

  const pct = (t: number) => ((t - v0) / len) * 100
  const inView = (a: number, b: number) => b >= v0 && a <= v0 + len
  const shots = cuts.map((a, i) => ({ i, a, b: cuts[i + 1] ?? end })).filter((s) => inView(s.a, s.b))

  return (
    <div className="ff-cut-strip mt-2 rounded-xl border border-border bg-bg-secondary px-2 pb-2 pt-1.5 select-none">
      <div className="mb-1 flex flex-wrap items-center gap-2 text-[11px] text-text-tertiary">
        <span className="font-medium text-text-secondary">Timeline</span>
        <span className="ff-cut-help truncate">Double-click for first frame · ⌘-scroll to zoom</span>
        {fx && (fx.dissolves.length > 0 || fx.fades.length > 0) && (
          <span className="inline-flex items-center gap-2">
            <span className="inline-flex items-center gap-1"><span className="h-2 w-3 rounded-sm bg-sky-400/60" /> dissolve</span>
            <span className="inline-flex items-center gap-1"><span className="h-2 w-3 rounded-sm bg-gradient-to-r from-black to-transparent ring-1 ring-white/20" /> fade</span>
          </span>
        )}
        <span className="flex-1" />
        <div className="inline-flex items-center rounded-md border border-border p-0.5">
          <button type="button" onClick={() => { setZi(0); setStart(0) }} className={cn('rounded px-2 py-0.5', zi < 0.001 ? 'bg-bg-hover text-text-primary' : 'hover:text-text-primary')}>
            Whole cut
          </button>
          <button type="button" aria-label="Zoom out" disabled={zi < 0.001} onClick={() => zoomButton(-1)} className="rounded px-1.5 py-0.5 hover:text-text-primary disabled:opacity-40">−</button>
          <span className={cn('min-w-[2.5rem] text-center font-mono', zi > 0.001 && 'text-text-primary')}>{factor(zi) < 10 ? factor(zi).toFixed(factor(zi) % 1 ? 1 : 0) : Math.round(factor(zi))}×</span>
          <button type="button" aria-label="Zoom in" disabled={zi >= ZMAX - 0.001} onClick={() => zoomButton(1)} className="rounded px-1.5 py-0.5 hover:text-text-primary disabled:opacity-40">+</button>
        </div>
        <ZoomSlider
          value={zi}
          max={ZMAX}
          label="Zoom the timeline"
          onChange={(z) => {
            // Zoom around the playhead (or the middle of the view).
            const l2 = end / factor(z)
            const c = now >= v0 && now <= v0 + len ? now : v0 + len / 2
            setZi(z)
            setStart(Math.max(0, Math.min(Math.max(0, end - l2), c - l2 / 2)))
          }}
        />
      </div>
      {zi > 0.001 && tc && <TimelineRuler fit={whole=>{
        const a = lit?.[0] ?? aFit, b = lit?.[1] ?? bFit
        if (whole || a == null || b == null || b <= a) { setZi(0); setStart(0); return }
        const z = Math.max(0,Math.min(ZMAX, Math.log2(end / (2 * (b - a)))))
        const size = end / factor(z)
        setZi(z)
        setStart(Math.max(0, Math.min(end-size, (a+b-size)/2)))
      }} start={v0} span={len} fps={fps} tc={tc} />}
      <div
        data-fit-shot={fitPicked ? picked : undefined}
        data-zoom={factor(zi)}
        ref={barRef}
        className="relative h-16 cursor-pointer touch-none overflow-hidden rounded-md bg-black/40"
        onPointerDown={(e) => {
          if (e.pointerType === 'touch') {
            pinch.current.pts.set(e.pointerId, e.clientX)
            if (pinch.current.pts.size === 2) {
              const [x1, x2] = [...pinch.current.pts.values()]
              pinch.current.d0 = Math.abs(x1 - x2)
              drag.current = false
              return
            }
          }
          e.currentTarget.setPointerCapture(e.pointerId)
          if (fitPicked) setScrubbing(true)
          drag.current = true
          onSeek(tAt(e.clientX))
        }}
        onPointerMove={(e) => {
          if (pinch.current.pts.has(e.pointerId)) pinch.current.pts.set(e.pointerId, e.clientX)
          if (pinch.current.pts.size >= 2 && pinch.current.d0) {
            const [x1, x2] = [...pinch.current.pts.values()]
            const d = Math.abs(x1 - x2)
            if (d / pinch.current.d0 > 1.3 || d / pinch.current.d0 < 0.77) {
              zoomAt((x1 + x2) / 2, d > pinch.current.d0 ? 1 : -1)
              pinch.current.d0 = d
            }
            return
          }
          if (drag.current && e.buttons) onSeek(tAt(e.clientX))
        }}
        onPointerUp={(e) => {
          pinch.current.pts.delete(e.pointerId)
          if (!pinch.current.pts.size) setScrubbing(false)
          if (pinch.current.pts.size < 2) pinch.current.d0 = null
          drag.current = false
        }}
        onPointerCancel={(e) => {
          pinch.current.pts.delete(e.pointerId)
          if (!pinch.current.pts.size) setScrubbing(false)
          drag.current = false
        }}
        onDoubleClick={(e) => {
          const t = tAt(e.clientX)
          let i = -1
          for (let k = 0; k < cuts.length && cuts[k] <= t; k++) i = k
          if (i >= 0) onPick(i)
        }}
      >
        <ReelMarks reels={reels} start={v0} span={len}/>
        {shots.map(({ i, a, b }) => (
          <div
            key={i}
            data-current-cut={i === picked ? i : undefined}
            className={cn(
              'pointer-events-none absolute inset-y-0 overflow-hidden border-l border-black/60 px-1 pt-1 text-[10px] leading-tight',
              i === picked
                ? 'bg-amber-400/50 text-white shadow-[inset_0_3px_0_#fcd34d]'
                : hot?.[i]
                  ? i % 2 ? 'bg-violet-500/50 text-violet-50' : 'bg-violet-500/40 text-violet-50'
                  : i % 2 ? 'bg-white/[0.09] text-text-secondary' : 'bg-white/[0.05] text-text-secondary',
            )}
            style={{ left: `${pct(a)}%`, width: `${Math.max(0.05, pct(b) - pct(a))}%` }}
          >
            <span className={cn('block truncate', i === picked && 'font-semibold')}>{names[i] || ''}</span>
            <span className={cn('block truncate', i === picked ? 'mt-1 font-medium text-amber-100' : hot?.[i] ? 'text-violet-200/80' : 'text-text-tertiary')}>
              {i === picked ? 'Cut ' + (i + 1) + ' · ' + (b - a).toFixed(2) + 's' : i + 1}
            </span>
          </div>
        ))}
        {/* Dissolves across their cuts, fades from or to black. */}
        {fx?.dissolves.filter(([a, b]) => inView(a, b)).map(([a, b], k) => (
          <svg
            key={`d${k}`}
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            className="pointer-events-none absolute bottom-0 h-1/2"
            style={{ left: `${pct(a)}%`, width: `${Math.max(0.3, pct(b) - pct(a))}%` }}
          >
            <rect width={100} height={100} fill="rgba(56,189,248,0.35)" />
            <path d="M0 0L100 100M0 100L100 0" stroke="rgb(125,211,252)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
          </svg>
        ))}
        {fx?.fades.filter(([a, b]) => inView(a, b)).map(([a, b, kind], k) => (
          <svg
            key={`f${k}`}
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            className="pointer-events-none absolute inset-y-0"
            style={{ left: `${pct(a)}%`, width: `${Math.max(0.3, pct(b) - pct(a))}%` }}
          >
            <polygon points={kind === 'in' ? '0,0 100,0 0,100' : '0,0 100,0 100,100'} fill="rgba(0,0,0,0.65)" />
            <path d={kind === 'in' ? 'M0 100L100 0' : 'M0 0L100 100'} stroke="rgba(255,255,255,0.6)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
          </svg>
        ))}
        {lit && inView(lit[0], lit[1]) && (
          <div
            className="pointer-events-none absolute inset-y-0 bg-white/[0.14] ring-1 ring-inset ring-white/50"
            style={{ left: `${pct(lit[0])}%`, width: `${Math.max(0.3, pct(lit[1]) - pct(lit[0]))}%` }}
          />
        )}
        {focus && inView(focus.a, focus.b) && (
          <div
            className="pointer-events-none absolute inset-y-0 rounded-sm ring-2 ring-inset ring-accent"
            style={{ left: `${pct(focus.a)}%`, width: `${Math.max(0.3, pct(focus.b) - pct(focus.a))}%`, backgroundColor: 'color-mix(in srgb, var(--accent) 22%, transparent)' }}
          />
        )}
        {now >= v0 && now <= v0 + len && (
          <div className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 bg-white shadow-[0_0_4px_rgba(0,0,0,0.8)]" style={{ left: `${pct(now)}%` }} />
        )}
      </div>
      {/* Where the zoomed view is in the whole cut: drag to move along. */}
      {zi > 0.001 && (
        <div
          className="relative mt-1.5 h-2 cursor-pointer touch-none rounded-full bg-white/5"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId)
            const r = e.currentTarget.getBoundingClientRect()
            held.current = true
            setStart(clampStart(((e.clientX - r.left) / r.width) * end - len / 2))
          }}
          onPointerMove={(e) => {
            if (!e.buttons) return
            const r = e.currentTarget.getBoundingClientRect()
            setStart(clampStart(((e.clientX - r.left) / r.width) * end - len / 2))
          }}
        >
          <div className="pointer-events-none absolute inset-y-0 rounded-full bg-white/30" style={{ left: `${(v0 / end) * 100}%`, width: `${Math.max(1, (len / end) * 100)}%` }} />
          <div className="pointer-events-none absolute inset-y-0 w-px bg-white" style={{ left: `${(now / end) * 100}%` }} />
        </div>
      )}
    </div>
  )
}
