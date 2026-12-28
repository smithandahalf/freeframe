import { afterEach, expect, it, vi } from 'vitest'
import { clearSectionStop, playSection } from '../play-section'
import type { FrameCb } from '../video-frames'

let next: FrameCb | undefined
vi.mock('../hls-bandwidth', () => ({ isWebKitOnly: () => true }))
vi.mock('../video-frames', () => ({
  canFollowFrames: () => true,
  requestFrame: (_video: HTMLVideoElement, cb: FrameCb) => { next = cb; return 1 },
  cancelFrame: () => { next = undefined },
}))

afterEach(() => {
  clearSectionStop()
  vi.useRealTimers()
})

function start(engine = 'hlsjs', buffered = true) {
  vi.useFakeTimers()
  const v = document.createElement('video')
  v.dataset.engine = engine
  let paused = true
  Object.defineProperties(v, {
    paused: { get: () => paused },
    readyState: { value: 4 },
    buffered: { value: { length: buffered ? 1 : 0, start: () => 0, end: () => 10 } },
  })
  v.play = vi.fn(async () => { paused = false })
  v.pause = vi.fn(() => { paused = true; v.dispatchEvent(new Event('pause')) })
  playSection(v, t => { v.currentTime = t }, 2, 3, 25)
  v.dispatchEvent(new Event('seeked'))
  return v
}
const frame = (mediaTime: number) => next!(performance.now(), { mediaTime })

it('recovers from repeated zero callbacks without abandoning the out point', () => {
  const v = start()
  frame(0)
  frame(0)
  vi.advanceTimersByTime(100)
  expect(v.play).not.toHaveBeenCalled()
  vi.advanceTimersByTime(100)
  expect(v.play).toHaveBeenCalledOnce()
  v.currentTime = 2.5
  frame(0)
  expect(v.pause).not.toHaveBeenCalled()
  v.currentTime = 2.97
  frame(0)
  expect(v.pause).toHaveBeenCalledOnce()
  expect(v.currentTime).toBeCloseTo(2.98)
})

it.each([
  ['hlsjs', false, 0],
  ['file', true, 0],
  ['hlsjs', true, 2.4],
] as const)('keeps the guard for %s buffered=%s reported=%s', (engine, buffered, reported) => {
  const v = start(engine, buffered)
  frame(reported)
  frame(reported)
  vi.advanceTimersByTime(210)
  expect(v.play).not.toHaveBeenCalled()
})
