'use client'

/**
 * The cut with In and Out marks (fork), as in an NLE: play or scrub, press
 * I and O (or the buttons) to mark a stretch, or drag along the bar with
 * Shift held to mark it in one go. The ADR list's lines show on the bar;
 * click one to go to it.
 */
import { setDiagnosticsFps } from '@/lib/playback-diagnostics'
import { displayedFrame } from '@/lib/displayed-frame'
import * as React from 'react'
import { ChevronLeft, ChevronRight, Info, Loader2, Pause, Play, X, ZoomIn, ZoomOut } from 'lucide-react'
import { usePlayheadMemory } from '@/hooks/use-playhead-memory'
import { playheadKey, rememberedSeconds } from '@/lib/playhead'
import { streamPath, useAssetStream, useStreamRecovery } from '@/hooks/use-asset-stream'
import { useVideoPlayer } from '@/hooks/use-video-player'
import { HoverFrame } from '@/components/editorial/hover-frame'
import { cn } from '@/lib/utils'
import { useClipInfo } from '@/lib/clip-info'
import { usePictureRate } from '@/lib/vfx'

export type Marks = { in: number | null; out: number | null }

export interface MarkPlayerHandle {
  seek: (t: number, play?: boolean) => void
  toggle: () => void
  time: () => number
  /** The video's length, seconds (0 until known). */
  duration: () => number
  video: () => HTMLVideoElement | null
  step: (frames: number) => void
  markIn: () => void
  markOut: () => void
}

export const MarkPlayer = React.forwardRef<
  MarkPlayerHandle,
  {
    assetId: string
    versionId: string | undefined
    fps: number
    /** Seconds → the video's own timecode. */
    tc: (t: number) => string
    marks: Marks
    onMarks: (m: Marks) => void
    /** The list's lines, drawn on the bar. */
    ranges: { id: string; t_in: number; t_out: number; label: string }[]
    picked: string | null
    onPick: (id: string) => void
    /** Shown beside the marks when both are set (Add line). */
    action?: React.ReactNode
    /** Without In and Out (fork): just play, scrub and step (picture sync). */
    noMarks?: boolean
    /** Ranges as thin lines at their start (fork): cut points. */
    ticks?: boolean
    /** A taller picture (fork). */
    tall?: boolean
    /** The picture's height limit, as Tailwind classes, over `tall` (fork). */
    maxHeight?: string
    /** The picture's height set by hand (fork, lib/stage-height), px. */
    stageHeight?: number | null
    /** More about the frame on screen, under its timecode (fork): its clip and source timecode. */
    info?: (t: number) => React.ReactNode
    /** Zoom buttons for the bar (fork): it shows a stretch around the playhead. */
    zoomable?: boolean
    /** A stream to play instead of the asset's (fork): a tracker link's. */
    src?: string | null
    /** Where it is now, as it plays or is moved (fork). */
    onTime?: (t: number) => void
    /** Keep the film's place in the universal playhead (fork). Default: on
     *  for the cut's own video, off for a clip shown by its own address. */
    remember?: boolean
    /** False when the page is about to put it somewhere itself. */
    restore?: boolean
  }
>(function MarkPlayer({ assetId, versionId, fps: fpsGiven, tc, marks, onMarks, ranges, picked, onPick, action, noMarks = false, ticks = false, tall = false, maxHeight, stageHeight, info, zoomable = false, src: given, onTime, remember, restore = true }, ref) {
  const own = useAssetStream(given === undefined ? streamPath(assetId, versionId) : null)
  const src = given !== undefined ? given : own.url
  // The cut's own video at its exact rate (fork): 23.976 where the AAF says
  // "24"; a clip shown in its place at the rate given.
  const fps = usePictureRate(assetId, given === undefined ? versionId : null, fpsGiven)
>(function MarkPlayer({ assetId, versionId, fps, tc, marks, onMarks, ranges, picked, onPick, action, noMarks = false, ticks = false, tall = false, maxHeight, stageHeight, info, zoomable = false, src: given, onTime, remember, restore = true }, ref) {
  const own = useAssetStream(given === undefined ? streamPath(assetId, versionId) : null)
  const src = given !== undefined ? given : own.url
  // Where you are in the film, shared with the other tools and Review (fork):
  // the cut's own video only, not a clip shown in its place.
  const placeKey = (remember ?? given === undefined) ? playheadKey(assetId, versionId) : null
  const startAt = React.useCallback(() => (restore ? rememberedSeconds(placeKey) : null), [restore, placeKey])
  const player = useVideoPlayer(src, { detached: true, startAt, fps: fps || 24 })
  const { videoRef } = player
  useStreamRecovery(own, videoRef, player.error)
  usePlayheadMemory(videoRef, placeKey, fps || 24, src, restore)
  // Preview builds only: the rate the playback diagnostics count frames at.
  React.useEffect(() => {
    setDiagnosticsFps(videoRef.current, fps || 24)
  })
  const [now, setNow] = React.useState(0)
  const [dur, setDur] = React.useState(0)
  const [paused, setPaused] = React.useState(true)
  const [hover, setHover] = React.useState<{ t: number; pct: number } | null>(null)
  const drag = React.useRef<{ from: number; marking: boolean; wasPlaying: boolean } | null>(null)
  const latestOnTime = React.useRef(onTime)
  React.useEffect(() => {
    latestOnTime.current = onTime
  })
  const f1 = 1 / (fps || 24)
  const [showInfo, toggleInfo] = useClipInfo()
  // The bar's zoom (fork): 1 is the whole cut; above it the bar shows a
  // window that long, paged to hold the playhead.
  const [zoom, setZoom] = React.useState(1)
  const viewLen = dur / zoom
  const viewStart = zoom > 1 && viewLen > 0 ? Math.min(Math.max(0, dur - viewLen), Math.floor(now / viewLen) * viewLen) : 0

  React.useEffect(() => {
    const v = videoRef.current
    if (!v) return
    const tick = () => {
      setNow(v.currentTime)
      latestOnTime.current?.(v.currentTime)
    }
    const meta = () => setDur(Number.isFinite(v.duration) ? v.duration : 0)
    const play = () => setPaused(false)
    const pause = () => setPaused(true)
    v.addEventListener('timeupdate', tick)
    v.addEventListener('seeked', tick)
    v.addEventListener('loadedmetadata', meta)
    v.addEventListener('durationchange', meta)
    v.addEventListener('play', play)
    v.addEventListener('pause', pause)
    return () => {
      v.removeEventListener('timeupdate', tick)
      v.removeEventListener('seeked', tick)
      v.removeEventListener('loadedmetadata', meta)
      v.removeEventListener('durationchange', meta)
      v.removeEventListener('play', play)
      v.removeEventListener('pause', pause)
    }
  }, [videoRef, src])

  const seek = (t: number, play = false) => {
    const v = videoRef.current
    if (!v) return
    const to = Math.max(0, Math.min(dur || t, t))
    // The same time again, paused or already on its way there (a
    // double-click's two clicks, fork): nothing to do. Playing, the time has
    // moved on, so it's a real seek back.
    if (!(Math.abs(v.currentTime - to) < 1e-9 && (v.paused || v.seeking))) v.currentTime = to
    setNow(v.currentTime)
    if (play) void v.play().catch(() => {})
  }
  const toggle = () => {
    const v = videoRef.current
    if (!v) return
    if (v.paused) void v.play().catch(() => {})
    else v.pause()
  }
  // Marks sit on frame boundaries, like an NLE, around the frame on screen
  // (lib/displayed-frame): In at its start, so the range starts with it;
  // Out at its end (the next frame's start), so the range ends with it. The
  // marked stretch is [In, Out). They used to round the element's time to
  // the nearest boundary: on a frame's middle (where every seek and step
  // lands) In then went to the next frame's start, a frame late, and after a
  // pause the time could be in another frame than the picture.
  // A stretch dragged on the bar: the frame boundaries nearest the ends.
  const onBoundary = (t: number) => Math.max(0, Math.round(t / f1) * f1)
  const shownFrame = () => {
    const v = videoRef.current
    return v ? displayedFrame(v, fps || 24) : Math.floor(now / f1 + 1e-6)
  }
  const markIn = () => {
    const t = shownFrame() * f1
    onMarks({ in: t, out: marks.out !== null && marks.out > t ? marks.out : null })
  }
  const markOut = () => {
    const t = (shownFrame() + 1) * f1
    onMarks({ in: marks.in !== null && marks.in < t ? marks.in : null, out: t })
  }
  const step = (frames: number) => {
    const v = videoRef.current
    if (!v) return
    // From the frame on screen (lib/displayed-frame), not the element's time:
    // after a pause they can differ, and a step then skipped or repeated one.
    v.pause()
    seek((displayedFrame(v, fps || 24) + frames) * f1 + f1 / 2)
  }
  React.useImperativeHandle(ref, () => ({ seek, toggle, time: () => videoRef.current?.currentTime ?? 0, duration: () => {
    const d = videoRef.current?.duration
    return d && Number.isFinite(d) ? d : 0
  }, video: () => videoRef.current, step, markIn, markOut }))

  const at = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    const p = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width))
    return { p, t: viewStart + p * viewLen }
  }
  const pct = (t: number) => (viewLen ? ((t - viewStart) / viewLen) * 100 : 0)
  const inView = (a: number, b: number) => b >= viewStart && a <= viewStart + viewLen
  const btn = 'inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs font-medium text-text-secondary hover:bg-white/10 hover:text-text-primary disabled:opacity-40'
  const both = marks.in !== null && marks.out !== null

  return (
    <div className="overflow-hidden rounded-xl border border-border bg-black">
      <div
        data-stage=""
        className={cn('relative aspect-video w-full bg-black', maxHeight ?? (tall ? 'max-h-[56vh]' : 'max-h-[46vh]'))}
        style={stageHeight ? { maxHeight: stageHeight, height: stageHeight } : undefined}
      >
        <video ref={videoRef} playsInline onClick={toggle} className="h-full w-full cursor-pointer object-contain" />
        {(!src || player.isLoading) && (
          <Loader2 className="absolute left-1/2 top-1/2 h-6 w-6 -translate-x-1/2 -translate-y-1/2 animate-spin text-white/60" />
        )}
        <div className="pointer-events-none absolute left-3 top-3 flex flex-col items-start gap-1">
          <span className="rounded bg-black/65 px-2 py-0.5 font-mono text-[13px] text-white">{tc(now)}</span>
          {showInfo && info?.(now)}
        </div>
      </div>
      <div
        className="relative h-3 cursor-pointer touch-none select-none bg-white/10 before:absolute before:-inset-y-2 before:inset-x-0 before:content-['']"
        title="Click to go there · drag to scrub · Shift-drag to mark In to Out"
        onPointerMove={(e) => {
          const { p, t } = at(e)
          const d = drag.current
          if (d && e.buttons) {
            if (d.marking) onMarks({ in: onBoundary(Math.min(d.from, t)), out: onBoundary(Math.max(d.from, t)) })
            seek(t)
            setHover(null)
          } else setHover({ t, pct: p * 100 })
        }}
        onPointerLeave={() => setHover(null)}
        onPointerDown={(e) => {
          e.preventDefault()
          e.currentTarget.setPointerCapture(e.pointerId)
          const { t } = at(e)
          // Playing carries on from where you let go (fork); paused stays paused.
          const v = videoRef.current
          drag.current = { from: t, marking: e.shiftKey && !noMarks, wasPlaying: !!v && !v.paused }
          v?.pause()
          seek(t)
        }}
        onPointerUp={() => {
          if (drag.current?.wasPlaying) void videoRef.current?.play().catch(() => {})
          drag.current = null
        }}
        onPointerCancel={() => {
          drag.current = null
        }}
      >
        <HoverFrame src={src} time={hover?.t ?? null} pct={hover?.pct ?? 0} label={hover ? tc(hover.t) : undefined} />
        {/* Clipped to the bar, so a zoomed bar hides what's outside it. */}
        <div className="pointer-events-none absolute -inset-y-1 inset-x-0 overflow-hidden">
        {/* The picked cut's stretch (fork): with ticks, from its cut to the next. */}
        {ticks && (() => {
          const r = ranges.find((x) => x.id === picked)
          if (!r || r.t_out <= r.t_in || !inView(r.t_in, r.t_out)) return null
          return (
            <div
              className="pointer-events-none absolute inset-y-1 bg-amber-300/30 ring-1 ring-inset ring-amber-300/60"
              style={{ left: `${pct(r.t_in)}%`, width: `${Math.max(0.2, pct(r.t_out) - pct(r.t_in))}%` }}
            />
          )
        })()}
        {/* The list's lines */}
        {ranges.filter((r) => inView(r.t_in, r.t_out)).map((r) => (
          <button
            key={r.id}
            type="button"
            title={r.label}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => onPick(r.id)}
            className={cn(
              'pointer-events-auto',
              ticks
                ? 'absolute inset-y-0.5 w-[2px] -translate-x-1/2'
                : 'absolute inset-y-1 min-w-[3px] rounded-[1px]',
              picked === r.id ? 'bg-amber-300' : ticks ? 'bg-amber-300/60 hover:bg-amber-300' : 'bg-amber-300/45 hover:bg-amber-300/70',
            )}
            style={ticks ? { left: `${pct(r.t_in)}%` } : { left: `${pct(r.t_in)}%`, width: `${Math.max(0.2, pct(r.t_out) - pct(r.t_in))}%` }}
          />
        ))}
        {/* The marked stretch */}
        {marks.in !== null && (
          <div
            className="pointer-events-none absolute inset-y-1 bg-accent/45"
            style={{ left: `${pct(marks.in)}%`, width: `${Math.max(0, pct(marks.out ?? now) - pct(marks.in))}%` }}
          />
        )}
        {marks.in !== null && <div className="pointer-events-none absolute inset-y-0 w-0.5 bg-accent" style={{ left: `${pct(marks.in)}%` }} />}
        {marks.out !== null && <div className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-full bg-accent" style={{ left: `${pct(marks.out)}%` }} />}
        <div className="pointer-events-none absolute inset-y-0 w-px bg-white" style={{ left: `${pct(now)}%` }} />
        </div>
      </div>
      {/* Where the zoomed bar is in the whole cut. */}
      {zoom > 1 && dur > 0 && (
        <div className="relative h-1 bg-white/5">
          <div className="absolute inset-y-0 rounded-full bg-white/30" style={{ left: `${(viewStart / dur) * 100}%`, width: `${(viewLen / dur) * 100}%` }} />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-1 bg-bg-secondary px-2 py-1.5">
        <button type="button" className={btn} onClick={() => step(-1)} title="Back a frame (←)">
          <ChevronLeft className="h-4 w-4" />
        </button>
        <button type="button" className={btn} onClick={toggle} title="Play / pause (Space)">
          {paused ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
        </button>
        <button type="button" className={btn} onClick={() => step(1)} title="Forward a frame (→)">
          <ChevronRight className="h-4 w-4" />
        </button>
        {!noMarks && (
        <>
        <span className="mx-1 h-5 w-px bg-border" />
        <button type="button" className={cn(btn, marks.in !== null && 'text-accent')} onClick={markIn} title="Mark In here (I)">
          In <kbd className="rounded bg-white/10 px-1 font-mono text-[10px]">I</kbd>
        </button>
        <button type="button" className={cn(btn, marks.out !== null && 'text-accent')} onClick={markOut} title="Mark Out here (O)">
          Out <kbd className="rounded bg-white/10 px-1 font-mono text-[10px]">O</kbd>
        </button>
        <span className="font-mono text-xs text-text-secondary">
          {marks.in !== null ? tc(marks.in) : '--:--:--:--'} → {marks.out !== null ? tc(marks.out) : '--:--:--:--'}
          {both && <span className="ml-2 text-text-tertiary">{(marks.out! - marks.in!).toFixed(1)}s</span>}
        </span>
        {(marks.in !== null || marks.out !== null) && (
          <button type="button" className={btn} onClick={() => onMarks({ in: null, out: null })} title="Clear the marks">
            <X className="h-3.5 w-3.5" />
          </button>
        )}
        </>
        )}
        {zoomable && (
          <>
            <span className="mx-1 h-5 w-px bg-border" />
            <button type="button" className={btn} onClick={() => setZoom((z) => Math.max(1, z / 2))} disabled={zoom <= 1} title="Zoom the bar out" aria-label="Zoom the bar out">
              <ZoomOut className="h-4 w-4" />
            </button>
            <button type="button" className={cn(btn, 'min-w-[2.5rem] justify-center font-mono')} onClick={() => setZoom(1)} title="The whole cut">
              {zoom}×
            </button>
            <button type="button" className={btn} onClick={() => setZoom((z) => Math.min(128, z * 2))} disabled={zoom >= 128} title="Zoom the bar in, around the playhead" aria-label="Zoom the bar in">
              <ZoomIn className="h-4 w-4" />
            </button>
          </>
        )}
        {info && (
          <button type="button" className={cn(btn, showInfo && 'text-accent')} onClick={toggleInfo} aria-pressed={showInfo} title="Show the clip and its source timecode on the picture">
            <Info className="h-4 w-4" /> Clip info
          </button>
        )}
        <span className="flex-1" />
        {action}
      </div>
    </div>
  )
})
