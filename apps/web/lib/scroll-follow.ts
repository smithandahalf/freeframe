/**
 * Keeping a row in view inside its own list (fork). The browser's
 * scrollIntoView scrolls every scroller around the row too: on a phone that
 * is the page, or the sheet the panel sits in, and when it runs as the
 * picture plays it fights a finger trying to scroll. These scroll the list
 * alone, and following the playhead waits while someone has a hand on it.
 */
import * as React from 'react'

export function revealIn(
  list: HTMLElement | null | undefined,
  row: Element | null | undefined,
  opts: { block?: 'nearest' | 'center' | 'follow'; smooth?: boolean } = {},
) {
  if (!list || !row) return
  const l = list.getBoundingClientRect()
  const r = row.getBoundingClientRect()
  let top: number | null = null
  if (opts.block === 'follow') {
    const head = list.querySelector('thead')?.getBoundingClientRect().height ?? 0
    const available = list.clientHeight - head
    if (available <= 0 || !r.height) return
    const start = l.top + list.clientTop + head
    const pad = Math.min(available * .18, Math.max(0, (available - r.height) / 2))
    if (r.top >= start + pad && r.bottom <= start + available - pad) return
    if (r.height > available && r.top <= start && r.bottom >= start + available) return
    top = list.scrollTop + r.top - start - Math.max(0,(available - r.height)/2)
    const glide = Math.abs(top - list.scrollTop) < available * .8 &&
      !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    list.scrollTo({top:Math.max(0,top),behavior:glide?'smooth':'auto'})
    return
  }
  if (opts.block === 'center') top = list.scrollTop + (r.top - l.top) - (l.height - r.height) / 2
  else if (r.top < l.top) top = list.scrollTop + (r.top - l.top)
  else if (r.bottom > l.bottom) top = list.scrollTop + (r.bottom - l.bottom)
  if (top === null) return
  list.scrollTo({ top: Math.max(0, top), behavior: opts.smooth ? 'smooth' : 'auto' })
}

/** Whether someone has touched, scrolled or dragged the list lately: a
 *  list following the playhead leaves it alone for a few seconds after. */
export function useHandsOn(ref: React.RefObject<HTMLElement | null>, ms = 4000): () => boolean {
  const last = React.useRef(0)
  React.useEffect(() => {
    const el = ref.current
    if (!el) return
    const touched = () => {
      last.current = Date.now()
    }
    const evs = ['touchstart', 'touchmove', 'wheel', 'pointerdown'] as const
    for (const ev of evs) el.addEventListener(ev, touched, { passive: true })
    return () => {
      for (const ev of evs) el.removeEventListener(ev, touched)
    }
  })
  return React.useCallback(() => Date.now() - last.current < ms, [ms])
}
