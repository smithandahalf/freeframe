/**
 * Where each of the two players is (fork), for the change map: kept out of
 * React state so a playing video doesn't re-draw the whole change list
 * several times a second; only the map listens.
 */
export type Heads = { old: number | null; new: number | null }

export interface HeadsStore {
  get: () => Heads
  set: (side: 'old' | 'new', rec: number | null) => void
  subscribe: (cb: () => void) => () => void
}

export function makeHeads(): HeadsStore {
  let heads: Heads = { old: null, new: null }
  const subs = new Set<() => void>()
  return {
    get: () => heads,
    set: (side, rec) => {
      if (heads[side] === rec) return
      heads = { ...heads, [side]: rec }
      subs.forEach((cb) => cb())
    },
    subscribe: (cb) => {
      subs.add(cb)
      return () => subs.delete(cb)
    },
  }
}

/** Seek a video smoothly while dragging (fork): one seek at a time, and the
 *  latest wanted time once that one lands, rather than a pile of seeks the
 *  player works through one by one. */
const pending = new WeakMap<HTMLVideoElement, number>()
export function seekSmooth(v: HTMLVideoElement, t: number) {
  if (v.seeking) {
    if (!pending.has(v)) {
      v.addEventListener(
        'seeked',
        () => {
          const next = pending.get(v)
          pending.delete(v)
          if (next !== undefined && Math.abs(next - v.currentTime) > 1e-3) seekSmooth(v, next)
        },
        { once: true },
      )
    }
    pending.set(v, t)
    return
  }
  v.currentTime = t
}
