'use client'

import * as React from 'react'
import { isSideways, useNoBackSwipe } from '@/lib/no-back-swipe'

/** Pan the visible span only. The persistent player also hosts the inline
 * shot view, so listen on its stable container across bar replacements. */
export function useBarPan(key: string, duration: number, span: number, automatic: number, position?: number, zoom?: (direction: number)=>void) {
  useNoBackSwipe()
  const root = React.useRef<HTMLDivElement>(null)
  const [pan, setPan] = React.useState<number | null>(null)
  // Trackpads can emit multiple scroll events per display frame.
  const frame = React.useRef<number | null>(null)
  const pending = React.useRef<number | null>(null)
  const cancel = React.useCallback(() => {
    if (frame.current !== null) cancelAnimationFrame(frame.current)
    frame.current = null
    pending.current = null
  }, [])
  const follow = React.useCallback(() => { cancel(); setPan(null) }, [cancel])
  React.useLayoutEffect(() => { follow(); return cancel }, [cancel, follow, key, span, duration])
  // Keep a zoom anchor independent of manual pan. Follow the playhead again
  // as soon as it leaves this window. No timers or per-frame rerender loop.
  const [anchor,setAnchor] = React.useState<{key:string; span:number; start:number} | null>(null)
  const pivot = React.useRef<{key:string; time:number; fraction:number; at:number} | null>(null)
  const last = React.useRef({key,span,duration})
  const zoomRef = React.useRef(zoom)
  const previousPosition = React.useRef(position)
  const place = React.useCallback((time:number, fraction = .5) => {
    const start = Math.max(0,Math.min(duration-span,time-fraction*span))
    setAnchor({key,span,start})
    follow()
  },[duration,span,key,follow])
  React.useLayoutEffect(()=>{
    zoomRef.current = zoom
    const prev = last.current
    last.current = {key,span,duration}
    if (prev.key !== key || duration !== prev.duration || span >= duration) {
      pivot.current = null
      if (anchor) setAnchor(null)
    } else if (prev.span !== span && span > 0) {
      const point = pivot.current
      pivot.current = null
      if (point?.key === key && performance.now()-point.at < 300) place(point.time, point.fraction)
      else if (position != null) place(position)
    } else if (anchor && position != null && (position < anchor.start || position >= anchor.start + span) && pan == null && position !== previousPosition.current) {
      setAnchor(null)
    }
    // Do not reuse a cursor position after hitting a zoom limit.
    if (prev.span === span) pivot.current = null
    previousPosition.current = position
  })
  const origin = anchor?.key === key && anchor.span === span ? anchor.start : automatic
  const aim = (time:number, fraction=.5) => {
    pivot.current = {key,time,fraction,at:performance.now()}
    place(time,fraction)
  }
  const current = React.useRef({ duration, span, automatic:origin, pan, key })
  React.useLayoutEffect(() => { current.current = { duration, span, automatic:origin, pan, key } })
  React.useEffect(() => {
    const el = root.current
    if (!el) return
    let lastZoom = -Infinity
    const wheel = (e: WheelEvent) => {
      if (e.defaultPrevented) return
      const bar = e.target instanceof Element && e.target.closest<HTMLElement>(
        '.ff-edit-bar, .ff-zoom-track, [data-testid="preview-scrub"], [data-review-timeline]'
      )
      if (!bar || (bar.closest('[data-inline-shot]') && !el.hasAttribute('data-inline-shot'))) return
      if (e.ctrlKey || e.metaKey) {
        const change = zoomRef.current
        if (!change || !e.deltaY) return
        e.preventDefault()
        if (performance.now()-lastZoom < 90) return
        lastZoom = performance.now()
        const box = bar.getBoundingClientRect()
        if (!box.width) return
        const fraction = Math.max(0,Math.min(1,(e.clientX-box.left)/box.width))
        const c = current.current
        pivot.current = { key:c.key, at:performance.now(), time:(c.pan ?? c.automatic) + fraction*c.span, fraction }
        change(e.deltaY < 0 ? 1 : -1)
        return
      }
      if (!isSideways(e)) return
      // Consume the gesture even at either edge or at whole-film zoom.
      e.preventDefault()
      const { duration, span, automatic } = current.current
      if (span <= 0 || span >= duration || !bar.clientWidth) return
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? bar.clientWidth : 1
      const dt = (e.shiftKey && e.deltaY ? e.deltaY : e.deltaX) * unit * span / bar.clientWidth
      const from = pending.current ?? current.current.pan ?? automatic
      const to = Math.max(0, Math.min(duration - span, from + dt))
      if (to === from) return
      pending.current = to
      if (frame.current !== null) return
      frame.current = requestAnimationFrame(() => {
        frame.current = null
        const next = pending.current
        pending.current = null
        if (next === null) return
        current.current.pan = next
        setPan(next)
      })
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [])
  const panTo = (start: number) => {
    cancel()
    setPan(Math.max(0, Math.min(duration - span, start)))
  }
  return { root, follow, panTo, aim, panned: pan !== null, start: pan ?? origin }
}
