import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const engine = { webkit: true }
vi.mock('@/lib/hls-bandwidth', () => ({ isWebKitOnly: () => engine.webkit }))

import { keepSeeks } from '../keep-seeks'

/** A video whose engine is ours to misbehave with. */
const state = { time: 0, asks: [] as number[], seeking: false, paused: true, ready: 4, duration: 100 }
const real = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime')!

function video() {
  const v = document.createElement('video')
  Object.defineProperties(v, {
    seeking: { get: () => state.seeking },
    paused: { get: () => state.paused },
    readyState: { get: () => state.ready },
    duration: { get: () => state.duration },
  })
  return v
}
/** The seek finishes, at `t`. */
function land(v: HTMLVideoElement, t: number) {
  state.time = t
  state.seeking = false
  v.dispatchEvent(new Event('seeked'))
}

describe('keepSeeks', () => {
  beforeEach(() => {
    engine.webkit = true
    Object.assign(state, { time: 0, asks: [], seeking: false, paused: true, ready: 4, duration: 100 })
    Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {
      configurable: true,
      get: () => state.time,
      set: (t: number) => {
        state.asks.push(t)
        state.time = t
        state.seeking = true
      },
    })
  })
  afterEach(() => {
    Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', real)
  })

  it('asks again for a seek the engine lost', () => {
    const v = video()
    const stop = keepSeeks(v)
    v.currentTime = 51.5 / 24
    v.currentTime = 52.5 / 24
    land(v, 51.5 / 24)
    expect(state.asks).toEqual([51.5 / 24, 52.5 / 24, 52.5 / 24])
    land(v, 52.5 / 24)
    expect(state.asks).toHaveLength(3)
    stop()
  })

  it('asks once, never in a loop', () => {
    const v = video()
    const stop = keepSeeks(v)
    v.currentTime = 10
    land(v, 9)
    land(v, 9)
    land(v, 9)
    expect(state.asks).toEqual([10, 10])
    stop()
  })

  it('leaves alone: a seek that landed, one with another on its way, one past the end, playback moving on', () => {
    const v = video()
    const stop = keepSeeks(v)
    v.currentTime = 10
    land(v, 10.0004)
    v.currentTime = 20
    state.seeking = true
    v.dispatchEvent(new Event('seeked'))
    land(v, 20)
    v.currentTime = 400
    land(v, 100)
    v.currentTime = 30
    state.paused = false
    land(v, 30.05)
    expect(state.asks).toEqual([10, 20, 400, 30])
    stop()
  })

  it('forgets a seek once the stream is taken off, and leaves the element as it was', () => {
    const v = video()
    const stop = keepSeeks(v)
    v.currentTime = 10
    v.dispatchEvent(new Event('emptied'))
    land(v, 0)
    expect(state.asks).toEqual([10])
    stop()
    expect(Object.prototype.hasOwnProperty.call(v, 'currentTime')).toBe(false)
  })

  it('reports paused targets including zero in Chrome shot players without retrying seeks', () => {
    engine.webkit = false
    const v = video()
    const targets: number[] = []
    v.addEventListener('ff-paused-seek', e => targets.push((e as CustomEvent<number>).detail))
    const stop = keepSeeks(v, true)
    v.currentTime = 12
    land(v, 10)
    state.ready = 0
    v.currentTime = 0
    expect(state.asks).toEqual([12, 0])
    expect(targets).toEqual([12, 0])
    stop()
    expect(Object.hasOwn(v, 'currentTime')).toBe(false)
  })

  it("isn't there in Chrome", () => {
    engine.webkit = false
    const v = video()
    keepSeeks(v)
    expect(Object.prototype.hasOwnProperty.call(v, 'currentTime')).toBe(false)
  })
})
