/**
 * Which picture of one cut goes with which of the other (fork), for two
 * players ganged in Picture changes. From the change list's `links` (see
 * `_links` in services/cut_diff.py): stretches of record frames, outs
 * exclusive. Nothing here guesses: a frame in none of them has nothing to go
 * with it, and is said to have nothing.
 */
import type { CutDiff } from '@/lib/cut-diff'
import type { Sync } from '@/lib/gang'

export type Which = 'old' | 'new'
export const other = (w: Which): Which => (w === 'old' ? 'new' : 'old')

/** What two stretches are to each other. */
export const REPLACED = 0
export const SAME = 1
export const RETIMED = 2
/** No change list to go by: the two just run together from where they are. */
export const TOGETHER = 3

/** [new in, new out, old in, old out, what] */
export type Link = [number, number, number, number, number]

const from = (l: Link, w: Which) => (w === 'new' ? l[0] : l[2])
const to = (l: Link, w: Which) => (w === 'new' ? l[1] : l[3])

/** The change list's links, with stretches that carry on in both cuts joined
 *  (nothing happens between them). An older server sends only `sync`, which
 *  has every matched shot's start but not how far the old cut's shot goes. */
export function makeLinks(links: Link[] | undefined, sync: Sync | null | undefined): Link[] {
  const all: Link[] = links ?? (sync ?? []).map(([a, b, o]) => [a, b, o, o + b - a, SAME])
  const out: Link[] = []
  for (const l of [...all].sort((x, y) => x[0] - y[0])) {
    const p = out[out.length - 1]
    if (p && l[4] === SAME && p[4] === SAME && p[1] === l[0] && p[3] === l[2]) out[out.length - 1] = [p[0], l[1], p[2], l[3], SAME]
    else if (l[1] > l[0] && l[3] > l[2]) out.push(l)
  }
  return out
}

/** The change list's links; from a server that doesn't send them yet, put
 *  together from its changes: how far a trimmed shot goes in the old cut, a
 *  change of speed, what replaced what. (The other pieces of a shot under a
 *  cutaway aren't told there, and show as having no match.) */
export function linksOf(d: Pick<CutDiff, 'links' | 'sync' | 'changes'> | null | undefined): Link[] | undefined {
  if (!d || d.links || !d.sync) return d?.links
  const picture = d.changes.filter((c) => !c.overlay)
  const at = new Map(picture.filter((c) => c.new && c.old && c.kind !== 'replaced').map((c) => [c.new!.rec_in, c]))
  const out: Link[] = []
  for (const [a, b, o] of d.sync) {
    const c = at.get(a)
    const old = c?.old
    if (!c || !old) out.push([a, b, o, o + b - a, SAME])
    else if (old.speed !== c.new!.speed) out.push([a, b, old.rec_in, old.rec_out, RETIMED])
    else {
      const from = Math.max(0, old.rec_in - o)
      const to = Math.min(b - a, old.rec_out - o)
      if (to > from) out.push([a + from, a + to, o + from, o + to, SAME])
    }
  }
  for (const c of picture) if (c.kind === 'replaced' && c.new && c.old) out.push([c.new.rec_in, c.new.rec_out, c.old.rec_in, c.old.rec_out, REPLACED])
  return out
}

export interface Match {
  link: Link | null
  what: 'same' | 'replaced' | 'retimed' | 'together' | 'none'
  /** The frame the other cut shows for it. With nothing to go with it: the
   *  last one that did, where it holds. */
  frame: number
  /** The other cut plays on here; false: it holds on `frame`. */
  runs: boolean
}

const WHAT = { [REPLACED]: 'replaced', [SAME]: 'same', [RETIMED]: 'retimed', [TOGETHER]: 'together' } as const

/** What the other cut shows as `by` is on `frame`. `near`: the link it was in,
 *  kept to where a shot is used twice. */
export function match(links: Link[], by: Which, frame: number, near?: Link | null): Match {
  const it = other(by)
  const has = (l: Link) => from(l, by) <= frame && frame < to(l, by)
  const l = near && has(near) ? near : links.find((x) => has(x) && x[4] === SAME) ?? links.find(has)
  if (l) {
    const at = from(l, it) + frame - from(l, by)
    const last = to(l, it) - 1
    // Its stretch is shorter (a replaced shot): over, and the other's isn't.
    return { link: l, what: at > last ? 'none' : WHAT[l[4] as keyof typeof WHAT], frame: Math.min(at, last), runs: at <= last }
  }
  let before: Link | null = null
  for (const x of links) if (to(x, by) <= frame && (!before || to(x, by) > to(before, by))) before = x
  if (before) {
    const length = Math.min(to(before, by) - from(before, by), to(before, it) - from(before, it))
    return { link: null, what: 'none', frame: from(before, it) + length - 1, runs: false }
  }
  const first = nextLink(links, by, frame)
  return { link: null, what: 'none', frame: first ? from(first, it) : frame, runs: false }
}

/** The next link `by` comes to after `frame`. */
export function nextLink(links: Link[], by: Which, frame: number): Link | null {
  let best: Link | null = null
  for (const l of links) if (from(l, by) > frame && (!best || from(l, by) < from(best, by))) best = l
  return best
}

export const linkStart = from
export const linkEnd = to

/** Said on the picture that isn't the same as the other's. */
export const NOTE: Record<Match['what'] | 'loading' | 'failed' | 'behind', string | null> = {
  same: null,
  together: null,
  none: 'No matching picture',
  replaced: 'Replaced, no matching picture',
  retimed: 'Same shot, another speed',
  loading: 'Loading\u2026',
  failed: 'Not loaded. Play to try again',
  behind: "Can't keep up. Play to try again",
}
