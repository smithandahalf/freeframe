import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/hls-bandwidth', () => ({ isWebKitOnly: () => true }))
import { __resetPlaySection, playSection } from '../play-section'

const F = 1000 / 24

/**
 * WebKit playing an hls.js stream, as measured on a Mac Studio: `playing`
 * comes at once, its time starts to run `start` ms later, and each picture
 * is reported `behind` ms after its time has come.
 */
function webkit(start: number, behind: number, reports = true) {
  const on: Record<string, Set<() => void>> = {}
  const fire = (e: string) => [...(on[e] ?? [])].forEach((f) => f())
  let base = 0
  let since: number | null = null
  let seeking = false
  let cbs: ((now: number, m: { mediaTime: number }) => void)[] = []
  const shown: number[] = []
  const time = () => (since === null ? base : base + Math.max(0, performance.now() - since - start) / 1000)
  const show = (n: number) => {
    if (shown.at(-1) === n) return
    shown.push(n)
    if (!reports) return
    const due = cbs
    cbs = []
    for (const c of due) c(performance.now(), { mediaTime: n / 24 })
  }
  let ran: ReturnType<typeof setInterval> | undefined
  const v = {
    playbackRate: 1,
    src: 'blob:x',
    currentSrc: 'blob:x',
    duration: 60,
    readyState: 4,
    buffered: { length: 1, start: () => 0, end: () => 60 },
    get paused() { return since === null },
    get seeking() { return seeking },
    get currentTime() { return time() },
    set currentTime(t: number) {
      base = t
      if (since !== null) since = performance.now() - start
      seeking = true
      setTimeout(() => {
        seeking = false
        show(Math.floor(t * 24 + 1e-6))
        fire('seeked')
      }, 10)
    },
    play() {
      since = performance.now()
      ran = setInterval(() => since !== null && performance.now() - since > start + behind && show(Math.floor((time() - behind / 1000) * 24 + 1e-6)), 4)
      return Promise.resolve()
    },
    pause() {
      if (since === null) return
      base = time()
      since = null
      clearInterval(ran)
      setTimeout(() => fire('pause'), 0)
    },
    addEventListener: (e: string, f: () => void) => (on[e] ??= new Set()).add(f),
    removeEventListener: (e: string, f: () => void) => on[e]?.delete(f),
    requestVideoFrameCallback: (c: (typeof cbs)[number]) => cbs.push(c),
    cancelVideoFrameCallback: () => { cbs = [] },
  }
  return { v: v as unknown as HTMLVideoElement, shown }
}

describe('playSection in WebKit', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'] })
  })
  afterEach(() => {
    __resetPlaySection()
    vi.useRealTimers()
  })

  for (const n of [1, 2, 3, 4, 5, 6, 12]) {
    it(`${n} frames: every one of them, and no other`, () => {
      const { v, shown } = webkit(150, 30)
      playSection(v, (t) => { v.currentTime = t }, 623 / 24, (623 + n) / 24, 24)
      vi.advanceTimersByTime(1500 + n * F)
      expect(shown).toEqual(Array.from({ length: n }, (_, i) => 623 + i))
      expect(v.paused).toBe(true)
      expect(Math.floor(v.currentTime * 24)).toBe(622 + n)
    })
  }
  it('still ends where no picture is ever reported', () => {
    const { v, shown } = webkit(150, 30, false)
    playSection(v, (t) => { v.currentTime = t }, 623 / 24, 647 / 24, 24)
    vi.advanceTimersByTime(4000)
    expect(v.paused).toBe(true)
    expect(shown.at(-1)).toBe(646)
    expect(Math.max(...shown)).toBe(646)
  })
})
