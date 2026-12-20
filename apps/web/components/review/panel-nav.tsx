'use client'

/**
 * ↑ / ↓ through the review page's editorial panels (fork). The page keeps
 * its one keyboard listener (lib/review-keys decides what a key means);
 * the panel that's showing registers here how to step through its items
 * (lib/panel-nav), and the listener asks it.
 *
 * Landing on an item seeks the main viewer there, keeping it playing or
 * paused as it was, and brings the row into view in its list (only as far
 * as needed). Held keys land on every item for the playhead's sake, but the
 * video is moved at most once a frame, the last request winning.
 */
import * as React from 'react'
import { useReviewStore } from '@/stores/review-store'
import { revealIn } from '@/lib/scroll-follow'
import { navOrder, navStep, landAt, type NavItem, type NavMark } from '@/lib/panel-nav'

export interface PanelNav {
  /** Step to the next (1) or previous (-1) item; false when there's none. */
  step: (dir: 1 | -1) => boolean
}

/** Where the showing panel puts its stepper (null as it goes). */
type Register = (nav: PanelNav | null) => void
const PanelNavContext = React.createContext<Register | null>(null)

export function PanelNavProvider({ register, children }: { register: Register; children: React.ReactNode }) {
  return <PanelNavContext.Provider value={register}>{children}</PanelNavContext.Provider>
}

/**
 * A panel's part: its items as it shows them, one frame in seconds, and its
 * scrolling list (rows carry data-nav-key). Returns the item the keys (or a
 * click, via mark) last landed on, for a subtle highlight.
 */
export function usePanelNav({
  items,
  frame,
  listRef,
  onLand,
}: {
  items: readonly NavItem[]
  frame: number
  listRef: React.RefObject<HTMLElement | null>
  /** The panel's own response to landing (the transcript lights the line). */
  onLand?: (key: string) => void
}) {
  const register = React.useContext(PanelNavContext)
  const ordered = React.useMemo(() => navOrder(items), [items])
  const [navKey, setNavKey] = React.useState<string | null>(null)
  const last = React.useRef<NavMark | null>(null)
  const latest = React.useRef({ ordered, frame, onLand })
  React.useEffect(() => {
    latest.current = { ordered, frame, onLand }
  })

  // One seek per frame at most, the last request winning; the playhead the
  // next press steps from is the one asked for, not the one reached.
  const pending = React.useRef<number | null>(null)
  const raf = React.useRef(0)
  React.useEffect(() => () => cancelAnimationFrame(raf.current), [])

  React.useEffect(() => {
    if (!register) return
    const nav: PanelNav = {
      step: (dir) => {
        const { ordered: o, frame: f, onLand: land } = latest.current
        const playhead = pending.current ?? useReviewStore.getState().playheadTime
        const now = performance.now()
        const i = navStep(o, playhead, dir, last.current, f, now)
        if (i === null) return false
        const it = o[i]
        const t = landAt(it)
        last.current = { key: it.key, time: t, at: now }
        setNavKey(it.key)
        land?.(it.key)
        pending.current = t
        if (!raf.current) {
          raf.current = requestAnimationFrame(() => {
            raf.current = 0
            const to = pending.current
            pending.current = null
            // Neither pause nor play: playing stays playing, paused stays paused.
            if (to !== null) useReviewStore.getState().seekTo(to)
          })
        }
        const list = listRef.current
        revealIn(list, list?.querySelector<HTMLElement>(`[data-nav-key="${CSS.escape(it.key)}"]`))
        return true
      },
    }
    register(nav)
    return () => register(null)
  }, [register, listRef])

  /** A row clicked: it's the reference for the next press. */
  const mark = React.useCallback((key: string, time: number) => {
    last.current = { key, time, at: performance.now() }
    setNavKey(key)
  }, [])

  return { navKey, mark }
}

/** The look for the item the keys landed on: the accent edge used for
 *  live rows elsewhere. */
export const NAV_ROW = 'shadow-[inset_2px_0_0_var(--accent)]'
