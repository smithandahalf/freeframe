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
 *  - The item the keys last landed on (or a row clicked) is remembered, and
 *    stepping goes from it while the playhead is still where it left it:
 *    inside that item and no other that started later, and no further from
 *    where it landed than playing since would take it (never behind it). That's what tells apart items
 *    with identical starts, playing or paused. A playhead moved by hand (a
 *    scrub, a click on the bar, a frame step back) is somewhere else, so the
 *    keys go from where it now is.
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
  /** When (ms, any steady clock: performance.now()). */
  at: number
}

/** How far ahead of real time playback may have run since a landing
 *  (J/L shuttle tops out at 8×), and the slack for a playhead that's
 *  reported a little late. */
const MAX_RATE = 8
const SLACK_S = 0.05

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
  now = last?.at ?? 0,
  /** The playback rate, when known (it bounds how far play can carry it). */
  rate = MAX_RATE,
): number | null {
  if (ordered.length === 0) return null
  // Under half a frame: a frame's middle is never taken for the next one's start.
  const tol = Math.max(frame / 4, 1e-4)
  const inside = (it: NavItem) => playhead >= it.start - tol && playhead < it.end - tol / 2
  let ref = -1
  if (last) {
    const i = ordered.findIndex((it) => it.key === last.key)
    const ran = Math.max(0, now - last.at) / 1000 * Math.max(0, rate)
    const untouched = playhead >= last.time - tol && playhead <= last.time + ran + tol + SLACK_S
    // And still the most specific item there: once the playhead is in an
    // item that started later (played or moved into it), that one counts.
    const latest = i >= 0 && !ordered.some((it) => inside(it) && it.start > ordered[i].start + 1e-9)
    if (i >= 0 && untouched && inside(ordered[i]) && latest) ref = i
  }
  if (ref < 0) {
    // The item the playhead is in: of those it's in, the latest start; of
    // identical starts, the first.
    let best = -1
    for (let i = 0; i < ordered.length; i++) {
      const it = ordered[i]
      if (inside(it)) {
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

/**
 * The one row to show selected (fork): the item the keys or a click landed
 * on while the playhead is still on it, else the item playing (the one that
 * started latest, the first of identical starts). One row, never several:
 * overlapping items never light up together, and a deliberate pick isn't
 * overridden by playback until playback has carried the playhead into
 * another item. Between items, the pick stays lit; with no pick, nothing.
 */
export function selectedKey(
  ordered: readonly NavItem[],
  playhead: number,
  picked: string | null,
  frame: number,
): string | null {
  const tol = Math.max(frame / 4, 1e-4)
  const inside = (it: NavItem) => playhead >= it.start - tol && playhead < it.end - tol / 2
  let current: NavItem | null = null
  for (const it of ordered) {
    if (inside(it) && (!current || it.start > current.start + 1e-9)) current = it
  }
  if (picked !== null) {
    const p = ordered.find((it) => it.key === picked)
    if (p && (!current || (inside(p) && !(current.start > p.start + 1e-9)))) return p.key
  }
  return current?.key ?? null
}
