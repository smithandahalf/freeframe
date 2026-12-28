import { afterEach, expect, it, vi } from 'vitest'
import { holdShotTail } from '../shot-tail'

afterEach(() => {
  document.body.replaceChildren()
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

it('holds a picture through the out point without moving the audio clock or sampling the next shot', () => {
  const { v, frame, drawImage } = setup()
  const tail = holdShotTail(v, 2, 3, 1/24)!
  frame(2.5)
  expect(drawImage).not.toHaveBeenCalled()
  frame(2.92)
  expect(tail.held()).toBe(true)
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
