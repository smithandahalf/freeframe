'use client'

import * as React from 'react'

// Align to real picture frames, even when the nominal timecode base is rounded.
export function rulerTicks(start: number, span: number, fps: number, width: number) {
  if (![start, span, fps, width].every(Number.isFinite) || span <= 0 || fps <= 0 || width < 80) return []
  const frames = span * fps
  const base = Math.max(1, Math.round(fps))
  const seconds = [1,2,5,10,15,30,60,120,300,600,900,1800,3600]
  const min = frames * 106 / width
  const major = [...[1,2,4,5,10,15,20,30,60].filter(v => v < base), ...seconds.map(n => n * base)]
    .find(n => n >= min) ?? Math.ceil(min)
  const step = [1,2,4,5,10,base,major/10,major/5,major/2,major]
    .filter(n => Number.isInteger(n) && n >= frames * 6 / width && major % n === 0)
    .sort((a,b) => a-b)[0] ?? major
  const first = Math.ceil(start * fps / step) * step
  const result = []
  for (let i = 0; i < 1000; i++) {
    const frame = first + i * step
    const x = (frame - start * fps) * width / frames
    if (x > width) break
    result.push({frame, x, major: frame % major === 0})
  }
  return result
}

export function TimelineRuler({ start, span, fps, tc }: {
  start: number; span: number; fps: number; tc: (seconds: number) => string
}) {
  const ref = React.useRef<HTMLDivElement>(null)
  const [width, setWidth] = React.useState(0)
  React.useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => setWidth(el.clientWidth)
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    measure()
    return () => observer.disconnect()
  }, [])
  return <div ref={ref} aria-hidden="true" className="ff-frame-ruler">
    {rulerTicks(start, span, fps, width).map(t =>
      <i key={t.frame} style={{left: t.x}} data-major={t.major || undefined}>
        {t.major && t.x + 94 <= width ? <span>{tc((t.frame + 0.01) / fps)}</span> : null}
      </i>
    )}
  </div>
}
