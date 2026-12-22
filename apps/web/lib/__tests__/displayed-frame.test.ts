import { describe, expect, it } from 'vitest'
import { displayedFrame, displayedTime, timeMatchesPicture, trackDisplayedFrame } from '@/lib/displayed-frame'

/** A video element with presented frames by hand (element-clock media times, as hls.js gives). */
function fakeVideo() {
  const listeners: Record<string, Set<() => void>> = {}
  let cbs: ((n: number, m: { mediaTime: number }) => void)[] = []
  const v = {
    currentTime: 0,
    paused: true,
    seeking: false,
    currentSrc: 'blob:x',
    src: 'blob:x',
    addEventListener: (e: string, fn: () => void) => (listeners[e] ??= new Set()).add(fn),
    removeEventListener: (e: string, fn: () => void) => listeners[e]?.delete(fn),
    requestVideoFrameCallback: (cb: (n: number, m: { mediaTime: number }) => void) => cbs.push(cb),
    cancelVideoFrameCallback: () => {},
    present(mediaTime: number) {
      const due = cbs
      cbs = []
      for (const cb of due) cb(0, { mediaTime })
    },
    fire(e: string) {
      for (const fn of [...(listeners[e] ?? [])]) fn()
    },
  }
  return v
}
const el = (v: ReturnType<typeof fakeVideo>) => v as unknown as HTMLVideoElement

describe('displayedFrame', () => {
  it('is the frame presented, not the frame the time is in (a pause between frames)', () => {
    const v = fakeVideo()
    trackDisplayedFrame(el(v))
    v.paused = false
    v.present(61 / 25)
    v.currentTime = 60.94 / 25 // paused a little before the picture's frame
    v.paused = true
    expect(displayedFrame(el(v), 25)).toBe(61)
    expect(displayedTime(el(v), 25)).toBeCloseTo(61.5 / 25, 9)
    expect(timeMatchesPicture(el(v), 25)).toBe(false)
  })

  it("rounds a presented frame's start to the nearest frame (Chrome's microseconds)", () => {
    const v = fakeVideo()
    trackDisplayedFrame(el(v))
    v.present(Math.floor((48 / 24) * 1e6 - 1) / 1e6) // a hair before frame 48
    expect(displayedFrame(el(v), 24)).toBe(48)
  })

  it('after a seek, the seek decides until a frame is presented for it', () => {
    const v = fakeVideo()
    trackDisplayedFrame(el(v))
    v.present(10 / 24)
    v.seeking = true
    v.currentTime = 100.5 / 24
    v.fire('seeking')
    expect(displayedFrame(el(v), 24)).toBe(100) // mid-seek: the target
    v.present(10 / 24) // the old picture presented again mid-seek: ignored
    v.seeking = false
    expect(displayedFrame(el(v), 24)).toBe(100)
    v.present(100 / 24)
    expect(displayedFrame(el(v), 24)).toBe(100)
  })

  it('without frame callbacks, the frame the time is in, as before', () => {
    const v = { currentTime: 4.1875, seeking: false } as unknown as HTMLVideoElement
    expect(displayedFrame(v, 24)).toBe(100)
  })

  it('works at every rate, from the exact rate (23.976 is 24000/1001)', () => {
    for (const [fps, n] of [[24000 / 1001, 1000], [24, 1000], [25, 1000], [30000 / 1001, 1000], [30, 1000], [60000 / 1001, 1000], [60, 1000]] as const) {
      const v = fakeVideo()
      trackDisplayedFrame(el(v))
      v.present(n / fps)
      expect(displayedFrame(el(v), fps)).toBe(n)
    }
  })

  it('tells its listener when the picture changes while paused, and stops when released', () => {
    const v = fakeVideo()
    let told = 0
    const release = trackDisplayedFrame(el(v), () => told++)
    v.paused = true
    v.present(3 / 24)
    expect(told).toBe(1)
    release()
    v.present(4 / 24)
    expect(told).toBe(1)
  })
})
