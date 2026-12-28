import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { shuttle, stopShuttle } from '../shuttle'

let now = 0
let frames: { id: number; fn: (t: number) => void }[] = []
let ids = 0

/** A paused video whose seeks take `delay` ms. */
function video(delay: number, at = 8) {
  let time = at
  let until = 0
  const v = {
    delay,
    seeks: 0,
    paused: true,
    isConnected: true,
    currentSrc: 'film',
    error: null,
    playbackRate: 1,
    get currentTime() { return time },
    set currentTime(t: number) { time = t; until = now + v.delay; v.seeks++ },
    get seeking() { return now < until },
    pause() { v.paused = true },
    play() { v.paused = false; return Promise.resolve() },
  }
  return v
}
const as = (...v: ReturnType<typeof video>[]) => v as unknown as HTMLVideoElement[]
function run(ms: number, each = 16) {
  const end = now + ms
  while (now < end) {
    now += each
    const due = frames
    frames = []
    for (const f of due) f.fn(now)
  }
}

describe('J in the tools', () => {
  beforeEach(() => {
    now = 1000
    frames = []
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    vi.stubGlobal('requestAnimationFrame', (fn: (t: number) => void) => { frames.push({ id: ++ids, fn }); return ids })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames = frames.filter((f) => f.id !== id) })
  })
  afterEach(() => {
    stopShuttle()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  for (const delay of [0, 20, 100]) {
    it(`goes back a second in a second, then faster, with seeks taking ${delay} ms`, () => {
      const v = video(delay)
      shuttle(as(v), -1)
      run(1000)
      expect(Math.abs(v.currentTime - 7)).toBeLessThan(0.15)
      const at = v.currentTime
      shuttle(as(v), -1)
      run(1000)
      expect(Math.abs(at - 2 - v.currentTime)).toBeLessThan(0.3)
      shuttle(as(v), 0)
      const rest = v.currentTime
      run(500)
      expect(v.currentTime).toBe(rest)
    })
  }
  it('moves two pictures together, waiting for the slower', () => {
    const a = video(20)
    const b = video(90, 20)
    shuttle(as(a, b), -1)
    run(1000)
    expect(a.currentTime).toBeLessThan(7.2)
    expect(a.currentTime - 8).toBeCloseTo(b.currentTime - 20)
    expect(a.seeks).toBe(b.seeks)
  })
  it('stops at the start, both there', () => {
    const a = video(20, 0.2)
    const b = video(20, 0.5)
    shuttle(as(a, b), -1)
    run(1500)
    expect([a.currentTime, b.currentTime]).toEqual([0, 0])
    expect(frames).toHaveLength(0)
  })
  it('L takes over from J', () => {
    const v = video(20)
    shuttle(as(v), -1)
    run(200)
    shuttle(as(v), 1)
    const at = v.currentTime
    run(300)
    expect([v.paused, v.playbackRate, v.currentTime]).toEqual([false, 1, at])
  })
  it('leaves a video that was moved, played, closed or given another film', () => {
    for (const take of [
      (v: ReturnType<typeof video>) => { v.currentTime = 5 },
      (v: ReturnType<typeof video>) => { void v.play() },
      (v: ReturnType<typeof video>) => { v.isConnected = false },
      (v: ReturnType<typeof video>) => { v.currentSrc = 'other' },
    ]) {
      const v = video(20)
      shuttle(as(v), -1)
      run(200)
      take(v)
      const [at, paused] = [v.currentTime, v.paused]
      run(500)
      expect([v.currentTime, v.paused]).toEqual([at, paused])
    }
  })
  it("doesn't leap after a long hold-up", () => {
    const v = video(0)
    shuttle(as(v), -1)
    run(100)
    const at = v.currentTime
    run(1, 5000)
    expect(at - v.currentTime).toBeCloseTo(0.5)
  })
})
