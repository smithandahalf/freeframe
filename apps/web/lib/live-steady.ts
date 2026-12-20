/**
 * When a new program feed may take over from the one showing (fork): only
 * on recent evidence that it's actually playing.
 *
 *  - settled: 1.5 s after its first frame, with at least five frames in
 *    the last half second;
 *  - slow but playing: after 6 s, at least three frames in the last second
 *    (a feed that never quite reaches full rate still takes over);
 *  - otherwise never: a feed that started and then froze keeps waiting,
 *    and the working feed stays.
 */
export function steadyNow(firstAt: number, now: number, frames: readonly number[]): boolean {
  if (!firstAt) return false
  const since = now - firstAt
  const within = (ms: number) => frames.filter((t) => t <= now && now - t < ms).length
  if (since >= 1500 && within(500) >= 5) return true
  if (since >= 6000 && within(1000) >= 3) return true
  return false
}
