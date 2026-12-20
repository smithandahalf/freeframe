'use client'

/**
 * Scrubbing a player's bar (fork): the first piece of the one player every
 * tool shares. Press to go there, drag to scrub, let go. One rule for every
 * bar: playing before the press, it plays on from where you let go; paused,
 * it stays paused there.
 */
import * as React from 'react'
import { previewDrag } from '@/lib/quick-look-seek'

export function useScrub({
  video,
  timeAt,
  seek,
  onHover,
  previewKey,
}: {
  /** Quick Look only. Drop any queued seek when switching previews. */
  previewKey?: string
  /** The video the bar drives. */
  video: () => HTMLVideoElement | null
  /** The second under the pointer, from where it is across the bar (0..1). */
  timeAt: (p: number) => number
  /** Go there (the tool's own seek: frame snapping, covers and the like). */
  seek: (t: number) => void
  /** The second under a pointer that isn't pressing, for a hover frame (null: gone). */
  onHover?: (h: { t: number; pct: number } | null) => void
}) {
  const state = React.useRef<{ on: boolean; wasPlaying: boolean }>({ on: false, wasPlaying: false })
  const drag = React.useRef<ReturnType<typeof previewDrag> | null>(null)
  React.useEffect(() => {
    if (previewKey === undefined) return
    return () => {
      drag.current?.finish(false)
      drag.current = null
      state.current.on = false
    }
  }, [previewKey])
  const move = (t: number) => {
    if (drag.current) drag.current.move(t)
    else seek(t)
  }
  const frac = (e: React.PointerEvent<Element>) => {
    const r = e.currentTarget.getBoundingClientRect()
    return Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)))
  }
  const end = () => {
    if (!state.current.on) return
    state.current.on = false
    drag.current?.finish(true)
    drag.current = null
    if (state.current.wasPlaying) void video()?.play().catch(() => {})
  }
  return {
    /** Whether a press is under way. */
    scrubbing: () => state.current.on,
    handlers: {
      onPointerDown: (e: React.PointerEvent<Element>) => {
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
        const v = video()
        if (previewKey !== undefined) {
          if (!v || state.current.on) return
          drag.current = previewDrag(v, seek)
        }
        state.current = { on: true, wasPlaying: !!v && !v.paused }
        v?.pause()
        onHover?.(null)
        move(timeAt(frac(e)))
      },
      onPointerMove: (e: React.PointerEvent<Element>) => {
        const p = frac(e)
        if (state.current.on && e.buttons) move(timeAt(p))
        else onHover?.({ t: timeAt(p), pct: p * 100 })
      },
      onPointerUp: (e?: React.PointerEvent<Element>) => {
        // A fast release can land beyond the last pointermove.
        if (e && drag.current) move(timeAt(frac(e)))
        end()
      },
      onPointerCancel: end,
      ...(previewKey !== undefined ? { onLostPointerCapture: end } : {}),
      onPointerLeave: () => onHover?.(null),
    },
  }
}
