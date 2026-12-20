/**
 * ↑ / ↓ through the review page's editorial panels (fork): transcript
 * lines, music cues, VFX shots. One rule for all three, so they behave
 * alike: which item is next or previous from where the playhead is.
 *
 *  - Items are taken in timeline order (by start, then the panel's own
 *    order for identical starts), as the panel shows them: hidden items,
 *    searches and filters are the panel's to apply.
 *  - Inside an item, ↑ / ↓ go to the item before / after it. Where items
 *    overlap, "the item" is the one that started latest (the most specific),
 *    and of identical starts the first: so repeated presses visit every
 *    item, identical starts included, never sticking or skipping.
 *  - Between items, ↓ goes to the next one to start and ↑ to the last one
 *    that started.
 *  - The item the keys last landed on (or a row clicked) is remembered: while
 *    the playhead is still on its start, stepping goes from it. That's what
 *    tells apart items with identical starts.
 *  - At either end: nothing (no wrapping, never another file).
 */

export interface NavItem {
  key: string
  /** Where the item starts and ends, seconds on the video's clock. */
  start: number
  end: number
  /** Where landing on it puts the playhead (its first frame's middle, for
   *  frame accuracy); its start when not given. */
  seek?: number
}

export interface NavMark {
  key: string
  /** The seek time it landed on. */
  time: number
}

/** Timeline order: by start, ties kept in the panel's order. */
export function navOrder(items: readonly NavItem[]): NavItem[] {
  return items
    .map((it, i) => ({ it, i }))
    .sort((a, b) => a.it.start - b.it.start || a.i - b.i)
    .map((x) => x.it)
}

/**
 * The index (in `ordered`) to land on stepping `dir` from `playhead`, or
 * null at either end or with nothing to step through. `frame`: one frame,
 * in seconds, the tolerance for "on its start".
 */
export function navStep(
  ordered: readonly NavItem[],
  playhead: number,
  dir: 1 | -1,
  last: NavMark | null,
  frame: number,
): number | null {
  if (ordered.length === 0) return null
  const tol = Math.max(frame / 2, 1e-4)
  let ref = -1
  if (last) {
    const i = ordered.findIndex((it) => it.key === last.key)
    if (i >= 0 && Math.abs(playhead - last.time) <= Math.max(tol, 0.35)) ref = i
  }
  if (ref < 0) {
    // The item the playhead is in: of those it's in, the latest start; of
    // identical starts, the first.
    let best = -1
    for (let i = 0; i < ordered.length; i++) {
      const it = ordered[i]
      if (playhead >= it.start - tol && playhead < it.end - tol / 2) {
        if (best < 0 || it.start > ordered[best].start + 1e-9) best = i
      }
    }
    ref = best
  }
  if (ref >= 0) {
    const to = ref + dir
    return to >= 0 && to < ordered.length ? to : null
  }
  // Between items.
  if (dir === 1) {
    const i = ordered.findIndex((it) => it.start > playhead + tol)
    return i >= 0 ? i : null
  }
  for (let i = ordered.length - 1; i >= 0; i--) if (ordered[i].start < playhead - tol) return i
  return null
}

/** Where landing on an item puts the playhead. */
export const landAt = (it: NavItem) => it.seek ?? it.start
