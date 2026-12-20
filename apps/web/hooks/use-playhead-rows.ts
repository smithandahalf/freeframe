'use client'

/**
 * The rows at the universal playhead, for a list on a page with no player
 * of its own (fork: the VFX tracker, the cue sheet, Continuity's script
 * view). Every overlapping row, in list order. Revealing them never moves
 * the playhead; it scrolls only when Follow Playhead is on, the row is out
 * of view, and nobody has a hand on the list.
 */
import * as React from 'react'
import { activeRows, followingPlayhead, useRememberedSeconds } from '@/lib/playhead'
import { revealIn, useHandsOn } from '@/lib/scroll-follow'

export function usePlayheadRows({
  playKey,
  rows,
  frameAt,
  listRef,
  rowSelector,
}: {
  /** The film's key (lib/playhead), or null: nothing to follow. */
  playKey: string | null
  /** Each row's span, in the units frameAt gives (record frames, or
   *  seconds); in inclusive, out exclusive. */
  rows: { in: number; out: number }[]
  /** Where a time in the video falls, in the rows' units; null: can't tell. */
  frameAt: (seconds: number) => number | null
  listRef: React.RefObject<HTMLElement | null>
  rowSelector: (index: number) => string
}): { live: number[]; at: number | null; selector: string | null } {
  const t = useRememberedSeconds(playKey)
  const at = t === null ? null : frameAt(t)
  const live = React.useMemo(() => (at === null ? [] : activeRows(rows, at)), [rows, at])
  const first = live.length ? live[0] : null
  const selector = first === null ? null : rowSelector(first)
  const handsOn = useHandsOn(listRef)
  React.useEffect(() => {
    if (!selector || !followingPlayhead() || handsOn()) return
    const id = requestAnimationFrame(() => revealIn(listRef.current, listRef.current?.querySelector(selector)))
    return () => cancelAnimationFrame(id)
  }, [selector, listRef, handsOn])
  return { live, at, selector }
}
