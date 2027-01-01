'use client'

import * as React from 'react'
import { useBarPan } from './use-bar-pan'
import { ZoomSlider } from './zoom-slider'

/** Keep pointer coordinates stable during scrubbing. Zoom and pan never seek. */
export function useTimelineWindow(key: string, length: number, position: number, level: number, zoom?: (dir:number)=>void) {
  const span = length / 2 ** level
  const page = span > 0 ? Math.floor(position / span) * span : 0
  const automatic = Math.max(0, Math.min(length - span, page))
  const pan = useBarPan(key, length, span, automatic, position, zoom)
  const [lock, setLock] = React.useState<{key:string; start:number; span:number} | null>(null)
  const start = lock?.key === key && lock.span === span ? lock.start : pan.start
  const release = () => setLock(null)
  return { ...pan, start, span, release, capture: {
    onPointerDownCapture: () => { if (level > 0) setLock({key, start, span}) },
    onPointerUpCapture: release, onPointerCancelCapture: release,
  } }
}

export function TimelineZoom({level, max, change, label, follow}: {
  level: number; max: number; change: (v: number) => void; label: string; follow?: () => void
}) {
  const button = 'inline-flex h-7 min-w-7 items-center justify-center rounded text-text-secondary hover:bg-bg-hover disabled:opacity-30'
  return <div className="ff-playbar-zoom flex shrink-0 items-center gap-1 text-xs">
    {follow && <button type="button" className={button} onClick={follow} title="Follow playhead">Follow</button>}
    <button type="button" className={button} disabled={!level} onClick={() => change(Math.max(0,level-1))} aria-label="Zoom out">−</button>
    <ZoomSlider label={label} value={level} max={max} onChange={change}/>
    <button type="button" className={button} disabled={level >= max} onClick={() => change(Math.min(max,level+1))} aria-label="Zoom in">+</button>
    <button type="button" className={button + ' font-mono'} onClick={() => change(0)} title="Reset zoom (0)">{Number((2 ** level).toFixed(1))}×</button>
  </div>
}
