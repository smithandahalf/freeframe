'use client'

/**
 * Following the playhead in a list (fork), at the list's foot: a small
 * switch for Follow Playhead (on unless turned off, shared by every list),
 * and a Playhead pill shown only while the playhead's row is scrolled out
 * of view. A click brings the row back.
 */
import { RowFinder, type Finder } from './row-finder'
import * as React from 'react'
import { Crosshair, LocateFixed, LocateOff } from 'lucide-react'
import { cn } from '@/lib/utils'
import { revealIn } from '@/lib/scroll-follow'
import { useFollowPlayhead } from '@/lib/playhead'

export function BackToPlayhead({
  listRef,
  selector,
  onReturn,
  finder,
}: {
  listRef: React.RefObject<HTMLElement | null>
  /** The playhead's row in the list, as a selector; null: no row there. */
  selector: string | null
  /** Before revealing: show the row if the list hasn't rendered it yet
   *  (a paged list). Without it, a row that isn't there (filtered out)
   *  gets no pill: the filter stays as it is. */
  finder?: Finder
  onReturn?: () => void
}) {
  const [following, setFollowing] = useFollowPlayhead()
  const [away, setAway] = React.useState(false)
  const paged = !!onReturn
  React.useEffect(() => {
    const list = listRef.current
    if (!list || !selector) return
    let obs: IntersectionObserver | null = null
    let tries = 0
    let timer = 0
    const attach = () => {
      const row = list.querySelector(selector)
      if (!row) {
        setAway(paged)
        if (tries++ < 20) timer = window.setTimeout(attach, 500)
        return
      }
      obs = new IntersectionObserver(([e]) => setAway(!e.isIntersecting || (e.intersectionRatio < .45 && e.boundingClientRect.height <= list.clientHeight)), {
        root: list, threshold: [0,.45],
        rootMargin: '-' + Math.round(list.querySelector('thead')?.getBoundingClientRect().height ?? 0) + 'px 0px -26px 0px',
      })
      obs.observe(row)
    }
    timer = window.setTimeout(attach, 0)
    return () => {
      window.clearTimeout(timer)
      obs?.disconnect()
    }
  }, [listRef, selector, paged])
  return (
    <div className="pointer-events-none sticky bottom-2 z-10 flex justify-end gap-1.5 pr-2 print:hidden">
      {finder && <RowFinder source={finder} list={listRef} />}
      {selector && away && (
        <button
          type="button"
          onClick={() => {
            onReturn?.()
            requestAnimationFrame(() => revealIn(listRef.current, selector ? listRef.current?.querySelector(selector) : null, { block: 'center' }))
          }}
          className="pointer-events-auto inline-flex items-center gap-1 rounded-full border border-border bg-bg-secondary/95 px-2.5 py-1 text-xs text-text-secondary shadow-md hover:text-text-primary"
          title="Back to the row at the playhead"
        >
          <Crosshair className="h-3 w-3" /> Return to playhead
        </button>
      )}
      <button
        type="button"
        onClick={() => setFollowing(!following)}
        aria-pressed={following}
        className={cn(
          'pointer-events-auto inline-flex h-6 w-6 items-center justify-center rounded-full border border-border bg-bg-secondary/95 shadow-md',
          following ? 'text-text-secondary hover:text-text-primary' : 'text-text-tertiary opacity-70 hover:opacity-100',
        )}
        title={following ? 'Following the playhead: the list keeps its row in view. Click to stop.' : 'Not following the playhead. Click to follow it.'}
        aria-label={following ? 'Stop following the playhead' : 'Follow the playhead'}
      >
        {following ? <LocateFixed className="h-3 w-3" /> : <LocateOff className="h-3 w-3" />}
      </button>
    </div>
  )
}
