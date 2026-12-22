import { describe, expect, it } from 'vitest'
import { attachFrameGuard, presentsWrongFrame, REPRESENT_AFTER } from '@/lib/frame-guard'

/**
 * A paused element as hls.js leaves it: setting currentTime fires seeking,
 * then seeked; requestVideoFrameCallback reports the frame then presented,
 * which `present` decides; `buffered` is what's in.
 */
function fakeVideo() {
  const listeners: Record<string, Set<() => void>> = {}
  const frames: ((now: number, meta: { mediaTime: number }) => void)[] = []
  let time = 0
  const v = {
    paused: true,
    seeking: false,
    ranges: [] as [number, number][],
    seeks: [] as number[],
    present: (t: number) => t,
    get currentTime() {
      return time
    },
    set currentTime(t: number) {
      time = t
      v.seeks.push(t)
      v.seeking = true
      fire('seeking')
    },
    get buffered() {
      const r = v.ranges
      return { length: r.length, start: (i: number) => r[i][0], end: (i: number) => r[i][1] }
    },
    addEventListener: (e: string, fn: () => void) => (listeners[e] ??= new Set()).add(fn),
    removeEventListener: (e: string, fn: () => void) => listeners[e]?.delete(fn),
    requestVideoFrameCallback: (cb: (now: number, meta: { mediaTime: number }) => void) => frames.push(cb),
    cancelVideoFrameCallback: () => {},
    /** The seek's frame is presented before `seeked` fires (Chromium and WebKit both can). */
    finishSeekFrameFirst() {
      const pending = frames.splice(0)
      for (const cb of pending) cb(0, { mediaTime: v.present(time) })
      v.seeking = false
      fire('seeked')
    },
    /** The browser finishes the seek and presents a frame. */
    finishSeek() {
      v.seeking = false
      fire('seeked')
      const pending = frames.splice(0)
      for (const cb of pending) cb(0, { mediaTime: v.present(time) })
    },
  }
  function fire(e: string) {
    for (const fn of [...(listeners[e] ?? [])]) fn()
  }
  return v
}

// The display's refreshes, by hand.
let rafs: (() => void)[] = []
globalThis.requestAnimationFrame = ((cb: () => void) => rafs.push(cb)) as unknown as typeof requestAnimationFrame
globalThis.cancelAnimationFrame = (() => {}) as typeof cancelAnimationFrame
/** n display refreshes with no new frame. */
function refresh(n = 5) {
  for (let i = 0; i < n; i++) {
    const due = rafs
    rafs = []
    for (const cb of due) cb()
  }
}

function setup() {
  const v = fakeVideo()
  const buffered = new Set<() => void>()
  const g = attachFrameGuard(v as unknown as HTMLVideoElement, {
    onBuffered: (fn) => {
      buffered.add(fn)
      return () => buffered.delete(fn)
    },
  })
  const arrive = (range: [number, number]) => {
    v.ranges.push(range)
    for (const fn of [...buffered]) fn()
  }
  return { v, g, arrive, buffered }
}

// 24 fps; segment 2 (2-4 s) is buffered, segment 1 (0-2 s) isn't.
const mid = (f: number) => (f + 0.5) / 24
const nextKeyframe = (t: number) => (t < 2 ? 2 : t)

describe('presentsWrongFrame', () => {
  it('is wrong when the frame starts after the time, or well before it', () => {
    expect(presentsWrongFrame(46 / 24, mid(46))).toBe(false)
    expect(presentsWrongFrame(2, mid(46))).toBe(true)
    expect(presentsWrongFrame(0, 1.5)).toBe(true)
  })
})

describe('attachFrameGuard', () => {
  it('re-presents the time asked for once its segment is in, and only then', () => {
    const { v, g, arrive } = setup()
    v.ranges = [[2, 4]]
    v.present = nextKeyframe
    v.currentTime = mid(46)
    v.finishSeek()
    expect(g.stats).toMatchObject({ checked: 1, wrong: 1, corrected: 0 })
    expect(v.seeks).toEqual([mid(46)]) // nothing until the data is there
    v.present = (t) => Math.floor(t * 24) / 24
    arrive([0, 2])
    expect(v.seeks).toEqual([mid(46), mid(46) + REPRESENT_AFTER]) // the same frame, 0.1 ms on
    v.finishSeek()
    expect(g.stats).toMatchObject({ checked: 2, wrong: 1, corrected: 1, gaveUp: 0 })
  })

  it('leaves a right frame alone', () => {
    const { v, g, arrive } = setup()
    v.ranges = [[0, 4]]
    v.present = (t) => Math.floor(t * 24) / 24
    v.currentTime = mid(46)
    v.finishSeek()
    arrive([4, 6])
    expect(v.seeks).toEqual([mid(46)])
    expect(g.stats).toMatchObject({ checked: 1, wrong: 0, corrected: 0 })
  })

  it('never corrects over a newer seek', () => {
    const { v, arrive } = setup()
    v.ranges = [[2, 4]]
    v.present = nextKeyframe
    v.currentTime = mid(46)
    v.finishSeek() // wrong, waiting for segment 1
    v.present = (t) => Math.floor(t * 24) / 24
    v.currentTime = mid(60) // the user moved on (buffered, right frame)
    v.finishSeek()
    arrive([0, 2])
    expect(v.seeks).toEqual([mid(46), mid(60)])
  })

  it('drops a correction when the picture is played on or the time moved', () => {
    const { v, arrive } = setup()
    v.ranges = [[2, 4]]
    v.present = nextKeyframe
    v.currentTime = mid(46)
    v.finishSeek()
    v.paused = false
    arrive([0, 2])
    expect(v.seeks).toEqual([mid(46)])
  })

  it('tries once: still wrong after the correction, it gives up (no loop)', () => {
    const { v, g, arrive } = setup()
    v.ranges = [[2, 4]]
    v.present = nextKeyframe
    v.currentTime = mid(46)
    v.finishSeek()
    v.present = () => 3 // a browser that never gets it right
    arrive([0, 2])
    v.finishSeek()
    arrive([4, 6])
    expect(v.seeks).toEqual([mid(46), mid(46) + REPRESENT_AFTER])
    expect(g.stats).toMatchObject({ wrong: 2, corrected: 1, gaveUp: 1 })
  })

  it('under rapid scrubbing checks only the last seek', () => {
    const { v, g, arrive } = setup()
    v.ranges = [[2, 4]]
    v.present = nextKeyframe
    for (let f = 70; f > 40; f--) v.currentTime = mid(f) // no seeked in between
    v.finishSeek() // only the last one finishes
    expect(g.stats.checked).toBe(1)
    v.present = (t) => Math.floor(t * 24) / 24
    arrive([0, 2])
    expect(v.seeks.at(-1)).toBe(mid(41) + REPRESENT_AFTER)
    expect(v.seeks.length).toBe(31)
  })

  it('judges the frame even when it was presented before seeked', () => {
    const { v, g, arrive } = setup()
    v.ranges = [[2, 4]]
    v.present = nextKeyframe
    v.currentTime = mid(46)
    v.finishSeekFrameFirst()
    // Not judged until the display has refreshed with nothing newer coming.
    expect(g.stats.checked).toBe(0)
    refresh()
    expect(g.stats).toMatchObject({ checked: 1, wrong: 1 })
    v.present = (t) => Math.floor(t * 24) / 24
    arrive([0, 2])
    expect(v.seeks).toEqual([mid(46), mid(46) + REPRESENT_AFTER])
    v.finishSeekFrameFirst()
    refresh()
    expect(g.stats).toMatchObject({ checked: 2, wrong: 1, corrected: 1, gaveUp: 0 })
  })

  it('a frame presented just after seeked is judged, not the one before', () => {
    const { v, g } = setup()
    v.ranges = [[0, 4]]
    v.present = (t) => Math.floor(t * 24) / 24
    v.currentTime = mid(10)
    v.finishSeek()
    expect(g.stats).toMatchObject({ checked: 1, wrong: 0 })
    refresh()
    expect(g.stats.checked).toBe(1)
  })

  it('stops listening when detached', () => {
    const { v, g, buffered } = setup()
    g.detach()
    expect(buffered.size).toBe(0)
    v.ranges = [[2, 4]]
    v.present = nextKeyframe
    v.currentTime = mid(46)
    v.finishSeek()
    expect(g.stats.checked).toBe(0)
  })
})
