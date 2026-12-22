import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cancelPause, isPausing, pausePicture, playPicture, setPictureRate, waitForFrame } from '@/lib/pause-picture'

const SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)'
const CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'
const f24 = { num: 24, den: 1 }

function video(at: number) {
  const started = performance.now()
  const v = {
    paused: false,
    seeking: false,
    ended: false,
    playbackRate: 1,
    stoppedAt: null as number | null,
    get currentTime() {
      return v.stoppedAt ?? at + (performance.now() - started) / 1000
    },
    pause: vi.fn(() => {
      v.stoppedAt ??= v.currentTime
      v.paused = true
    }),
    play: vi.fn(async () => {}),
  }
  return v
}
const el = (v: ReturnType<typeof video>) => v as unknown as HTMLVideoElement

let ua: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  vi.useFakeTimers()
  ua = vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(SAFARI)
})
afterEach(() => {
  ua.mockRestore()
  vi.useRealTimers()
})

describe('waitForFrame', () => {
  it('nothing for the first half of a 24 fps frame, then up to its end', () => {
    for (const p of [0, 0.1, 0.3, 0.5]) expect(waitForFrame((100 + p) / 24, f24, 1, 1 / 60)).toBe(0)
    for (const p of [0.6, 0.72, 0.84, 0.99]) {
      const t = (100 + p) / 24
      const w = waitForFrame(t, f24, 1, 1 / 60)
      expect(w).toBeGreaterThan(0)
      expect(w).toBeLessThan(0.032)
      expect(Math.floor((t + w) * 24)).toBe(101) // the next frame,
      expect(((t + w) * 24) % 1).toBeGreaterThan(0.2) // clear of its start
      expect(((t + w) * 24) % 1).toBeLessThan(0.35) // and of its end
    }
  })
  it('at every rate, never longer than two refreshes; none where frames are as short as the refresh', () => {
    for (const r of [{ num: 24000, den: 1001 }, { num: 25, den: 1 }, { num: 30000, den: 1001 }]) {
      for (let p = 0; p < 1; p += 0.01) expect(waitForFrame(((50 + p) * r.den) / r.num, r, 1, 1 / 60)).toBeLessThan(0.0334)
    }
    for (const r of [{ num: 60000, den: 1001 }, { num: 50, den: 1 }]) {
      for (let p = 0; p < 1; p += 0.01) expect(waitForFrame(((50 + p) * r.den) / r.num, r, 1, 1 / 60)).toBe(0)
    }
  })
  it('a faster screen leaves less to wait for', () => {
    expect(waitForFrame(100.7 / 24, f24, 1, 1 / 60)).toBeGreaterThan(0)
    expect(waitForFrame(100.7 / 24, f24, 1, 1 / 120)).toBe(0)
  })
})

describe('pausePicture in Safari', () => {
  it('early in a frame: at once', () => {
    const v = video(100.2 / 24)
    setPictureRate(el(v), 24)
    pausePicture(el(v))
    expect(v.pause).toHaveBeenCalledTimes(1)
  })
  it('late in one: inside the next, and a step waits for it', () => {
    const v = video(100.8 / 24)
    setPictureRate(el(v), 24)
    const step = vi.fn(() => expect(v.paused).toBe(true))
    pausePicture(el(v))
    pausePicture(el(v), step)
    expect(v.pause).not.toHaveBeenCalled()
    expect(isPausing(el(v))).toBe(true)
    vi.advanceTimersByTime(22)
    expect(v.pause).toHaveBeenCalledTimes(1)
    expect(step).toHaveBeenCalledTimes(1)
    expect(Math.floor(v.currentTime * 24)).toBe(101)
  })
  it('play, or a seek, straight after: no pause at all', () => {
    const v = video(100.8 / 24)
    setPictureRate(el(v), 24)
    pausePicture(el(v))
    void playPicture(el(v))
    vi.advanceTimersByTime(100)
    expect(v.pause).not.toHaveBeenCalled()
    pausePicture(el(v))
    cancelPause(el(v))
    vi.advanceTimersByTime(100)
    expect(isPausing(el(v))).toBe(false)
  })
  it('its rate not known: at once', () => {
    const v = video(100.8 / 24)
    pausePicture(el(v))
    expect(v.pause).toHaveBeenCalledTimes(1)
  })
})

it('in Chrome: always at once', () => {
  ua.mockReturnValue(CHROME)
  const v = video(100.8 / 24)
  setPictureRate(el(v), 24)
  pausePicture(el(v))
  expect(v.pause).toHaveBeenCalledTimes(1)
})
