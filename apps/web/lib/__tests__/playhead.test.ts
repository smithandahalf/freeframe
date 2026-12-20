import { beforeEach, describe, expect, it } from 'vitest'
import { _resetPlayheads, frameAt, frameMiddle, playheadKey, readPlayhead, rememberedSeconds, subscribePlayhead, writePlayhead } from '../playhead'

const FPS = 24000 / 1001

describe('universal playhead (fork)', () => {
  beforeEach(() => {
    _resetPlayheads()
    window.sessionStorage.clear()
  })

  it('keeps a frame exactly at 23.976 across a long film', () => {
    // 01:12:43:22 into a 23.976 film, as a frame index.
    const frame = ((1 * 60 + 12) * 60 + 43) * 24 + 22
    const t = frameMiddle(frame, FPS)
    expect(frameAt(t, FPS)).toBe(frame)
    const key = playheadKey('a', 'v')
    writePlayhead(key, t, FPS)
    expect(frameAt(rememberedSeconds(key)!, FPS)).toBe(frame)
  })

  it('takes a time on a frame boundary as that frame', () => {
    expect(frameAt(100 / 24, 24)).toBe(100)
    expect(frameAt(100 / 24 - 1e-9, 24)).toBe(100)
    expect(frameAt(100.999 / 24, 24)).toBe(100)
  })

  it('keeps each film and version to itself', () => {
    writePlayhead(playheadKey('a', 'v1'), 10, 24)
    expect(rememberedSeconds(playheadKey('a', 'v2'))).toBeNull()
    expect(rememberedSeconds(playheadKey('b', 'v1'))).toBeNull()
    expect(playheadKey('a', null)).toBeNull()
  })

  it('survives a refresh (session storage), not in memory only during play', () => {
    const key = playheadKey('a', 'v')
    writePlayhead(key, 5, 24, false)
    _resetPlayheads()
    expect(readPlayhead(key)).toBeNull()
    writePlayhead(key, 7, 24)
    _resetPlayheads()
    expect(readPlayhead(key)?.frame).toBe(168)
  })

  it('tells listeners only when the frame changes', () => {
    const key = playheadKey('a', 'v')
    const heard: number[] = []
    const off = subscribePlayhead(key, (p) => heard.push(p.frame))
    writePlayhead(key, 1.0, 24)
    writePlayhead(key, 1.01, 24)
    writePlayhead(key, 2.0, 24)
    off()
    writePlayhead(key, 3.0, 24)
    expect(heard).toEqual([24, 48])
  })
})

import { activeRows } from '../playhead'

describe('rows at the playhead (fork)', () => {
  const rows = [{ in: 0, out: 10 }, { in: 10, out: 20 }, { in: 5, out: 15 }]
  it('takes record-in as in and record-out as out', () => {
    expect(activeRows(rows, 9)).toEqual([0, 2])
    expect(activeRows(rows, 10)).toEqual([1, 2])
    expect(activeRows(rows, 20)).toEqual([])
  })
})
