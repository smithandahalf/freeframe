import { beforeEach, describe, expect, it } from 'vitest'
import { _resetPlayheads, frameAt, frameMiddle, playheadKey, rationalFps, readPlayhead, rememberedSeconds, setPlayheadBackend, subscribePlayhead, writePlayhead } from '../playhead'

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

  it('keeps 23.976 as 24000/1001 exactly, frame for frame over a feature', () => {
    for (const frame of [0, 1, 1000, 104_854, 172_000]) {
      expect(frameAt(frameMiddle(frame, 23.976), 23.976)).toBe(frame)
      expect(frameAt(frameMiddle(frame, 24000 / 1001), 24000 / 1001)).toBe(frame)
    }
    // A writer saying 23.976 and a reader saying 23.976023… agree.
    expect(frameAt(frameMiddle(104_854, 23.976), 24000 / 1001)).toBe(104_854)
    expect(rationalFps(29.97)).toEqual({ num: 30000, den: 1001 })
    expect(rationalFps(25)).toEqual({ num: 25, den: 1 })
  })

  it('can keep its positions somewhere else later, unchanged', () => {
    const kept = new Map<string, string>()
    setPlayheadBackend({ load: (k) => kept.get(k) ?? null, save: (k, v) => void kept.set(k, v) })
    writePlayhead(playheadKey('a', 'v'), 2, 24)
    expect(kept.size).toBe(1)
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

import { frameToSeconds, recordFrameAt } from '../cue-sheet'

describe('record frames at the shared time (fork)', () => {
  const imp = { fps: 23.976, start_frame: 86400 }
  it('comes back to the same record frame, at edges, with a nudge and a source base', () => {
    for (const f of [86420, 86421, 190_000, 190_001]) {
      for (const off of [0, -3, 12]) {
        const t = frameToSeconds(f + off, imp) + 0.5 / 23.976
        expect(recordFrameAt(t, imp, null, off)).toBe(f)
      }
      const base = { fps: 24000 / 1001, startFrames: 86390, sync: 2 }
      const t2 = frameToSeconds(f, imp, base) + 0.5 / base.fps
      expect(recordFrameAt(t2, imp, base)).toBe(f)
    }
  })
})

import { newToOldExact } from '../gang'

describe('carrying the playhead to the older cut (fork)', () => {
  const sync: [number, number, number][] = [[100, 200, 90], [250, 300, 200]]
  it('maps a frame only where the change map pairs it', () => {
    expect(newToOldExact(sync, 100)).toBe(90)
    expect(newToOldExact(sync, 199)).toBe(189)
    expect(newToOldExact(sync, 200)).toBeNull()
    expect(newToOldExact(sync, 260)).toBe(210)
    expect(newToOldExact(undefined, 5)).toBeNull()
  })
})
