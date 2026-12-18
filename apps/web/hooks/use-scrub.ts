'use client'

/**
 * Scrubbing a player's bar (fork): the first piece of the one player every
 * tool shares. Press to go there, drag to scrub, let go. One rule for every
 * bar: playing before the press, it plays on from where you let go; paused,
 * it stays paused there.
 */
import * as React from 'react'

export function useScrub({
  video,
  timeAt,
  seek,
  onHover,
}: {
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
  const frac = (e: React.PointerEvent<Element>) => {
    const r = e.currentTarget.getBoundingClientRect()
    return Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)))
  }
  const end = () => {
    if (!state.current.on) return
    state.current.on = false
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
        state.current = { on: true, wasPlaying: !!v && !v.paused }
        v?.pause()
        onHover?.(null)
        seek(timeAt(frac(e)))
      },
      onPointerMove: (e: React.PointerEvent<Element>) => {
        const p = frac(e)
        if (state.current.on && e.buttons) seek(timeAt(p))
        else onHover?.({ t: timeAt(p), pct: p * 100 })
      },
      onPointerUp: end,
      onPointerCancel: end,
      onPointerLeave: () => onHover?.(null),
    },
  }
}
