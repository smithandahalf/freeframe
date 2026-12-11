'use client'

/**
 * The list view's sideways scrollbar (fork). The list's own scrollbar sits at
 * the foot of the list, often far below the screen, so it is hidden and this
 * one is pinned to the bottom of the window instead (the page itself never
 * scrolls sideways), showing only while the list
 * is scrolled sideways (or hovered there) and fading out after. Its thumb can
 * be dragged and its track clicked, like any scrollbar.
 */
import * as React from 'react'
import { cn } from '@/lib/utils'

/** Outside the component: React's rules forbid writing to an element read
 *  from a prop during render-time closures, and this is only ever an event. */
function scrollTo(el: HTMLElement, left: number) {
  el.scrollLeft = left
}

export function ListScrollbar({ target }: { target: React.RefObject<HTMLElement | null> }) {
  const [geo, setGeo] = React.useState({ view: 1, total: 1, left: 0, x: 0, w: 0 })
  const [active, setActive] = React.useState(false)
  const [hover, setHover] = React.useState(false)
  const hideTimer = React.useRef(0)
  const trackRef = React.useRef<HTMLDivElement>(null)

  React.useEffect(() => {
    const el = target.current
    if (!el) return
    const measure = () => {
      const r = el.getBoundingClientRect()
      setGeo({ view: el.clientWidth, total: el.scrollWidth, left: el.scrollLeft, x: r.left, w: r.width })
    }
    const onScroll = () => {
      measure()
      setActive(true)
      window.clearTimeout(hideTimer.current)
      hideTimer.current = window.setTimeout(() => setActive(false), 1200)
    }
    const first = requestAnimationFrame(measure)
    el.addEventListener('scroll', onScroll, { passive: true })
    // Where the list sits on screen moves with the window and the side panels.
    window.addEventListener('resize', measure)
    // Not every environment has ResizeObserver (tests, very old browsers).
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    ro?.observe(el)
    if (el.firstElementChild) ro?.observe(el.firstElementChild)
    return () => {
      cancelAnimationFrame(first)
      el.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', measure)
      ro?.disconnect()
      window.clearTimeout(hideTimer.current)
    }
  }, [target])

  if (geo.total <= geo.view + 1) return null
  const ratio = geo.view / geo.total
  const thumbPct = Math.max(ratio * 100, 8)
  const leftPct = (geo.left / (geo.total - geo.view)) * (100 - thumbPct)

  const scrollToClientX = (clientX: number, grabOffset: number) => {
    const el = target.current
    const track = trackRef.current
    if (!el || !track) return
    const r = track.getBoundingClientRect()
    const thumbPx = (thumbPct / 100) * r.width
    const x = Math.min(Math.max(clientX - r.left - grabOffset, 0), r.width - thumbPx)
    scrollTo(el, (x / Math.max(1, r.width - thumbPx)) * (geo.total - geo.view))
  }

  const onThumbDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault()
    e.stopPropagation()
    const thumb = e.currentTarget.getBoundingClientRect()
    const grab = e.clientX - thumb.left
    const move = (ev: PointerEvent) => scrollToClientX(ev.clientX, grab)
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }

  const shown = active || hover
  return (
    // Fixed to the bottom of the window, under the list's own width: the one
    // sideways scrollbar, wherever the list ends.
    <div
      className="pointer-events-none fixed bottom-2 z-30 hidden h-3 sm:block"
      style={{ left: geo.x, width: geo.w }}
      aria-hidden
    >
      <div
        ref={trackRef}
        onMouseEnter={() => setHover(true)}
        onMouseLeave={() => setHover(false)}
        onPointerDown={(e) => {
          const r = e.currentTarget.getBoundingClientRect()
          scrollToClientX(e.clientX, ((thumbPct / 100) * r.width) / 2)
        }}
        className={cn(
          'pointer-events-auto relative mx-2 h-full rounded-full transition-opacity duration-300',
          shown ? 'bg-white/[0.06] opacity-100' : 'opacity-0 hover:opacity-100',
        )}
      >
        <div
          onPointerDown={onThumbDown}
          className="absolute inset-y-0.5 cursor-grab rounded-full bg-white/30 hover:bg-white/45 active:cursor-grabbing"
          style={{ left: `${leftPct}%`, width: `${thumbPct}%` }}
        />
      </div>
    </div>
  )
}
