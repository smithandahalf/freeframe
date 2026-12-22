import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cancelFrame, frameReports, requestFrame } from '@/lib/video-frames'

const SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15'
const realUA = navigator.userAgent

/** WebKit's rule: new frames are signalled once per arming, and it's armed only by a request made while none waits. */
function webkitVideo() {
  type Cb = (n: number, m: { mediaTime: number }) => void
  const on: Record<string, Set<() => void>> = {}
  let waiting = new Map<number, Cb>()
  let armed = false
  let id = 0
  const v = {
    readyState: 0,
    paused: true,
    seeking: false,
    currentTime: 0,
    addEventListener: (e: string, fn: () => void) => (on[e] ??= new Set()).add(fn),
    removeEventListener: (e: string, fn: () => void) => on[e]?.delete(fn),
    requestVideoFrameCallback(cb: Cb) {
      if (waiting.size === 0) armed = true
      waiting.set(++id, cb)
      return id
    },
    cancelVideoFrameCallback(h: number) {
      waiting.delete(h)
    },
    frame(mediaTime: number) {
      if (!armed) return
      armed = false
      if (v.readyState < 2) return // the signal is used up, the request still waits
      const due = waiting
      waiting = new Map()
      for (const cb of due.values()) cb(0, { mediaTime })
    },
    fire: (e: string) => on[e]?.forEach((fn) => fn()),
  }
  return v
}
const el = (v: ReturnType<typeof webkitVideo>) => v as unknown as HTMLVideoElement
const follow = (v: ReturnType<typeof webkitVideo>, seen: number[]) => {
  const loop = (_n: number, m: { mediaTime: number }) => {
    seen.push(m.mediaTime)
    requestFrame(el(v), loop)
  }
  requestFrame(el(v), loop)
}

beforeEach(() => {
  Object.defineProperty(window.navigator, 'userAgent', { configurable: true, get: () => SAFARI })
})
afterEach(() => {
  Object.defineProperty(window.navigator, 'userAgent', { configurable: true, get: () => realUA })
  vi.useRealTimers()
})

describe('video-frames in WebKit', () => {
  it('a request made before there is a picture still hears every frame', () => {
    const v = webkitVideo()
    const a: number[] = []
    const b: number[] = []
    follow(v, a)
    v.frame(0) // before it has data: the signal is lost
    v.readyState = 4
    v.fire('loadeddata')
    follow(v, b)
    v.frame(1)
    v.frame(2)
    expect(a).toEqual([1, 2])
    expect(b).toEqual([1, 2])
    expect(frameReports(el(v)).reported).toBe(2)
  })

  it('gone quiet while it plays: asked afresh', () => {
    vi.useFakeTimers()
    const v = webkitVideo()
    v.readyState = 4
    const a: number[] = []
    follow(v, a)
    v.readyState = 1
    v.frame(1) // lost
    v.readyState = 4
    v.paused = false
    v.frame(2)
    expect(a).toEqual([])
    vi.advanceTimersByTime(300)
    v.fire('timeupdate')
    v.frame(3)
    expect(a).toEqual([3])
    expect(frameReports(el(v)).revived).toBe(1)
  })

  it('a cancelled request is not called, even by a frame being handed out', () => {
    const v = webkitVideo()
    v.readyState = 4
    const seen: string[] = []
    let second = 0
    requestFrame(el(v), () => {
      seen.push('a')
      cancelFrame(el(v), second)
    })
    second = requestFrame(el(v), () => seen.push('b'))
    v.frame(1)
    expect(seen).toEqual(['a'])
  })
})
