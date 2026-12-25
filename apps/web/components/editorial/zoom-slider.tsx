'use client'

/**
 * A zoom slider with notches (fork): drag to zoom live; it settles on a
 * notch when let go near one. The Cut list timeline and the change map.
 */
import * as React from 'react'

export function ZoomSlider({
  value,
  max,
  onChange,
  label,
}: {
  value: number
  /** Notches at 0, 1, … max. */
  max: number
  onChange: (v: number) => void
  label: string
}) {
  const snap = (v: number) => (Math.abs(v - Math.round(v)) < 0.12 ? Math.round(v) : v)
  return (
    <div className="relative flex w-28 items-center max-sm:w-20" title="Zoom (+ / −) · Reset (0)">
      <div className="pointer-events-none absolute inset-x-[6px] top-1/2 flex -translate-y-1/2 justify-between">
        {Array.from({ length: max + 1 }, (_, i) => (
          <span key={i} className="h-2 w-px bg-white/30" />
        ))}
      </div>
      <input
        type="range"
        data-timeline-zoom=""
        onKeyDown={e => {
          // The snap zone would swallow native 0.01 keyboard steps at a notch.
          if (e.metaKey || e.ctrlKey || e.altKey) return
          const dir = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1
            : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0
          if (!dir) return
          e.preventDefault()
          onChange(Math.max(0, Math.min(max, dir > 0 ? Math.floor(value) + 1 : Math.ceil(value) - 1)))
        }}
        min={0}
        max={max}
        step={0.01}
        value={value}
        aria-label={label}
        onChange={(e) => onChange(snap(Number(e.target.value)))}
        className="relative w-full accent-[var(--accent)]"
      />
    </div>
  )
}
