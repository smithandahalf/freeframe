'use client'

import * as React from 'react'

type Range = { t_in: number; t_out: number }

// Render all entries with a single path, even for a feature with thousands of shots.
export function overviewPath(ranges: Range[], duration: number) {
  const x = (t: number) => Math.round(Math.min(1, Math.max(0, t / duration)) * 2000)
  let path = ''
  for (const row of ranges) {
    if (row.t_out < 0 || row.t_in > duration) continue
    const left = x(row.t_in)
    path += 'M' + left + ' 5h' + Math.max(2, x(row.t_out) - left)
  }
  return path
}

export function FilmOverview({ duration, span, start, time, ranges, tc, pan, follow }: {
  duration: number; span: number; start: number; time: number; ranges: Range[]
  tc: (seconds: number) => string; pan: (seconds: number) => void; follow: () => void
}) {
  const path = React.useMemo(() => overviewPath(ranges, duration), [ranges, duration])
  const width = 100 * span / duration
  const progress = start / (duration - span)
  return (
    <div className="ff-zoom-track ff-film-overview relative isolate mx-1 rounded bg-white/5"
      title="Drag to pan the timeline · double-click to return to the playhead">
      <svg className="pointer-events-none absolute inset-0 h-full w-full" viewBox="0 0 2000 10" preserveAspectRatio="none" aria-hidden="true">
        <path d={path} stroke="currentColor" strokeWidth="4" className="text-white/35" />
      </svg>
      <span className="pointer-events-none absolute inset-y-0 w-px bg-white" style={{ left: Math.min(100, time / duration * 100) + '%' }} />
      <input type="range" data-timeline-zoom="" aria-label="Pan timeline" min={0} max={duration - span}
        value={start} step="any" aria-valuetext={tc(start) + ' – ' + tc(start + span)}
        style={{ '--window-width': width + '%' } as React.CSSProperties}
        className="absolute inset-0 m-0 h-full w-full cursor-grab appearance-none bg-transparent active:cursor-grabbing"
        onChange={e => pan(e.currentTarget.valueAsNumber)}
        onDoubleClick={follow}
        onKeyDown={e => {
          if (e.ctrlKey || e.metaKey || e.altKey) return
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault()
            pan(start + (e.key === 'ArrowLeft' ? -1 : 1) * span * (e.shiftKey ? 1 : 0.1))
          }
        }} />
      {width < 1 && <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 w-px bg-accent" style={{ left: progress * 100 + '%' }} />}
    </div>
  )
}
