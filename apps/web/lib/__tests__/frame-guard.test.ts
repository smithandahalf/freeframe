import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { attachFrameGuard, expectShotEnd, presentsWrongFrame, REPRESENT_AFTER, REPRESENT_AFTER_WEBKIT } from '@/lib/frame-guard'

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
    fire,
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
    /** As WebKit with a seek made while paused: done, and no frame reported. */
    finishSeekSilently() {
      v.seeking = false
      fire('seeked')
    },
  }
  function fire(e: string) {
    for (const fn of [...(listeners[e] ?? [])]) fn()
  }
  return v
}

const CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'
const SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15'
const realUA = navigator.userAgent
const browser = (ua: string) => Object.defineProperty(window.navigator, 'userAgent', { configurable: true, get: () => ua })
beforeEach(() => browser(CHROME))
afterEach(() => browser(realUA))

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
  it.each([0, REPRESENT_AFTER])('corrects a shot four frames early, including after a %s s refresh', (offset) => {
    const { v, g } = setup()
    v.ranges = [[0, 10]]
    expectShotEnd(v as unknown as HTMLVideoElement, mid(131), 131 / 24)
    v.present = () => 127 / 24
    v.currentTime = mid(130)
    v.finishSeek()
    expect(g.stats.corrected).toBe(0)
    const target = mid(131) + offset
    v.currentTime = target
    v.finishSeek()
    expect(v.seeks).toEqual([mid(130), target, target + REPRESENT_AFTER])
    v.present = () => 131 / 24
    v.finishSeek()
    expect(g.stats).toMatchObject({ corrected: 1, gaveUp: 0 })
  })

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

  describe('in WebKit, which reports no frame for a seek made while paused', () => {
    beforeEach(() => browser(SAFARI))

    it('returns to the original time once if an immediate correction still showed the old frame', () => {
      const { v, g } = setup()
      v.ranges = [[0, 4]]
      v.present = () => 0
      v.currentTime = mid(60)
      v.finishSeek()
      v.finishSeek()
      refresh(2)
      v.finishSeek()
      refresh(10)
      expect(v.seeks).toEqual([mid(60), mid(60) + REPRESENT_AFTER_WEBKIT, mid(60)])
      expect(g.stats.gaveUp).toBe(1)
      g.detach()
    })

    it('keeps the pending redraw across a duplicate no-op seek', () => {
      const { v, g } = setup()
      v.ranges = [[0, 4]]
      v.present = () => 0
      v.currentTime = mid(60)
      v.finishSeek()
      v.finishSeek()
      v.currentTime = mid(60) + REPRESENT_AFTER_WEBKIT
      v.finishSeekSilently()
      refresh(2)
      expect(v.currentTime).toBe(mid(60))
      g.detach()
    })

    it.each(['new seek', 'play', 'detach', 'unchanged'])('bounds clock echo retries on %s', action => {
      const { v, g } = setup()
      v.ranges = [[0, 4]]
      v.currentTime = mid(60)
      v.finishSeek()
      if (action === 'new seek') v.currentTime = mid(20)
      if (action === 'play') v.paused = false
      if (action === 'detach') g.detach()
      refresh(2)
      if (action === 'unchanged') {
        expect(v.currentTime).toBe(mid(60) + REPRESENT_AFTER_WEBKIT)
        v.finishSeek()
        v.finishSeek()
        refresh()
        expect(v.seeks).toHaveLength(3)
      }
      expect(v.currentTime).toBe(action === 'new seek' ? mid(20) : mid(60))
      g.detach()
    })

    it.each([0, 1, 2])('protects the final scrub target after %i refreshes', frames => {
      const { v, g } = setup()
      v.ranges = [[0, 4]]
      v.currentTime = mid(60)
      v.finishSeek()
      refresh(frames)
      v.currentTime = mid(20)
      v.finishSeek()
      refresh(2)
      expect(v.currentTime).toBe(mid(20) + REPRESENT_AFTER_WEBKIT)
      v.finishSeek()
      v.finishSeek()
      refresh()
      expect(v.seeks.slice(-3)).toEqual([mid(20), mid(20) + REPRESENT_AFTER_WEBKIT, mid(20)])
      g.detach()
    })

    it.each(['play', 'emptied', 'seek'])('drops a pending cold redraw on %s', event => {
      const { v, g, arrive } = setup()
      v.ranges = [[2, 12]]
      v.currentTime = mid(249)
      v.finishSeekSilently()
      refresh(6)
      v.currentTime = mid(45)
      arrive([0, 2])
      v.finishSeekSilently()
      refresh(4)
      if (event === 'seek') {
        v.currentTime = mid(70)
        v.finishSeekSilently()
      } else v.fire(event)
      refresh(10)
      expect(v.seeks).toEqual(event === 'seek' ? [mid(249), mid(45), mid(70)] : [mid(249), mid(45)])
      g.detach()
    })

    it('repaints a silent backward scrub when data arrived during the seek', () => {
      const { v, g, arrive } = setup()
      v.ranges = [[2, 12]]
      v.currentTime = mid(249)
      v.finishSeekSilently()
      refresh(6)
      v.currentTime = mid(45)
      arrive([0, 2])
      v.finishSeekSilently()
      refresh(6)
      expect(v.currentTime).toBe(mid(45) + REPRESENT_AFTER_WEBKIT)
      v.finishSeekSilently()
      v.finishSeekSilently()
      refresh(10)
      expect(v.seeks).toEqual([mid(249), mid(45), mid(45) + REPRESENT_AFTER_WEBKIT, mid(45)])
      g.detach()
    })

    it('asks again, once, for a seek that finished without its data', () => {
      const { v, g, arrive } = setup()
      v.ranges = [[2, 4]]
      v.currentTime = mid(46)
      v.finishSeekSilently()
      refresh()
      expect(v.seeks).toEqual([mid(46)]) // nothing until the data is there
      arrive([0, 2])
      expect(v.seeks).toEqual([mid(46), mid(46) + REPRESENT_AFTER_WEBKIT])
      v.finishSeekSilently()
      refresh()
      arrive([4, 6])
      expect(v.seeks.length).toBe(2)
      expect(g.stats).toMatchObject({ corrected: 1, gaveUp: 0 })
    })

    it('leaves a seek that had its data alone, whatever was reported before it', () => {
      const { v, arrive } = setup()
      v.ranges = [[0, 4]]
      v.present = () => 3.5
      v.currentTime = mid(84)
      v.finishSeek() // a frame reported, for an older picture
      v.currentTime = mid(10)
      v.finishSeekSilently()
      refresh()
      arrive([4, 6])
      expect(v.seeks).toEqual([mid(84), mid(10)])
    })

    it('never over a newer seek, nor once playing', () => {
      const { v, arrive } = setup()
      v.ranges = [[2, 4]]
      v.currentTime = mid(46)
      v.finishSeekSilently()
      refresh()
      v.currentTime = mid(60)
      v.finishSeekSilently()
      refresh()
      arrive([0, 1])
      expect(v.seeks).toEqual([mid(46), mid(60)])
      v.currentTime = mid(46)
      v.finishSeekSilently()
      refresh()
      v.paused = false
      arrive([1, 2])
      expect(v.seeks.length).toBe(3)
    })
  })
})
