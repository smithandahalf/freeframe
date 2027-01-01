'use client'

/**
 * The rows at the universal playhead, for a list on a page with no player
 * of its own (fork: the VFX tracker, the cue sheet, Continuity's script
 * view). Every overlapping row, in list order. Revealing them never moves
 * the playhead; it scrolls only when Follow Playhead is on, the row is out
 * of view, and nobody has a hand on the list.
 */
import * as React from 'react'
import { entryTime, nearestSpan, useEntryCenter } from '@/hooks/use-entry-center'
import { activeRows, followingPlayhead, useRememberedSeconds } from '@/lib/playhead'
import { atFrame } from '@/lib/shot-info'
import { revealIn, useHandsOn } from '@/lib/scroll-follow'

export function usePlayheadRows({
  playKey,
  rows,
  frameAt,
  listRef,
  rowSelector,
  monitor,
  focusId,
}: {
  /** The film's key (lib/playhead), or null: nothing to follow. */
  playKey: string | null
  /** Each row's span, in the units frameAt gives (record frames, or
   *  seconds); in inclusive, out exclusive. */
  rows: { in: number; out: number }[]
  /** Where a time in the video falls, in the rows' units; null: can't tell. */
  frameAt: (seconds: number) => number | null
  listRef: React.RefObject<HTMLElement | null>
  focusId?: string | null
  monitor?: React.RefObject<{ video: () => HTMLVideoElement | null } | null>
  rowSelector: (index: number) => string
}): { live: number[]; at: number | null; selector: string | null; first: number | null } {
  // A longplay arriving from another workspace can cross an entire short
  // shot between playhead saves. Read the clock without rendering each frame.
  const [liveTime, setLiveTime] = React.useState<{ key: string | null; time: number } | null>(null)
  const latest = React.useRef(frameAt)
  React.useLayoutEffect(() => { latest.current = frameAt })
  const boundaries = monitor ? rows.map(r => r.in + ':' + r.out).join(',') : ''
  React.useEffect(() => {
    if (!monitor) return
    const edges = boundaries.split(/[:,]/).map(Number).sort((a,b) => a - b)
    let lastTime: number | undefined
    let raf = 0
    const tick = () => {
      const v = monitor.current?.video()
      if (v && v.readyState >= 1 && !v.seeking) {
        const frame = latest.current(v.currentTime)
        if (frame !== null) {
          const bucket = atFrame(edges,frame)
          const previous = lastTime === undefined ? null : latest.current(lastTime)
          if (previous === null || bucket !== atFrame(edges, previous)) {
            lastTime = v.currentTime
            setLiveTime({key:playKey, time:v.currentTime})
          }
        }
      }
      raf = requestAnimationFrame(tick)
    }
    tick()
    return () => cancelAnimationFrame(raf)
  }, [monitor, boundaries, playKey])
  // Once the monitor reports crossings, subscribing to its saved time as
  // well redraws the entire table even when no row has changed.
  const observed = monitor && liveTime?.key === playKey ? liveTime.time : null
  const saved = useRememberedSeconds(observed === null ? playKey : null)
  const seconds = observed ?? saved
  const at = seconds === null ? null : frameAt(seconds)
  const live = at === null ? [] : activeRows(rows, at)
  // If a second shot begins inside a longer one, reveal that new row too.
  const first = !live.length ? null : !monitor ? live[0] :
    live.reduce((last, i) => rows[i].in > rows[last].in ? i : last)
  const nearest = first ?? nearestSpan(rows, at, row => [row.in, row.out])
  const selector = nearest < 0 ? null : rowSelector(nearest)
  const handsOn = useHandsOn(listRef)
  useEntryCenter(listRef, playKey, list => {
    if (handsOn()) return null
    if (focusId) return list.querySelector('[data-collab-row="' + CSS.escape(focusId) + '"]')
    const time = entryTime(playKey, monitor?.current?.video())
    const i = nearestSpan(rows, time === null ? at : frameAt(time), r => [r.in,r.out])
    return i < 0 ? null : list.querySelector(rowSelector(i))
  })
  const previousFocus = React.useRef<string | null>(null)
  React.useEffect(() => {
    const enteringLink = focusId && previousFocus.current !== focusId
    previousFocus.current = focusId ?? null
    if (first === null || !selector || enteringLink || !followingPlayhead() || handsOn()) return
    const id = requestAnimationFrame(() => revealIn(listRef.current, listRef.current?.querySelector(selector), {block:'follow'}))
    return () => cancelAnimationFrame(id)
  }, [first, selector, listRef, handsOn, focusId])
  return { live, at, selector, first }
}
