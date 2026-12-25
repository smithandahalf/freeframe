'use client'

import * as React from 'react'
import { isSideways, useNoBackSwipe } from '@/lib/no-back-swipe'

/** Pan the visible span only. The persistent player also hosts the inline
 * shot view, so listen on its stable container across bar replacements. */
export function useBarPan(key: string, duration: number, span: number, automatic: number) {
  useNoBackSwipe()
  const root = React.useRef<HTMLDivElement>(null)
  const [pan, setPan] = React.useState<number | null>(null)
  const follow = React.useCallback(() => setPan(null), [])
  React.useLayoutEffect(follow, [follow, key, span])
  const current = React.useRef({ duration, span, automatic })
  React.useLayoutEffect(() => { current.current = { duration, span, automatic } })
  React.useEffect(() => {
    const el = root.current
    if (!el) return
    const wheel = (e: WheelEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || !isSideways(e)) return
      const bar = e.target instanceof Element && e.target.closest<HTMLElement>(
        '.ff-edit-bar, .ff-zoom-track, [data-testid="preview-scrub"], [data-review-timeline]'
      )
      if (!bar || (bar.closest('[data-inline-shot]') && !el.hasAttribute('data-inline-shot'))) return
      // Consume the gesture even at either edge or at whole-film zoom.
      e.preventDefault()
      const { duration, span, automatic } = current.current
      if (span <= 0 || span >= duration || !bar.clientWidth) return
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? bar.clientWidth : 1
      const dt = (e.shiftKey && e.deltaY ? e.deltaY : e.deltaX) * unit * span / bar.clientWidth
      setPan(previous => {
        const from = previous ?? automatic
        const to = Math.max(0, Math.min(duration - span, from + dt))
        return to === from ? previous : to
      })
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [])
  const panTo = (start: number) => setPan(Math.max(0, Math.min(duration - span, start)))
  return { root, follow, panTo, panned: pan !== null, start: pan ?? automatic }
}
