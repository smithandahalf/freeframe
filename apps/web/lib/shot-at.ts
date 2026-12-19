/** The shot a moment is in (fork): the last cut at or before it, -1 before
 *  the first. `cuts` are seconds, in order. */
export function shotAt(cuts: number[], t: number): number {
  let lo = 0
  let hi = cuts.length - 1
  let i = -1
  while (lo <= hi) {
    const m = (lo + hi) >> 1
    if (cuts[m] <= t + 1e-4) {
      i = m
      lo = m + 1
    } else hi = m - 1
  }
  return i
}

/** Which shots have something in them (fork): stretches in seconds. */
export function shotsTouched(cuts: number[], spans: [number, number][]): boolean[] {
  const out = new Array<boolean>(cuts.length).fill(false)
  for (const [a, b] of spans) {
    const first = Math.max(0, shotAt(cuts, a))
    for (let i = first; i < cuts.length && cuts[i] < b - 1e-4; i++) out[i] = true
  }
  return out
}
