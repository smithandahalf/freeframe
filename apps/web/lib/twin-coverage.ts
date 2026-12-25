/**
 * How much of two ganged cuts is really seen together (fork), for the
 * preview's lab and the tests: read off the screen, against the cuts' own shot
 * lists, not the code that plays them.
 */

/** As in lib/twin-links; this stands alone, for the browser tests. */
type Link = [newIn: number, newOut: number, oldIn: number, oldOut: number, what: number]
const SAME = 1
export type Shot = [first: number, frames: number]

/** What goes with what, by the picture numbers alone. */
export function linksFor(old: Shot[], now: Shot[]): Link[] {
  const place = new Map<number, number>()
  let at = 0
  for (const [first, n] of old) for (let k = 0; k < n; k++) place.set(first + k, at++)
  const out: Link[] = []
  at = 0
  for (const [first, n] of now) {
    for (let k = 0; k < n; k++, at++) {
      const o = place.get(first + k)
      if (o === undefined) continue
      const l = out[out.length - 1]
      if (l && k && l[1] === at && l[3] === o) {
        l[1]++
        l[3]++
      } else out.push([at, at + 1, o, o + 1, SAME])
    }
  }
  return out
}

/** One refresh: the leader's frame and the other's; a still, or not moving, is not live. */
export interface Seen {
  at: number
  lead: number
  other: number
  live: boolean
}

export interface Coverage {
  /** Of the time played, s: how much had a match; how much showed it moving. */
  played: number
  matched: number
  shown: number
  /** The longest a match was there and not shown, ms, and where. */
  longest: number
  longestAt: number
  holds: number
  /** Stretches that match, played through; and those never shown at all. */
  shots: number
  skipped: number[]
}

export function coverage(seen: Seen[], links: Link[]): Coverage {
  const c: Coverage = { played: 0, matched: 0, shown: 0, longest: 0, longestAt: 0, holds: 0, shots: 0, skipped: [] }
  const met = new Map<Link, boolean>()
  let hold = 0
  let from = 0
  const end = () => {
    if (hold > 50) c.holds++
    if (hold > c.longest) {
      c.longest = hold
      c.longestAt = from
    }
    hold = 0
  }
  for (let i = 1; i < seen.length; i++) {
    const s = seen[i]
    const dt = s.at - seen[i - 1].at
    c.played += dt / 1000
    const link = s.lead < 0 ? undefined : links.find((l) => l[4] === SAME && s.lead >= l[0] && s.lead < l[1])
    if (!link) {
      if (s.lead >= 0) end()
      continue
    }
    c.matched += dt / 1000
    // (A still of the very picture that belongs there is the picture; it is a
    // hold as soon as the leader has gone on from it.)
    const good = Math.abs(s.other - (link[2] + s.lead - link[0])) <= 1
    if (!met.has(link)) met.set(link, false)
    if (good) {
      c.shown += dt / 1000
      if (s.live) met.set(link, true)
      end()
    } else {
      if (!hold) from = s.lead
      hold += dt
    }
  }
  end()
  c.shots = met.size
  c.skipped = [...met].filter(([, ok]) => !ok).map(([l]) => l[0])
  return c
}

export const said = (c: Coverage) =>
  `matching pictures moving ${((c.shown / (c.played || 1)) * 100).toFixed(1)}% of the ${c.played.toFixed(1)} s played, ${((c.shown / (c.matched || 1)) * 100).toFixed(1)}% of the ${c.matched.toFixed(1)} s that has a match; longest hold ${Math.round(c.longest)} ms (at ${c.longestAt}), ${c.holds} over 50 ms; ${c.skipped.length} of ${c.shots} matching shots never shown${c.skipped.length ? ` (at ${c.skipped.join(', ')})` : ''}`
