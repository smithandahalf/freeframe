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
