import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const engine = { webkit: true }
vi.mock('@/lib/hls-bandwidth', () => ({ isWebKitOnly: () => engine.webkit }))

import { redrawSeeks } from '../redraw-seeks'

/** A player that goes on showing its old picture after a seek, until asked again. */
function setup() {
  const s = { time: 0.4, paused: true, seeking: false, asks: [] as number[], cbs: [] as ((n: number, m: { mediaTime: number }) => void)[], rafs: [] as FrameRequestCallback[] }
  const v = document.createElement('video')
  Object.defineProperties(v, {
    currentTime: { get: () => s.time, set: (t: number) => { s.asks.push(t); s.time = t; s.seeking = true; v.dispatchEvent(new Event('seeking')) } },
    paused: { get: () => s.paused },
    seeking: { get: () => s.seeking },
    played: { get: () => ({ length: 0 }) },
    requestVideoFrameCallback: { value: (cb: (n: number, m: { mediaTime: number }) => void) => s.cbs.push(cb) },
    cancelVideoFrameCallback: { value: () => { s.cbs = [] } },
  })
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => s.rafs.push(cb))
  vi.stubGlobal('cancelAnimationFrame', () => { s.rafs = [] })
  const refresh = (n = 1) => { for (let i = 0; i < n; i++) { const due = s.rafs; s.rafs = []; due.forEach((f) => f(0)) } }
  const draws = (mediaTime: number) => { const due = s.cbs; s.cbs = []; due.forEach((f) => f(0, { mediaTime })) }
  const land = () => { s.seeking = false; v.dispatchEvent(new Event('seeked')) }
  const play = () => { s.paused = false; v.dispatchEvent(new Event('play')) }
  const stop = redrawSeeks(v)
  return { s, v, refresh, draws, land, play, stop }
}

describe("Safari's own player, the first jump after playing", () => {
  beforeEach(() => { engine.webkit = true })
  afterEach(() => { vi.unstubAllGlobals() })

  it('is asked for again, inside the same frame, once the old picture is reported', () => {
    const { s, v, refresh, draws, land, play } = setup()
    play()
    draws(0.4171)
    s.paused = true
    v.currentTime = 2.5234
    land()
    refresh(3)
    expect(s.asks).toEqual([2.5234])
    draws(0.4171)
    refresh(2)
    expect(s.asks.length).toBe(2)
    expect(s.asks[1] - 2.5234).toBeCloseTo(0.0015)
    // Drawn now; and the next jump is left alone.
    land()
    draws(2.5025)
    refresh(20)
    expect(s.asks.length).toBe(2)
    v.currentTime = 5
    land()
    refresh(20)
    expect(s.asks.length).toBe(3)
  })

  it('a step of one frame too, at a high rate', () => {
    const { s, v, refresh, draws, land, play } = setup()
    play()
    draws(0.4338)
    s.paused = true
    v.currentTime = 0.4588
    land()
    draws(0.4338)
    refresh(5)
    expect(s.asks.length).toBe(2)
  })

  it('nothing reported: asked twice more at most, the second time later', () => {
    const { s, v, refresh, land, play } = setup()
    play()
    s.paused = true
    v.currentTime = 2.5
    land()
    refresh(20)
    expect(s.asks.length).toBe(2)
    land()
    refresh(20)
    expect(s.asks.length).toBe(2)
    refresh(20)
    expect(s.asks.length).toBe(3)
    expect(s.asks[2]).toBeCloseTo(2.5, 6)
    land()
    refresh(80)
    expect(s.asks.length).toBe(3)
  })

  it('never without having played, nor playing, nor over a newer jump', () => {
    const { s, v, refresh, draws, land, play } = setup()
    v.currentTime = 2.5
    land()
    refresh(20)
    expect(s.asks).toEqual([2.5])
    play()
    s.paused = true
    v.currentTime = 3
    land()
    refresh(2)
    v.currentTime = 4
    draws(0.4)
    refresh(20)
    expect(s.asks).toEqual([2.5, 3, 4])
    land()
    play()
    refresh(20)
    expect(s.asks).toEqual([2.5, 3, 4])
  })

  it("isn't there in other browsers", () => {
    engine.webkit = false
    const { s, v, refresh, land, play } = setup()
    play()
    s.paused = true
    v.currentTime = 2.5
    land()
    refresh(20)
    expect(s.asks).toEqual([2.5])
  })
})
