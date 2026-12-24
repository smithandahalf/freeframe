import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { holdSeeks, showsNextSegment } from '../hold-seek'

const ranges = (...r: [number, number][]) =>
  ({ length: r.length, start: (i: number) => r[i][0], end: (i: number) => r[i][1] }) as TimeRanges

describe('showsNextSegment', () => {
  it('the last frame of a segment not loaded, with the next one there', () => {
    expect(showsNextSegment(ranges([4, 12]), 95.5 / 24)).toBe(true)
    expect(showsNextSegment(ranges([0, 2], [4, 12]), 95.5 / 24)).toBe(true)
  })
  it('not what is loaded, what the engine waits for by itself, nor a small hole', () => {
    expect(showsNextSegment(ranges([2, 12]), 95.5 / 24)).toBe(false)
    expect(showsNextSegment(ranges([4, 12]), 2.5)).toBe(false)
    expect(showsNextSegment(ranges([0, 3.947], [4.01, 12]), 95.5 / 24)).toBe(false)
    expect(showsNextSegment(ranges([0, 2]), 95.5 / 24)).toBe(false)
    expect(showsNextSegment(ranges(), 1)).toBe(false)
  })
})

const T = 95.5 / 24
const proto = HTMLMediaElement.prototype
const real = (['currentTime', 'play', 'pause'] as const).map((n) => [n, Object.getOwnPropertyDescriptor(proto, n)!] as const)
const state = { time: 8, asks: [] as number[], seeking: false, paused: true, plays: 0, buffered: ranges([4, 12]) }

function setup() {
  const v = document.createElement('video')
  Object.defineProperties(v, {
    paused: { get: () => state.paused },
    readyState: { get: () => 4 },
    buffered: { get: () => state.buffered },
  })
  const events: string[] = []
  v.addEventListener('seeking', () => events.push(`seeking ${v.currentTime}`))
  let buffered = () => {}
  // Segments of two seconds: the ones wholly in what's playable, or said to be in.
  const segments = new Set<number>()
  const loaded = (t: number) => segments.has(Math.floor(t / 2))
  const stop = holdSeeks(v, (fn) => {
    buffered = fn
    return () => { buffered = () => {} }
  }, loaded)
  const arrives = (...r: [number, number][]) => {
    state.buffered = ranges(...r)
    buffered()
  }
  return { v, events, stop, arrives, segments }
}

describe('holdSeeks', () => {
  beforeEach(() => {
    Object.assign(state, { time: 8, asks: [], seeking: false, paused: true, plays: 0, buffered: ranges([4, 12]) })
    Object.defineProperty(proto, 'currentTime', {
      configurable: true,
      get: () => state.time,
      set: (t: number) => { state.asks.push(t); state.time = t },
    })
    Object.defineProperty(proto, 'play', { configurable: true, writable: true, value: () => { state.plays++; state.paused = false; return Promise.resolve() } })
    Object.defineProperty(proto, 'pause', { configurable: true, writable: true, value: () => { state.paused = true } })
  })
  afterEach(() => {
    for (const [n, d] of real) Object.defineProperty(proto, n, d)
    vi.useRealTimers()
  })

  it('keeps the seek from the engine until its segment is in, and is a seek under way meanwhile', async () => {
    const { v, events, arrives } = setup()
    v.currentTime = T
    expect([v.currentTime, v.seeking, state.asks]).toEqual([T, true, []])
    await Promise.resolve()
    expect(events).toEqual([`seeking ${T}`])
    arrives([4, 14]) // more of what's ahead: not it
    expect(state.asks).toEqual([])
    arrives([2, 14])
    expect(state.asks).toEqual([T])
    expect(v.seeking).toBe(false)
  })
  it("not for a loaded segment's first frame, whose sound starts a little later", () => {
    const { v, segments } = setup()
    state.buffered = ranges([4.02, 12])
    segments.add(2)
    v.currentTime = 4.01
    expect(state.asks).toEqual([4.01])
    // The one before isn't there: held.
    v.currentTime = 3.99
    expect(state.asks).toEqual([4.01])
    expect(v.seeking).toBe(true)
  })
  it('leaves every other seek alone', () => {
    const { v } = setup()
    v.currentTime = 9
    v.currentTime = 1
    state.paused = false
    v.currentTime = T
    expect(state.asks).toEqual([9, 1, T])
  })
  it('the latest seek wins', async () => {
    const { v, arrives } = setup()
    v.currentTime = T
    v.currentTime = 9
    expect(state.asks).toEqual([9])
    arrives([2, 14])
    expect(state.asks).toEqual([9])
    state.buffered = ranges([4, 12])
    v.currentTime = T
    v.currentTime = 94.5 / 24
    await Promise.resolve()
    arrives([2, 14])
    expect(state.asks).toEqual([9, 94.5 / 24])
  })
  it('play waits for the frame, and pause takes it back', async () => {
    const { v, arrives } = setup()
    v.currentTime = T
    const played = v.play()
    expect(state.plays).toBe(0)
    arrives([2, 14])
    expect(state.plays).toBe(0)
    v.dispatchEvent(new Event('seeked'))
    await played
    expect([state.asks, state.plays]).toEqual([[T], 1])

    state.paused = true
    state.buffered = ranges([4, 12])
    v.currentTime = T
    const stopped = v.play()
    v.pause()
    await expect(stopped).rejects.toThrow()
    arrives([2, 14])
    v.dispatchEvent(new Event('seeked'))
    expect(state.plays).toBe(1)
  })
  it("doesn't wait for a segment that never comes", () => {
    vi.useFakeTimers()
    const { v } = setup()
    v.currentTime = T
    vi.advanceTimersByTime(8000)
    expect(state.asks).toEqual([T])
  })
  it('comes off cleanly, on top of another stand-in for the time too', () => {
    const v = document.createElement('video')
    Object.defineProperty(v, 'currentTime', { configurable: true, get: () => 5, set: () => {} })
    const stop = holdSeeks(v, () => () => {}, () => false)
    stop()
    expect(v.currentTime).toBe(5)
    for (const n of ['play', 'pause', 'seeking']) expect(Object.getOwnPropertyDescriptor(v, n)).toBeUndefined()
  })
})
