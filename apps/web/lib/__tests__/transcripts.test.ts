import { describe, expect, it } from 'vitest'
import { segmentAt, transcriptKey } from '../transcripts'

const segs = [
  { start: 0, end: 2, text: 'a' },
  { start: 2, end: 4.5, text: 'b' },
  { start: 6, end: 8, text: 'c' },
]

describe('segmentAt', () => {
  it('finds the line being spoken', () => {
    expect(segmentAt(segs, 0)).toBe(0)
    expect(segmentAt(segs, 2)).toBe(1)
    expect(segmentAt(segs, 7.9)).toBe(2)
  })
  it('is -1 in a gap, before the start and after the end', () => {
    expect(segmentAt(segs, 5)).toBe(-1)
    expect(segmentAt(segs, -1)).toBe(-1)
    expect(segmentAt(segs, 8)).toBe(-1)
    expect(segmentAt([], 1)).toBe(-1)
  })
})

describe('transcriptKey', () => {
  it('is the API path, so SWR and the panel share one cache entry', () => {
    expect(transcriptKey('a1', 'v1')).toBe('/assets/a1/versions/v1/transcript')
  })
})
