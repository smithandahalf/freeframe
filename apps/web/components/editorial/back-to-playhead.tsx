'use client'

/**
 * Back to the playhead (fork): a small pill at the foot of a list that
 * follows the playhead, shown only while the playhead's row is scrolled out
 * of view (you're browsing elsewhere). A click brings the row back.
 */
import * as React from 'react'
import { Crosshair } from 'lucide-react'
import { revealIn } from '@/lib/scroll-follow'

export function BackToPlayhead({
  listRef,
  selector,
  onReturn,
}: {
  listRef: React.RefObject<HTMLElement | null>
  /** The playhead's row in the list, as a selector; null: no row there. */
  selector: string | null
  /** Before revealing: show the row if the list hasn't rendered it yet. */
  onReturn?: () => void
}) {
  const [away, setAway] = React.useState(false)
  React.useEffect(() => {
    const list = listRef.current
    if (!list || !selector) return
    let obs: IntersectionObserver | null = null
    let tries = 0
    let timer = 0
    const attach = () => {
      const row = list.querySelector(selector)
      if (!row) {
        // Not rendered (a page further down): away, until it is.
        setAway(true)
        if (tries++ < 20) timer = window.setTimeout(attach, 500)
        return
      }
      obs = new IntersectionObserver(([e]) => setAway(!e.isIntersecting), { root: list, threshold: 0.6 })
      obs.observe(row)
    }
    timer = window.setTimeout(attach, 0)
    return () => {
      window.clearTimeout(timer)
      obs?.disconnect()
    }
  }, [listRef, selector])
  if (!selector || !away) return null
  return (
    <div className="pointer-events-none sticky bottom-2 z-10 flex justify-end pr-2">
      <button
        type="button"
        onClick={() => {
          onReturn?.()
          requestAnimationFrame(() => revealIn(listRef.current, selector ? listRef.current?.querySelector(selector) : null, { block: 'center' }))
        }}
        className="pointer-events-auto inline-flex items-center gap-1 rounded-full border border-border bg-bg-secondary/95 px-2.5 py-1 text-xs text-text-secondary shadow-md hover:text-text-primary"
        title="Back to the row at the playhead"
      >
        <Crosshair className="h-3 w-3" /> Playhead
      </button>
    </div>
  )
}
