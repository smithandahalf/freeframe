import { afterEach, expect, it, vi } from 'vitest'
import * as frames from '../video-frames'
import { holdShotTail, pictureTime, tailClockDelay } from '../shot-tail'

it('rechecks the held WebKit shot before Out and follows the media clock through a stall', () => {
  expect([290, 65, 40, 40, 17, 2, 0.5].map(tailClockDelay)).toEqual([258, 33, 4, 4, 4, 2, 0.5])
})

afterEach(() => {
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function setup() {
  const v = document.createElement('video')
  document.body.append(v)
  const drawImage = vi.fn()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D)
  let callback: VideoFrameRequestCallback
  v.requestVideoFrameCallback = vi.fn(fn => { callback = fn; return 1 })
  v.cancelVideoFrameCallback = vi.fn()
  Object.defineProperties(v, {
    paused: { value: false }, videoWidth: { value: 1280 }, videoHeight: { value: 720 }, readyState: {value: 4},
  })
  const frame = (time: number, mediaTime = time) => {
    v.currentTime = time
    callback(performance.now(), { mediaTime } as VideoFrameCallbackMetadata)
  }
  return { v, frame, drawImage }
}

it('holds a Chrome picture through the out point without moving the audio clock or sampling the next shot', () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('AppleWebKit/537.36 Chrome/140')
  const { v, frame, drawImage } = setup()
  const tail = holdShotTail(v, 2, 3, 1/24)!
  frame(2.5)
  expect(drawImage).not.toHaveBeenCalled()
  frame(2.92)
  expect(tail.held()).toBe(true)
  expect(document.querySelector<HTMLCanvasElement>('[data-shot-tail]')?.style.opacity).toBe('0.999')
  frame(2.99, 3)
  expect(drawImage).toHaveBeenCalledOnce()
  expect(v.currentTime).toBe(2.99)
  v.dispatchEvent(new Event('emptied'))
  expect(document.querySelector('[data-shot-tail]')).toBeNull()
})

it('drops a parked still on a new play, and expires it even if seeked never arrives', () => {
  vi.useFakeTimers()
  const { v, frame } = setup()
  for (const replay of [true, false]) {
    const tail = holdShotTail(v, 2, 3, 1/24)!
    frame(2.98, 0)
    tail.settle()
    expect(tail.held()).toBe(true)
    if (replay) v.dispatchEvent(new Event('play'))
    else vi.advanceTimersByTime(650)
    expect(tail.held()).toBe(false)
  }
})

it('protects an early stop before the first callback and never takes a late sample', () => {
  const { v, drawImage } = setup()
  const tail = holdShotTail(v, 2, 3, 1/24)!
  v.currentTime = 2.93
  expect(tail.protect()).toBe(true)
  expect(tail.protect()).toBe(true)
  tail.stop()
  v.currentTime = 3
  const late = holdShotTail(v, 2, 3, 1/24)!
  expect(late.protect()).toBe(false)
  expect(drawImage).toHaveBeenCalledOnce()
  late.stop()
})

it('does not overwrite a safe still when the high-rate decoder can already show the following shot', () => {
  const { v, frame, drawImage } = setup()
  vi.stubGlobal('VideoFrame', undefined)
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('AppleWebKit/537.36 Chrome/140')
  const f = 1001/60000
  const tail = holdShotTail(v, 2, 3, f)!
  frame(3 - 2.5*f, 3 - 2*f)
  expect(tail.held()).toBe(true)
  frame(3 - 1.48*f, 3 - f)
  expect(drawImage).toHaveBeenCalledOnce()
  tail.stop()
})

it('checks the decoded picture instead of trusting a lagging frame callback at 59.94', () => {
  const { v, frame, drawImage } = setup()
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('AppleWebKit/537.36 Chrome/140')
  const f = 1001/60000
  let pts = 3 - 2*f
  const release = vi.fn()
  vi.stubGlobal('VideoFrame', class {
    timestamp = Math.round(pts * 1e6)
    close = release
  })
  const tail = holdShotTail(v, 2, 3, f)!
  frame(3 - 2.5*f, pts)
  pts = 3
  frame(3 - 1.48*f, 3 - f)
  expect(drawImage).toHaveBeenCalledOnce()
  expect(tail.held()).toBe(true)
  expect(release).toHaveBeenCalledTimes(2)
  tail.stop()
})

it('keeps the displayed clip and timecode inside the held shot through pause, then releases on seek', () => {
  const { v, frame } = setup()
  const other = document.createElement('video')
  const tail = holdShotTail(v, 2, 3, 1 / 24)!
  frame(2.92)
  expect(pictureTime(v)).toBe(2.92)
  v.currentTime = other.currentTime = 3.002
  expect(pictureTime(other)).toBe(3.002)
  expect(Math.floor(pictureTime(v) * 24)).toBe(71)
  expect(v.currentTime).toBe(3.002)
  tail.settle()
  v.dispatchEvent(new Event('pause'))
  expect(pictureTime(v)).toBeCloseTo(3 - 1 / 48)
  v.currentTime = 4
  v.dispatchEvent(new Event('seeked'))
  expect(pictureTime(v)).toBe(4)
  tail.stop()
})

it('releases the clip label when a held shot is cancelled or replayed', () => {
  const { v, frame } = setup()
  for (const action of ['cancel', 'play', 'emptied']) {
    const tail = holdShotTail(v, 2, 3, 1 / 24)!
    frame(2.98)
    tail.settle()
    if (action === 'cancel') tail.stop()
    else v.dispatchEvent(new Event(action))
    v.currentTime = 3.01
    expect(pictureTime(v)).toBe(3.01)
  }
})

it('covers WebKit before a stall 120 ms before Out and keeps updating safe pictures', () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('AppleWebKit/605.1.15 Safari/605.1')
  const { v, frame, drawImage } = setup()
  const tail = holdShotTail(v, 2, 3, 1/24)!
  frame(2.1)
  expect(tail.held()).toBe(false)
  frame(2.4)
  expect(tail.held()).toBe(true)
  frame(2.80)
  expect(tail.held()).toBe(true)
  frame(2.85)
  frame(3.18)
  expect(drawImage).toHaveBeenCalledTimes(3)
  expect(pictureTime(v)).toBeCloseTo(3 - 1/48)
  tail.stop()
})

it('covers a short WebKit shot before play and keeps updating through Out', () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('AppleWebKit/605.1.15 Safari/605.1')
  const { v, frame, drawImage } = setup()
  const f = 1001 / 24000
  v.currentTime = 2 + f / 2
  const tail = holdShotTail(v, 2, 2 + 7 * f, f)!
  expect(tail.held()).toBe(true)
  expect(drawImage).toHaveBeenCalledOnce()
  frame(2 + 3 * f)
  frame(2 + 9 * f)
  expect(drawImage).toHaveBeenCalledTimes(2)
  expect(pictureTime(v)).toBeCloseTo(2 + 6.5 * f)
  tail.stop()
})

it('does not seed from an earlier picture or extend a voice audition', () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('AppleWebKit/605.1.15 Safari/605.1')
  const { v, frame, drawImage } = setup()
  v.currentTime = 1.98
  const shot = holdShotTail(v, 2, 2.3, 1 / 24)!
  expect(shot.held()).toBe(false)
  shot.stop()
  v.currentTime = 2.02
  const voice = holdShotTail(v, 2, 2.6, 1 / 24, true)!
  frame(2.1)
  expect(drawImage).not.toHaveBeenCalled()
  voice.stop()
})

it('ignores an already queued frame callback after settling until the last seek lands', () => {
  // Simulate delivery past cancellation, bypassing the frame bus filter.
  vi.spyOn(frames, 'cancelFrame').mockImplementation(() => {})
  vi.useFakeTimers()
  const { v, frame, drawImage } = setup()
  const tail = holdShotTail(v, 2, 3, 1/24)!
  frame(2.94)
  tail.settle()
  frame(3.08)
  expect(tail.held()).toBe(true)
  expect(drawImage).toHaveBeenCalledOnce()
  v.dispatchEvent(new Event('seeked'))
  vi.advanceTimersByTime(60)
  expect(tail.held()).toBe(false)
})

it('updates a seeded WebKit shot on refresh when its first frame callback is late', () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('AppleWebKit/605.1.15 Safari/605.1')
  let next!: FrameRequestCallback
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { next = fn; return 1 })
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  const { v, drawImage } = setup()
  const f = 1 / 24
  v.currentTime = 2 + f / 2
  const tail = holdShotTail(v, 2, 2 + 7 * f, f)!
  v.currentTime = 2 + 1.25 * f
  next(0)
  expect(drawImage).toHaveBeenCalledTimes(2)
  tail.settle()
  next(0)
  expect(drawImage).toHaveBeenCalledTimes(2)
  tail.stop()
})

it('advances a seven-frame WebKit still when both display callbacks stall and the clock leads', () => {
  vi.useFakeTimers()
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('AppleWebKit/605.1.15 Safari/605.1')
  vi.stubGlobal('requestAnimationFrame', () => 1)
  const { v, frame, drawImage } = setup()
  const f = 1001 / 24000
  v.currentTime = 2 + f / 2
  const tail = holdShotTail(v, 2, 2 + 7 * f, f)!
  expect(drawImage).toHaveBeenCalledOnce()
  vi.advanceTimersByTime(200)
  expect(drawImage).toHaveBeenCalledOnce()
  v.currentTime = 2 + 3.7 * f
  vi.advanceTimersByTime(12)
  expect(drawImage).toHaveBeenCalledTimes(2)
  frame(2 + 4 * f)
  vi.advanceTimersByTime(100)
  expect(drawImage).toHaveBeenCalledTimes(3)
  tail.stop()
})

it.each(['late', 'cancel', 'settle', 'expired', 'replaced', 'seek'])('prevents late opening draws after %s', action => {
  vi.useFakeTimers()
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('AppleWebKit/605.1.15 Safari/605.1')
  vi.stubGlobal('requestAnimationFrame', () => 1)
  const { v, drawImage } = setup()
  const f = 1 / 24
  v.currentTime = 2 + f / 2
  const tail = holdShotTail(v, 2, 2 + 7 * f, f)!
  if (action === 'cancel') tail.stop()
  if (action === 'settle') tail.settle()
  if (action === 'expired') vi.advanceTimersByTime(650)
  if (action === 'replaced') v.dispatchEvent(new Event('emptied'))
  if (action === 'seek') Object.defineProperty(v, 'seeking', { value: true })
  v.currentTime = 2 + (action === 'late' ? 6 : 1.5) * f
  vi.advanceTimersByTime(100)
  expect(drawImage).toHaveBeenCalledOnce()
  tail.stop()
})

it('refreshes a stale WebKit cover after the initial handoff, never at the edit', () => {
  vi.useFakeTimers()
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('AppleWebKit/605.1.15 Safari/605.1')
  const { v, frame, drawImage } = setup()
  const f = 1 / 24
  const tail = holdShotTail(v, 2, 2 + 35 * f, f)!
  frame(2 + 25 * f)
  v.currentTime = 2 + 27 * f
  vi.advanceTimersByTime(54)
  expect(drawImage).toHaveBeenCalledTimes(2)
  v.currentTime = 2 + 34 * f
  vi.advanceTimersByTime(100)
  expect(drawImage).toHaveBeenCalledTimes(2)
  tail.stop()
})

it('keeps WebKit from replacing the cover with a late decoder picture at Out', () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('AppleWebKit/605.1.15 Safari/605.1')
  const { v, frame, drawImage } = setup()
  const f = 1001 / 24000
  const tail = holdShotTail(v, 25 * f, 60 * f, f)!
  frame(55 * f)
  frame(56 * f, 60 * f)
  expect(drawImage).toHaveBeenCalledOnce()
  frame(58.1 * f, 58 * f)
  frame(59.9 * f, 59 * f)
  expect(drawImage).toHaveBeenCalledTimes(2)
  expect(tail.held()).toBe(true)
  tail.stop()
})

it('keeps the WebKit cover past the fallback deadline while the final seek is outstanding', () => {
  vi.useFakeTimers()
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('AppleWebKit/605.1.15 Safari/605.1')
  const { v, frame } = setup()
  let seeking = false
  Object.defineProperty(v, 'seeking', {get: () => seeking})
  const f = 1001 / 24000
  const tail = holdShotTail(v, 25 * f, 60 * f, f)!
  frame(59.1 * f, 59 * f)
  tail.settle()
  seeking = true
  v.currentTime = 59.5 * f
  vi.advanceTimersByTime(950)
  expect(tail.held()).toBe(true)
  seeking = false
  v.dispatchEvent(new Event('seeked'))
  expect(tail.held()).toBe(true)
  vi.advanceTimersByTime(65)
  expect(tail.held()).toBe(false)
})
