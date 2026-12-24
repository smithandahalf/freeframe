/** Last start at or before the frame. A frame at an edit belongs to the incoming clip. */
export function atFrame(starts: readonly number[], frame: number) {
  let lo = 0, hi = starts.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (starts[mid] <= frame) lo = mid + 1
    else hi = mid
  }
  return lo - 1
}

// Build only when the tracker data changes. A long cue can contain shorter
// cues so a search for just the nearest start would miss overlaps.
export function indexRows<T extends {record_in:number; record_out:number; hidden?:boolean}>(rows: readonly T[]) {
  const sorted = rows.filter(r => !r.hidden && r.record_out > r.record_in).sort((a,b)=>a.record_in-b.record_in)
  const starts = sorted.map(r => r.record_in)
  let end = -Infinity
  const ends = sorted.map(r => (end = Math.max(end,r.record_out)))
  return (frame:number) => {
    const active: T[] = []
    for (let i = atFrame(starts,frame); i >= 0 && ends[i] > frame; i--) {
      if (sorted[i].record_out > frame) active.push(sorted[i])
    }
    return active.reverse()
  }
}

export function detailZoom(duration:number, start:number, end:number) {
  if (!(duration > 0 && end > start)) return 1
  const ratio = duration / ((end - start) * 1.6)
  return Math.min(4096, Math.max(1, 2 ** Math.floor(Math.log2(ratio))))
}
