/**
 * Ganging the two cuts (fork): where the same picture is in each, from the
 * change list's `sync` ([new in, new out, old frame at new in] per matched
 * event). In new material there's nothing to match: the other cut holds on
 * the end of the last shot both share.
 */
export type Sync = [number, number, number][]

export function newToOld(sync: Sync | undefined, f: number): number | null {
  if (!sync?.length) return null
  let prev: [number, number, number] | null = null
  for (const s of sync) {
    if (s[0] <= f && f < s[1]) return s[2] + (f - s[0])
    if (s[0] > f) break
    prev = s
  }
  return prev ? prev[2] + (prev[1] - prev[0]) - 1 : sync[0][2]
}

export function oldToNew(sync: Sync | undefined, f: number): number | null {
  if (!sync?.length) return null
  let best: { n: number; gap: number } | null = null
  for (const [nIn, nOut, oIn] of sync) {
    const len = nOut - nIn
    if (oIn <= f && f < oIn + len) return nIn + (f - oIn)
    // Not in any shared shot (removed material): the nearest end before it.
    const gap = f - (oIn + len)
    if (gap >= 0 && (!best || gap < best.gap)) best = { n: nOut - 1, gap }
  }
  return best ? best.n : sync[0][0]
}

/** Where a frame of the new cut is in the old one, only where the change
 *  map pairs them frame for frame (fork: the universal playhead carried
 *  across); null in new material, where there's no telling. */
export function newToOldExact(sync: Sync | undefined, f: number): number | null {
  for (const s of sync ?? []) if (s[0] <= f && f < s[1]) return s[2] + (f - s[0])
  return null
}

/** The cut's record frame on screen at `t` seconds into its picture (fork):
 *  the frame that time is in. A player parks on a frame's middle, and rounding
 *  that named the next one: the change map's line stood a frame past the
 *  timecode under the picture. Everything that names a frame uses this. */
export function recordFrame(cut: { startFrame: number; frameOffset: number; fps: number }, t: number): number {
  return cut.startFrame - cut.frameOffset + Math.floor(t * (cut.fps || 24) + 1e-6)
}
