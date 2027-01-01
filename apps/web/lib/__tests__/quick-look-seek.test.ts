import { describe, expect, it } from 'vitest'
import { previewDrag, previewTime, seekOncePaused, rideIn, inlineShotClock } from '../quick-look-seek'

function setup() {
  const video = Object.assign(new EventTarget(), { seeking: false })
  const times: number[] = []
  const drag = previewDrag(video as HTMLVideoElement, (t) => {
    video.seeking = true
    times.push(t)
  })
  const settle = () => {
    video.seeking = false
    video.dispatchEvent(new Event('seeked'))
  }
  return { drag, times, settle }
}

describe('Quick Look scrubbing', () => {
  it('discards intermediate requests and drains the last one while held', () => {
    const { drag, times, settle } = setup()
    drag.move(1)
    drag.move(8)
    drag.move(3)
    expect(times).toEqual([1])
    settle()
    drag.move(3)
    settle()
    drag.finish(true)
    expect(times).toEqual([1, 3])
  })

  it('commits on release even if the first seek is still busy', () => {
    const { drag, times, settle } = setup()
    drag.move(2)
    drag.move(5)
    drag.finish(true)
    expect(times).toEqual([2, 5])
    settle()
    expect(times).toEqual([2, 5])
  })

  it('drops the old request on a shot change', () => {
    const { drag, times, settle } = setup()
    drag.move(5)
    drag.move(9)
    drag.finish(false)
    settle()
    expect(times).toEqual([5])
  })

  it('lands inside the final frame at the exclusive Out point', () => {
    const f = 1001 / 24000
    expect(previewTime(100 * f, 100 * f, f)).toBeCloseTo(99.5 * f, 8)
    expect(previewTime(5 * f, 100 * f, f)).toBeCloseTo(5.5 * f, 8)
  })
})

describe('the seek to the last frame', () => {
  // A pause's event comes in a later task, as in a browser.
  function player() {
    const v = Object.assign(new EventTarget(), {
      paused: false,
      currentTime: 7.9,
      pause() {
        if (v.paused) return
        v.paused = true
        queueMicrotask(() => v.dispatchEvent(new Event('pause')))
      },
    })
    return v
  }

  it('waits for the pause to take', async () => {
    const v = player()
    seekOncePaused(v as unknown as HTMLVideoElement, 7.98)
    expect([v.paused, v.currentTime]).toEqual([true, 7.9])
    await Promise.resolve()
    expect(v.currentTime).toBe(7.98)
  })

  it('never lands on top of a scrub made in between', async () => {
    const v = player()
    const cancel = seekOncePaused(v as unknown as HTMLVideoElement, 7.98)
    cancel()
    v.currentTime = 4.5
    await Promise.resolve()
    expect(v.currentTime).toBe(4.5)
  })

  it('can be cancelled by another listener to the same pause', async () => {
    const v = player()
    let cancel = () => {}
    v.addEventListener('pause', () => {
      cancel()
      v.currentTime = 4.5
    })
    cancel = seekOncePaused(v as unknown as HTMLVideoElement, 7.98)
    await Promise.resolve()
    expect(v.currentTime).toBe(4.5)
  })

  it('moves nothing once it plays again, and only ever once', async () => {
    const v = player()
    seekOncePaused(v as unknown as HTMLVideoElement, 7.98)
    v.paused = false
    await Promise.resolve()
    expect(v.currentTime).toBe(7.9)
    v.pause()
    await Promise.resolve()
    expect(v.currentTime).toBe(7.9)
  })
})

describe('running into the last frame (rideIn)', () => {
  it('only up to 30 frames a second, and only while the page keeps up', () => {
    expect(rideIn(1 / 24, 17, 30)).toBe(true)
    expect(rideIn(1001 / 30000, 17, 30)).toBe(true)
    expect(rideIn(1 / 60, 17, 30)).toBe(false)
    expect(rideIn(1 / 24, 50, 30)).toBe(false)
    // Just begun: nothing to go by yet.
    expect(rideIn(1 / 24, 17, 3)).toBe(false)
  })
})

describe('inline WebKit shot endings', () => {
  it('uses the clock for the borrowed hls.js stream only in WebKit', () => {
    expect(inlineShotClock(true, true, 'hlsjs')).toBe(true)
    expect(inlineShotClock(false, true, 'hlsjs')).toBe(false)
    expect(inlineShotClock(true, false, 'hlsjs')).toBe(false)
    expect(inlineShotClock(true, true, 'file')).toBe(false)
  })
  it.each([24000 / 1001, 24, 25, 30000 / 1001])('keeps the refresh guard at %s fps', fps => {
    expect(rideIn(1 / fps, 17, 30)).toBe(true)
    expect(rideIn(1 / fps, 40, 30)).toBe(false)
    expect(rideIn(1 / fps, 17, 3)).toBe(false)
  })
  it('keeps the safety margin at 59.94', () => {
    expect(rideIn(1001 / 60000, 8, 30)).toBe(false)
  })
})

it('settles an ended film immediately without leaving a pending pause listener', () => {
  const video = Object.assign(new EventTarget(), { paused:true, currentTime:12 })
  const cancel = seekOncePaused(video as HTMLVideoElement, 11.98)
  expect(video.currentTime).toBe(11.98)
  video.currentTime = 3
  video.dispatchEvent(new Event('pause'))
  expect(video.currentTime).toBe(3)
  cancel()
})
