'use client'

/**
 * The cut with In and Out marks (fork), as in an NLE: play or scrub, press
 * I and O (or the buttons) to mark a stretch, or drag along the bar with
 * Shift held to mark it in one go. The ADR list's lines show on the bar;
 * click one to go to it.
 */
import * as React from 'react'
import useSWR from 'swr'
import { ChevronLeft, ChevronRight, Loader2, Pause, Play, X } from 'lucide-react'
import { api } from '@/lib/api'
import { API_URL } from '@/lib/auth-transport'
import { useVideoPlayer } from '@/hooks/use-video-player'
import { HoverFrame } from '@/components/editorial/hover-frame'
import { cn } from '@/lib/utils'

export type Marks = { in: number | null; out: number | null }

export interface MarkPlayerHandle {
  seek: (t: number, play?: boolean) => void
  toggle: () => void
  time: () => number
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
    /** More about the frame on screen, under its timecode (fork): its clip and source timecode. */
    info?: (t: number) => React.ReactNode
  }
>(function MarkPlayer({ assetId, versionId, fps, tc, marks, onMarks, ranges, picked, onPick, action, noMarks = false, ticks = false, tall = false, maxHeight, info }, ref) {
  const path = versionId ? `/assets/${assetId}/stream?version_id=${versionId}` : `/assets/${assetId}/stream`
  const { data } = useSWR<{ url: string }>(path, (k: string) => api.get<{ url: string }>(k), { revalidateOnFocus: false })
  const src = data?.url ? (data.url.startsWith('/') ? `${API_URL}${data.url}` : data.url) : null
  const player = useVideoPlayer(src, { detached: true })
  const { videoRef } = player
  const [now, setNow] = React.useState(0)
  const [dur, setDur] = React.useState(0)
  const [paused, setPaused] = React.useState(true)
  const [hover, setHover] = React.useState<{ t: number; pct: number } | null>(null)
  const drag = React.useRef<{ from: number; marking: boolean } | null>(null)
  const f1 = 1 / (fps || 24)

  React.useEffect(() => {
    const v = videoRef.current
    if (!v) return
    const tick = () => setNow(v.currentTime)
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
    v.currentTime = Math.max(0, Math.min(dur || t, t))
    setNow(v.currentTime)
    if (play) void v.play().catch(() => {})
  }
  const toggle = () => {
    const v = videoRef.current
    if (!v) return
    if (v.paused) void v.play().catch(() => {})
    else v.pause()
  }
  // Marks sit on frame starts, like an NLE.
  const onFrame = (t: number) => Math.max(0, Math.round(t / f1) * f1)
  const markIn = () => {
    const t = onFrame(videoRef.current?.currentTime ?? now)
    onMarks({ in: t, out: marks.out !== null && marks.out > t ? marks.out : null })
  }
  const markOut = () => {
    const t = onFrame(videoRef.current?.currentTime ?? now)
    onMarks({ in: marks.in !== null && marks.in < t ? marks.in : null, out: t })
  }
  const step = (frames: number) => {
    const v = videoRef.current
    if (!v) return
    v.pause()
    // The frame on screen is the one the time is in (fork): rounding took a
    // time half a frame in to the next frame, and a step skipped one.
    const shown = Math.floor(v.currentTime / f1 + 1e-6) * f1
    seek(shown + frames * f1 + f1 / 2)
  }
  React.useImperativeHandle(ref, () => ({ seek, toggle, time: () => videoRef.current?.currentTime ?? 0, step, markIn, markOut }))

  const at = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    const p = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width))
    return { p, t: p * dur }
  }
  const pct = (t: number) => (dur ? (t / dur) * 100 : 0)
  const btn = 'inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs font-medium text-text-secondary hover:bg-white/10 hover:text-text-primary disabled:opacity-40'
  const both = marks.in !== null && marks.out !== null

  return (
    <div className="overflow-hidden rounded-xl border border-border bg-black">
      <div className={cn('relative aspect-video w-full bg-black', maxHeight ?? (tall ? 'max-h-[56vh]' : 'max-h-[46vh]'))}>
        <video ref={videoRef} playsInline onClick={toggle} className="h-full w-full cursor-pointer object-contain" />
        {(!src || player.isLoading) && (
          <Loader2 className="absolute left-1/2 top-1/2 h-6 w-6 -translate-x-1/2 -translate-y-1/2 animate-spin text-white/60" />
        )}
        <div className="pointer-events-none absolute left-3 top-3 flex flex-col items-start gap-1">
          <span className="rounded bg-black/65 px-2 py-0.5 font-mono text-[13px] text-white">{tc(now)}</span>
          {info?.(now)}
        </div>
      </div>
      <div
        className="relative h-3 cursor-pointer touch-none select-none bg-white/10 before:absolute before:-inset-y-2 before:inset-x-0 before:content-['']"
        title="Click to go there · drag to scrub · Shift-drag to mark In to Out"
        onPointerMove={(e) => {
          const { p, t } = at(e)
          const d = drag.current
          if (d && e.buttons) {
            if (d.marking) onMarks({ in: onFrame(Math.min(d.from, t)), out: onFrame(Math.max(d.from, t)) })
            seek(t)
            setHover(null)
          } else setHover({ t, pct: p * 100 })
        }}
        onPointerLeave={() => setHover(null)}
        onPointerDown={(e) => {
          e.preventDefault()
          e.currentTarget.setPointerCapture(e.pointerId)
          const { t } = at(e)
          drag.current = { from: t, marking: e.shiftKey && !noMarks }
          videoRef.current?.pause()
          seek(t)
        }}
        onPointerUp={() => {
          drag.current = null
        }}
        onPointerCancel={() => {
          drag.current = null
        }}
      >
        <HoverFrame src={src} time={hover?.t ?? null} pct={hover?.pct ?? 0} label={hover ? tc(hover.t) : undefined} />
        {/* The list's lines */}
        {ranges.map((r) => (
          <button
            key={r.id}
            type="button"
            title={r.label}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => onPick(r.id)}
            className={cn(
              ticks
                ? 'absolute -inset-y-0.5 w-[2px] -translate-x-1/2'
                : 'absolute inset-y-0 min-w-[3px] rounded-[1px]',
              picked === r.id ? 'bg-amber-300' : ticks ? 'bg-amber-300/60 hover:bg-amber-300' : 'bg-amber-300/45 hover:bg-amber-300/70',
            )}
            style={ticks ? { left: `${pct(r.t_in)}%` } : { left: `${pct(r.t_in)}%`, width: `${Math.max(0.2, pct(r.t_out) - pct(r.t_in))}%` }}
          />
        ))}
        {/* The marked stretch */}
        {marks.in !== null && (
          <div
            className="pointer-events-none absolute inset-y-0 bg-accent/45"
            style={{ left: `${pct(marks.in)}%`, width: `${Math.max(0, pct(marks.out ?? now) - pct(marks.in))}%` }}
          />
        )}
        {marks.in !== null && <div className="pointer-events-none absolute -inset-y-1 w-0.5 bg-accent" style={{ left: `${pct(marks.in)}%` }} />}
        {marks.out !== null && <div className="pointer-events-none absolute -inset-y-1 w-0.5 -translate-x-full bg-accent" style={{ left: `${pct(marks.out)}%` }} />}
        <div className="pointer-events-none absolute -inset-y-1 w-px bg-white" style={{ left: `${pct(now)}%` }} />
      </div>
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
        <span className="flex-1" />
        {action}
      </div>
    </div>
  )
})
