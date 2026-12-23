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
import { navOrder, navStep, landAt, selectedKey, type NavItem, type NavMark } from '@/lib/panel-nav'

function rowSelector(ordered: readonly NavItem[], navKey: string | null, frame: number) {
  let time = NaN
  let key: string | null = null
  return (st: { playheadTime: number }) => {
    if (time !== st.playheadTime) {
      time = st.playheadTime
      key = selectedKey(ordered, time, navKey, frame)
    }
    return key
  }
}

export interface PanelNav {
  /** Step to the next (1) or previous (-1) item; false when there's none. */
  step: (dir: 1 | -1) => boolean
}

/** Where the showing panel puts its stepper (null as it goes). */
type Register = (nav: PanelNav | null) => void
/** The viewer's video or audio element, asked at the moment it's needed. */
type Media = () => HTMLMediaElement | null
interface PanelNavHost {
  register: Register
  media: Media
}
const PanelNavContext = React.createContext<PanelNavHost | null>(null)

export function PanelNavProvider({ register, media, children }: PanelNavHost & { children: React.ReactNode }) {
  const host = React.useMemo(() => ({ register, media }), [register, media])
  return <PanelNavContext.Provider value={host}>{children}</PanelNavContext.Provider>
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
  const host = React.useContext(PanelNavContext)
  const register = host?.register ?? null
  const media = host?.media ?? null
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

  // A seek that isn't ours (a scrub, a click on the bar or a comment, a
  // frame step) moves the playhead on purpose: the keys then go from where
  // it is, not from the item they last landed on. Ours are known by time.
  const ownSeek = React.useRef<number | null>(null)
  React.useEffect(() => {
    if (!media) return
    const onSeeking = (e: Event) => {
      const el = media()
      if (!el || e.target !== el) return
      const own = ownSeek.current
      if (own !== null && Math.abs(el.currentTime - own) < 0.01) return
      last.current = null
      setNavKey(null)
      // A key press's seek not yet made mustn't undo this one.
      cancelAnimationFrame(raf.current)
      raf.current = 0
      pending.current = null
    }
    // Media events don't bubble; a capturing listener still hears them.
    document.addEventListener('seeking', onSeeking, true)
    return () => document.removeEventListener('seeking', onSeeking, true)
  }, [media])
  React.useEffect(
    () =>
      useReviewStore.subscribe((s, prev) => {
        // Any other seek through the store (a comment, a marker, another panel).
        if (s.seekTarget && s.seekTarget !== prev.seekTarget && s.seekTarget.time !== ownSeek.current) {
          last.current = null
          setNavKey(null)
        }
      }),
    [],
  )

  React.useEffect(() => {
    if (!register) return
    const nav: PanelNav = {
      step: (dir) => {
        const { ordered: o, frame: f, onLand: land } = latest.current
        const playhead = pending.current ?? useReviewStore.getState().playheadTime
        const now = performance.now()
        // How far play can have carried the playhead since the last landing:
        // nothing while paused, the real rate while playing (unknown: 8×).
        const el = media?.() ?? null
        const rate = el ? (el.paused ? 0 : el.playbackRate) : undefined
        const i = navStep(o, playhead, dir, last.current, f, now, rate)
        if (i === null) return false
        const it = o[i]
        const t = landAt(it)
        last.current = { key: it.key, time: t, at: now }
        setNavKey(it.key)
        land?.(it.key)
        pending.current = t
        // The playhead the rows are lit by moves now; the video, once a frame.
        useReviewStore.getState().setPlayheadTime(t)
        if (!raf.current) {
          raf.current = requestAnimationFrame(() => {
            raf.current = 0
            const to = pending.current
            pending.current = null
            // Neither pause nor play: playing stays playing, paused stays paused.
            if (to !== null) {
              ownSeek.current = to
              useReviewStore.getState().seekTo(to)
            }
          })
        }
        const list = listRef.current
        revealIn(list, list?.querySelector<HTMLElement>(`[data-nav-key="${CSS.escape(it.key)}"]`))
        return true
      },
    }
    register(nav)
    return () => register(null)
  }, [register, listRef, media])

  /** A row clicked: it's the reference for the next press. Call it just
   *  before the row's own seek to `time`, which is then known as ours. */
  const mark = React.useCallback((key: string, time: number) => {
    ownSeek.current = time
    last.current = { key, time, at: performance.now() }
    setNavKey(key)
  }, [])

  // The one row lit (lib/panel-nav selectedKey): the pick while the
  // playhead is on it, else what's playing.
  // Subscribe to a change of row, not every clock tick. Cache the scan
  // across unrelated store updates and React's repeated snapshot reads.
  const selectRow = React.useMemo(() => rowSelector(ordered, navKey, frame), [ordered, navKey, frame])
  const selected = useReviewStore(selectRow)

  return { navKey, mark, selected }
}

/** A row of the viewer's lists (fork): the shared look (globals.css
 *  .ff-row), lit edge to edge when selected and nothing else. */
export function rowProps(selected: boolean) {
  return { 'data-selected': selected ? '' : undefined } as const
}
export const ROW_CLASS = 'ff-row'
