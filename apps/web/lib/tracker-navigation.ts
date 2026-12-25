/** Stay in displayed order inside a row. In a gap, find the nearest start
 * in the requested direction, even in a script ordered differently to the film. */
export function adjacentRow<T>(rows: readonly T[], bounds: (row: T) => [number, number],
  selected: number, time: number, direction: 1 | -1): number {
  let current = -1
  let nearest = -1
  let distance = Infinity
  let latest = -Infinity
  for (let i = 0; i < rows.length; i++) {
    const [start, end] = bounds(rows[i])
    if (start <= time && time < end) {
      if (i === selected) return i + direction
      if (start > latest) { current = i; latest = start }
    }
    const delta = (start - time) * direction
    if (delta > 0 && delta < distance) { nearest = i; distance = delta }
  }
  return current < 0 ? nearest : current + direction
}

export function edgeTime(start: number, end: number, fps: number, last: boolean) {
  const first = Math.round(start * fps)
  return ((last ? Math.max(first, Math.round(end * fps) - 1) : first) + 0.5) / fps
}

// Index in displayed order. Overlaps favor the most recent In. In a gap
// compare the preceding Out and upcoming In, with ties going forward.
export function nearestSpan<T>(rows: readonly T[], at: number | null, bounds: (row: T) => [number,number]): number {
  if (at === null || !Number.isFinite(at)) return -1
  let best = -1, distance = Infinity, latest = -Infinity, active = false
  for (let i = 0; i < rows.length; i++) {
    const [start,end] = bounds(rows[i])
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) continue
    const inside = start <= at && at < end
    const delta = Math.max(start - at, at - end, 0)
    if (inside !== active ? inside : delta < distance || (delta === distance && start > latest)) {
      best = i
      distance = delta
      active = inside
      latest = start
    }
  }
  return best
}
