import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { __resetPlaySection, playSection } from '../play-section'

const FPS = 25
/** How long the page takes from one refresh to the next, ms. */
const page = { gap: 16 }
const real = { requestAnimationFrame: globalThis.requestAnimationFrame, cancelAnimationFrame: globalThis.cancelAnimationFrame }
const last = (f: number) => (f + 0.5) / FPS

/** A player that plays by the clock and says nothing of its frames, so only
 *  the clock can stop it: what's left when the page is held up. */
function player() {
  const v = new EventTarget() as unknown as HTMLVideoElement
  let t = 0
  let since: number | null = null
  const now = () => (since === null ? t : t + (performance.now() - since) / 1000)
  let left: number | null = null
  Object.defineProperties(v, {
    currentTime: {
      get: now,
      set: (x: number) => {
        t = x
        if (since !== null) since = performance.now()
        setTimeout(() => v.dispatchEvent(new Event('seeked')), 5)
      },
    },
    paused: { get: () => since === null },
    seeking: { get: () => false },
    currentSrc: { get: () => 'blob:x' },
    playbackRate: { value: 1 },
    buffered: { get: () => ({ length: 1, start: () => 0, end: () => 100 }) },
  })
  v.play = () => {
    since = performance.now()
    return Promise.resolve()
  }
  v.pause = () => {
    if (since === null) return
    left = t = now()
    since = null
    setTimeout(() => v.dispatchEvent(new Event('pause')), 0)
  }
  return { v, stoppedAt: () => left }
}

describe('the end of a shot, on a page that has been held up (Chrome)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    page.gap = 16
    // (jsdom's own reads as Safari's engine, which has its own way.)
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Macintosh) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36')
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), page.gap)) as unknown as typeof requestAnimationFrame
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id)
  })
  afterEach(() => {
    __resetPlaySection()
    vi.restoreAllMocks()
    vi.useRealTimers()
    Object.assign(globalThis, real)
  })

  const play = (a: number, b: number) => {
    const p = player()
    playSection(p.v, (t) => (p.v.currentTime = t), a / FPS, b / FPS, FPS)
    vi.advanceTimersByTime(3000)
    return { stopped: p.stoppedAt()!, rest: p.v.currentTime }
  }

  it('keeping up: it stops within two frames of the end, on the last frame', () => {
    const { stopped, rest } = play(150, 190)
    expect(stopped > 187.9 / FPS && stopped < 190 / FPS).toBe(true)
    expect(rest).toBeCloseTo(last(189), 5)
  })

  it('a shot of five frames plays, however long the page has been open', () => {
    vi.advanceTimersByTime(60_000)
    const { stopped, rest } = play(150, 155)
    expect(stopped > 152.9 / FPS).toBe(true)
    expect(rest).toBeCloseTo(last(154), 5)
  })

  it('held up lately: it stops sooner by as much, and still rests on the last frame', () => {
    const before = play(150, 190).stopped
    page.gap = 160
    const { stopped, rest } = play(150, 190)
    expect(before - stopped > 0.08 && before - stopped < 0.16).toBe(true)
    expect(rest).toBeCloseTo(last(189), 5)
  })

  it('never by more than a fifth of a second', () => {
    const before = play(150, 190).stopped
    page.gap = 700
    const { stopped } = play(150, 190)
    expect(before - stopped < 0.235).toBe(true)
  })

  it("a page that only refreshes 30 times a second isn't taken for one that's held up", () => {
    const before = play(150, 190).stopped
    page.gap = 34
    expect(Math.abs(play(150, 190).stopped - before) < 0.005).toBe(true)
  })
})
