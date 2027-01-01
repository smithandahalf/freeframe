import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type Hls from 'hls.js'
import type { Events } from 'hls.js'
import { attachShotFence, sealShot, shotFence } from '../shot-fence'

/** A stream with 20 s of film in the browser's buffer. */
function setup() {
  const film = { length: 20, at: 5, state: 'open' as string, end: 20 }
  const heard: Record<string, ((e: unknown, d: unknown) => void)[]> = {}
  const buffer = {
    updating: false,
    buffered: { get length() { return 1 }, start: () => 0, end: () => film.end },
    remove: vi.fn((_start: number, _end: number) => { film.state = 'open' }),
  }
  const source = Object.assign(new EventTarget(), {
    sourceBuffers: [buffer],
    endOfStream: () => { film.state = 'ended'; film.length = film.end },
  }) as unknown as MediaSource
  Object.defineProperties(source, {
    readyState: { get: () => film.state },
    duration: { get: () => film.length, set: (d: number) => { film.length = d } },
  })
  const hls = {
    on: (e: string, fn: (e: unknown, d: unknown) => void) => { (heard[e] ??= []).push(fn) },
    off: (e: string, fn: unknown) => { heard[e] = (heard[e] ?? []).filter((x) => x !== fn) },
    trim: vi.fn((_e: string, d: { startOffset: number }) => { film.end = Math.min(film.end, d.startOffset) }),
    trigger: vi.fn((event: string, d: { startOffset: number; type?: string; endOffset?: number }) => {
      hls.trim(event, d)
      for (const fn of heard.flushed ?? []) fn('flushed', { type: d.type ?? 'video', start: d.startOffset, end: d.endOffset })
    }),
    stopLoad: vi.fn(),
    reopen: vi.fn(),
    forgetTrimmed: vi.fn(),
    startLoad: vi.fn(() => { film.end = 20 }),
  }
  const video = document.createElement('video')
  const events = { LEVEL_SWITCHING: 'switching', BUFFER_APPENDING: 'append', BUFFER_CREATED: 'created', MEDIA_ATTACHED: 'attached', FRAG_BUFFERED: 'buffered', BUFFER_FLUSHING: 'flushing', BUFFER_FLUSHED: 'flushed' } as unknown as typeof Events
  const detach = attachShotFence(video, hls as unknown as Hls, events, hls.reopen)
  heard.attached.forEach((fn) => fn('attached', { mediaSource: source }))
  return { film, hls, source, buffer, video, detach, heard, fence: shotFence(video)! }
}

describe('nothing after the shot', () => {
  const real = ['currentTime', 'duration', 'ended'].map((n) => [n, Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, n)!] as const)
  let film: { length: number; at: number; state: string; end: number }
  beforeEach(() => {
    Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', { configurable: true, get: () => film.at, set: (t: number) => { film.at = Math.min(t, film.length) } })
    Object.defineProperty(HTMLMediaElement.prototype, 'duration', { configurable: true, get: () => film.length })
    Object.defineProperty(HTMLMediaElement.prototype, 'ended', { configurable: true, get: () => film.at >= film.length })
  })
  afterEach(() => {
    vi.restoreAllMocks()
    for (const [n, d] of real) Object.defineProperty(HTMLMediaElement.prototype, n, d)
  })
  const make = () => {
    const s = setup()
    film = s.film
    return s
  }
  const settle = () => new Promise((r) => setTimeout(r, 30))

  it.each(['missed', 'replaced', 'detached', 'moved', 'other-url', 'play'])('bounds recovery when sourceclose is %s', async mode => {
    const { video, source, detach, heard, hls, fence } = make()
    video.src = 'blob:https://example.test/shot'
    await fence.close(8, 7.98, vi.fn())
    film.at = 7.98
    fence.open()
    await settle()
    vi.useFakeTimers()
    try {
      source.dispatchEvent(new Event('sourceclose'))
      source.dispatchEvent(new Event('sourceclose'))
      if (mode === 'replaced') heard.attached.forEach(fn => fn('attached', { mediaSource: setup().source }))
      if (mode === 'detached') detach()
      if (mode === 'moved') { film.at = 1; video.dispatchEvent(new Event('seeking')) }
      if (mode === 'other-url') video.src = 'blob:https://example.test/other'
      if (mode === 'play') video.dispatchEvent(new Event('play'))
      vi.advanceTimersByTime(1500)
      expect(hls.reopen).toHaveBeenCalledTimes(mode === 'missed' ? 1 : 0)
      if (mode === 'missed') expect(hls.reopen).toHaveBeenCalledWith(7.98)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps reordered pictures intact even at a segment edge and forgets them on replacement', async () => {
    const { heard, hls, fence } = make()
    const data = new Uint8Array([
      0,0,0,32, 109,111,111,102, // moof
      0,0,0,24, 116,114,97,102, // traf
      0,0,0,16, 116,114,117,110, 1,0,2,5, 0,0,0,48, // trun
    ])
    const append = (type: string) => heard.append.forEach(fn => fn('append', { type, data }))
    append('video')
    expect(fence.unfit(4)).toBe(false)
    data[26] |= 8
    append('audio')
    expect(fence.unfit(4)).toBe(false)
    append('audiovideo')
    expect(fence.unfit(4)).toBe(true)
    expect(await fence.close(4, 3.98, vi.fn())).toBe(false)
    expect(hls.trigger).not.toHaveBeenCalled()
    heard.attached.forEach(fn => fn('attached', { mediaSource: setup().source }))
    expect(fence.unfit(4)).toBe(false)
  })

  it.each([7.9787, 8.0213])('checks picture independently of the AAC packet ending at %s', async end => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('AppleWebKit/605.1.15 Safari/605.1.15')
    const { source, heard, film: f, hls, buffer, fence } = make()
    const audio = { updating: false, buffered: { length: 1, start: () => 0, end: () => end } }
    ;(source.sourceBuffers as unknown as unknown[]).push(audio)
    heard.created.forEach(fn => fn('created', { tracks: { audio: { buffer: audio }, video: { buffer } } }))
    hls.trim.mockImplementation(() => { f.end = 8 })
    expect(await fence.close(8, 7.98, () => {})).toBe(true)
    expect(fence.unfit(8)).toBe(false)
    expect(hls.trigger).toHaveBeenCalledTimes(2)
    expect(hls.trigger).toHaveBeenCalledWith('flushing', expect.objectContaining({type: 'audio', startOffset: 8}))
  })

  it('keeps the entire final AAC packet when picture trimming starts early', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Chrome/140')
    const { source, heard, buffer, hls, fence } = make()
    const audio = { updating: false, buffered: { length: 1, start: () => 0, end: () => 8.018 } }
    ;(source.sourceBuffers as unknown as unknown[]).push(audio)
    heard.created.forEach(fn => fn('created', { tracks: { audio: { buffer: audio }, video: { buffer } } }))
    expect(await fence.close(8, 7.98, vi.fn())).toBe(true)
    expect(hls.trigger.mock.calls.map(call => call[1])).toEqual([
      { type: 'audio', startOffset: 8, endOffset: Infinity },
      { type: 'video', startOffset: 7.998, endOffset: Infinity },
    ])
  })

  it('keeps combined WebKit audio intact even when starting muted', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('AppleWebKit/605.1.15 Safari/605.1.15')
    const { video, heard, buffer, hls } = make()
    heard.created.forEach(fn => fn('created', { tracks: { audiovideo: { buffer } } }))
    const options = { from: 5, to: 8, rest: 7.98, start: vi.fn(), out: vi.fn(), inline: true }
    expect(sealShot(video, options)).toBeNull()
    expect(hls.stopLoad).not.toHaveBeenCalled()
    video.muted = true
    expect(sealShot(video, options)).toBeNull()
    expect(hls.stopLoad).not.toHaveBeenCalled()
  })

  it('finalizes a combined WebKit stream before judging its temporarily short audio range', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('AppleWebKit/605.1.15 Safari/605.1.15')
    const { source, heard, film: f, hls, buffer, fence } = make()
    heard.created.forEach(fn => fn('created', { tracks: { audiovideo: { buffer } } }))
    hls.trim.mockImplementation(() => { f.end = 7.6 })
    source.endOfStream = () => { f.end = f.length = 8; f.state = 'ended' }
    expect(await fence.close(8, 7.98, () => {})).toBe(true)
    expect(fence.unfit(8)).toBe(false)
  })

  it('keeps the last picture when WebKit removes any frame overlapping the request', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('AppleWebKit/605.1.15 Safari/605.1.15')
    const { film: f, hls, fence, buffer } = make()
    hls.trim.mockImplementation((_e, { startOffset }) => { f.end = Math.floor((startOffset - 0.0000001) * 25) / 25 })
    expect(await fence.close(8, 7.98, () => {})).toBe(true)
    expect(f.end).toBe(8)
    expect(fence.unfit()).toBe(false)
    fence.open()
    await settle()
    expect(buffer.remove).toHaveBeenCalledWith(8, Infinity)
  })

  it('does not seal an idle buffer until the queued picture removal completes', async () => {
    const { fence, hls, heard, film: f, source } = make()
    f.end = 8.04
    hls.trigger.mockImplementation(() => {})
    const closing = fence.close(8, 7.98, vi.fn())
    const start = hls.trigger.mock.calls[0][1].startOffset
    const flushed = (type: string, offset: number) => {
      for (const fn of heard.flushed ?? []) fn('flushed', { type, start: offset, end: Infinity })
    }
    flushed('audio', start)
    flushed('video', start + 1)
    await settle()
    expect(source.readyState).toBe('open')
    expect(hls.trigger).toHaveBeenCalledTimes(1)
    f.end = 8
    flushed('video', start)
    expect(await closing).toBe(true)
    expect(heard.flushed).toHaveLength(0)
  })

  it('trims again if the first request leaves the next picture in WebKit', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('AppleWebKit/605.1.15 Safari/605.1.15')
    const { film: f, hls, fence } = make()
    hls.trim.mockImplementation((_e, { startOffset }) => { f.end = startOffset >= 8 ? 8.04 : 8 })
    expect(await fence.close(8, 7.98, () => {})).toBe(true)
    expect(f.end).toBe(8)
  })

  it('takes out what comes after, and the page still sees the film', async () => {
    const { film: f, hls, video, fence } = make()
    expect(await fence.close(8, 7.98, () => {})).toBe(true)
    expect(hls.stopLoad).toHaveBeenCalled()
    expect(f.end <= 8).toBe(true)
    expect(f.state).toBe('ended')
    expect(video.duration).toBe(20)
    // Played out: it stands inside the last frame, not on the next one's start.
    f.at = f.length
    expect(fence.over()).toBe(true)
    expect(video.currentTime).toBe(7.98)
  })

  it('opened again: the film, its duration and loading are as they were', async () => {
    const { film: f, hls, video, fence } = make()
    await fence.close(8, 7.98, () => {})
    fence.open()
    await settle()
    expect(f.state).toBe('open')
    expect(f.length).toBe(20)
    expect(hls.forgetTrimmed).toHaveBeenCalledWith(8)
    expect(hls.startLoad).toHaveBeenCalledWith(-1, true)
    expect(Object.getOwnPropertyNames(video).filter((n) => ['duration', 'currentTime', 'seeking'].includes(n))).toEqual([])
  })

  it('gives an immediate replay priority over the former Out during reload', async () => {
    const { hls, video, fence, heard } = make()
    await fence.close(8, 7.98, () => {})
    video.currentTime = 7.98
    fence.open()
    await settle()
    video.dispatchEvent(new Event('seeking')) // the original pause settling
    expect(hls.startLoad).toHaveBeenCalledTimes(1)
    video.currentTime = 0
    video.dispatchEvent(new Event('seeking'))
    expect(hls.startLoad).toHaveBeenLastCalledWith(-1, true)
    expect(heard.buffered).toHaveLength(0)
    video.dispatchEvent(new Event('seeking'))
    expect(hls.startLoad).toHaveBeenCalledTimes(1)
    expect(video.currentTime).toBe(0)
  })

  it('keeps the last drag target while refetching instead of restarting for the first seek', async () => {
    const { hls, video, fence, heard } = make()
    await fence.close(8, 7.98, () => {})
    video.currentTime = 7.98
    fence.open()
    await settle()
    for (const t of [6.2, 5, 4.9]) {
      video.currentTime = t
      video.dispatchEvent(new Event('seeking'))
    }
    heard.buffered.forEach(fn => fn('buffered', {}))
    expect(hls.startLoad.mock.calls).toEqual([[-1, true]])
    expect(video.currentTime).toBe(4.9)
  })

  it('leaves ordinary backward seeks alone after the refetch finishes', async () => {
    const { hls, video, fence, heard } = make()
    await fence.close(8, 7.98, () => {})
    fence.open()
    await settle()
    heard.buffered.forEach(fn => fn('buffered', {}))
    video.currentTime = 2
    video.dispatchEvent(new Event('seeking'))
    expect(hls.startLoad).toHaveBeenCalledTimes(1)
    expect(video.currentTime).toBe(2)
  })

  it('reloads from a loop target requested during reopen, including zero', async () => {
    const { hls, video, fence } = make()
    await fence.close(8, 7.98, () => {})
    fence.open()
    video.currentTime = 0
    await settle()
    expect(hls.forgetTrimmed).toHaveBeenCalledWith(8)
    expect(hls.startLoad).toHaveBeenCalledWith(0, false)
  })

  it('a seek past the shot gets there, and reads so at once', async () => {
    const { film: f, video, fence } = make()
    await fence.close(8, 7.98, () => {})
    video.currentTime = 15
    expect(video.currentTime).toBe(15)
    expect(video.seeking).toBe(true)
    await settle()
    expect(f.at).toBe(15)
  })

  it("the element's own way of being sought (lib/keep-seeks) is used, and put back", async () => {
    const { video, fence } = make()
    const asked: number[] = []
    const own = { configurable: true, get: () => film.at, set: (t: number) => { asked.push(t); film.at = t } }
    Object.defineProperty(video, 'currentTime', own)
    await fence.close(8, 7.98, () => {})
    video.currentTime = 6
    video.currentTime = 15
    await settle()
    expect(asked).toEqual([6, 15])
    expect(Object.getOwnPropertyDescriptor(video, 'currentTime')!.set).toBe(own.set)
  })

  it('a player handed on, attached already, is still known', async () => {
    const { hls, video, detach } = make()
    detach()
    const events = { LEVEL_SWITCHING: 'switching', BUFFER_APPENDING: 'append', BUFFER_CREATED: 'created', MEDIA_ATTACHED: 'attached', FRAG_BUFFERED: 'buffered', BUFFER_FLUSHING: 'flushing', BUFFER_FLUSHED: 'flushed' } as unknown as typeof Events
    attachShotFence(video, hls as unknown as Hls, events)
    expect(await shotFence(video)!.close(8, 7.98, () => {})).toBe(true)
  })

  it('nothing is done for the last shot of the film', async () => {
    const { hls, fence } = make()
    expect(await fence.close(20, 19.98, () => {})).toBe(false)
    expect(hls.stopLoad).not.toHaveBeenCalled()
  })

  it('does not blacklist a shot or its film when changing quality interrupts a trim', async () => {
    const { hls, fence, heard, detach } = make()
    hls.trim.mockImplementation((_e, { startOffset }) => {
      for (const fn of heard.switching ?? []) fn('switching', { level: 1 })
      film.end = startOffset - 0.1
    })
    for (const end of [8, 9]) {
      expect(await fence.close(end, end - 0.02, vi.fn())).toBe(false)
      await settle()
      expect(fence.unfit(end)).toBe(false)
    }
    expect(fence.unfit(10)).toBe(false)
    hls.trim.mockImplementation((_e, { startOffset }) => { film.end = startOffset })
    expect(await fence.close(8, 7.98, vi.fn())).toBe(true)
    detach()
    expect(heard.switching).toHaveLength(0)
  })

  it('does not count missing coverage before a trim as a damaged Out', async () => {
    const { fence } = make()
    film.end = 7
    expect(await fence.close(8, 7.98, vi.fn())).toBe(false)
    expect(fence.unfit(8)).toBe(false)
  })

  it('a film with B-frames, whose last frames go with what follows: opened again, and not tried again', async () => {
    const { film: f, hls, fence } = make()
    hls.trim.mockImplementation((_e: string, d: { startOffset: number }) => { f.end = Math.min(f.end, d.startOffset - 0.0834) })
    expect(await fence.close(8, 7.98, () => {})).toBe(false)
    expect(fence.unfit(8)).toBe(true)
    expect(fence.unfit(9)).toBe(false)
    await settle()
    expect(await fence.close(9, 8.98, () => {})).toBe(false)
    expect(fence.unfit(10)).toBe(true)
    await settle()
    expect(f.state).toBe('open')
    expect(f.end).toBe(20)
    expect(fence.over()).toBe(false)
  })

  it.each(['reset', 'redraw', 'scrub', 'play', 'disposed', 'already moved'])(
    'only restores the paused Out on a replacement decoder after replay (%s)', async action => {
      const { film: f, video, fence, heard, detach } = make()
      const rest = 15.5 * 1001 / 24000
      f.at = 6.5 * 1001 / 24000
      expect(await fence.close(16 * 1001 / 24000, rest, vi.fn())).toBe(true)
      video.currentTime = rest
      fence.open()
      await settle()
      if (action === 'redraw') {
        f.at = rest + 0.0016
        video.dispatchEvent(new Event('seeking'))
      }
      if (action === 'scrub') {
        video.currentTime = 0
        video.dispatchEvent(new Event('seeking'))
      }
      if (action === 'play') video.dispatchEvent(new Event('play'))
      f.at = 0
      heard.attached.forEach(fn => fn('attached', { mediaSource: setup().source }))
      if (action === 'disposed') detach()
      if (action === 'already moved') f.at = 4
      video.dispatchEvent(new Event('loadedmetadata'))
      expect(f.at).toBe(action === 'already moved' ? 4 : 0)
      Object.defineProperty(video, 'readyState', { value: 2 })
      video.dispatchEvent(new Event('loadeddata'))
      expect(f.at).toBe(action === 'reset' || action === 'redraw' ? rest : action === 'already moved' ? 4 : 0)
      f.at = 0
      video.dispatchEvent(new Event('loadeddata'))
      expect(f.at).toBe(0)
    },
  )

  it.each([false, true])('captures the final pause before the clock resets (explicit zero %s)', async zero => {
    vi.spyOn(HTMLMediaElement.prototype, 'ended', 'get').mockReturnValue(true)
    const { video, heard, fence, hls } = make()
    await fence.close(8, 7.98, vi.fn())
    film.at = 8
    video.dispatchEvent(new Event('pause'))
    film.at = 0
    if (zero) video.dispatchEvent(new CustomEvent('ff-paused-seek', { detail: 0 }))
    heard.attached.forEach(fn => fn('attached', { mediaSource: setup().source }))
    expect(hls.startLoad).toHaveBeenCalledWith(zero ? 0 : 7.98)
  })

  it.each([0, 3 / 24, 47 / 24])('keeps the last requested time %s when a replacement reports the old clock', target => {
    const { video, heard, hls } = make()
    for (const detail of [2, 0, target]) video.dispatchEvent(new CustomEvent('ff-paused-seek', { detail }))
    film.at = 5
    heard.attached.forEach(fn => fn('attached', { mediaSource: setup().source }))
    expect(hls.startLoad).toHaveBeenLastCalledWith(target)
    Object.defineProperty(video, 'readyState', { value: 2 })
    video.dispatchEvent(new Event('loadeddata'))
    expect(film.at).toBeCloseTo(target)
  })

  it.each([0, 3/24])('keeps a seek to %s while the closing decoder still reports ready', async target => {
    const { video, heard, source, hls, fence } = make()
    video.src = 'blob:https://example.test/shot'
    await fence.close(8, 7.98, vi.fn())
    film.at = 7.98
    fence.open()
    await settle()
    Object.defineProperty(video, 'readyState', { configurable: true, value: 4 })
    source.dispatchEvent(new Event('sourceclose'))
    video.dispatchEvent(new CustomEvent('ff-paused-seek', { detail: target }))
    video.dispatchEvent(new Event('seeking')) // stale clock still at the former Out
    heard.attached.forEach(fn => fn('attached', { mediaSource: setup().source }))
    expect(hls.startLoad).toHaveBeenLastCalledWith(target)
    video.dispatchEvent(new Event('loadeddata'))
    expect(film.at).toBeCloseTo(target)
  })

  it('preserves a pending zero when the trimmed decoder closes during reopen', async () => {
    const { video, heard, hls, fence } = make()
    await fence.close(8, 7.98, vi.fn())
    film.at = 7.98
    fence.open()
    film.state = 'closed'
    video.currentTime = 0
    await settle()
    film.at = 0
    heard.attached.forEach(fn => fn('attached', { mediaSource: setup().source }))
    expect(hls.startLoad).toHaveBeenLastCalledWith(0)
  })

  it('honors a seek to zero during a second decoder replacement after a full reopen', () => {
    const { video, heard, hls } = make()
    film.at = 0
    video.dispatchEvent(new CustomEvent('ff-paused-seek', { detail: 0 }))
    heard.attached.forEach(fn => fn('attached', { mediaSource: setup().source }))
    expect(hls.startLoad).toHaveBeenCalledWith(0)
  })

  it.each(['stall', 'early seeked', 'play', 'scrub', 'loadeddata', 'detach'])(
    'bounds WebKit reloads after metadata (%s)', async action => {
      vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('AppleWebKit/605.1.15 Safari/605.1.15')
      const { video, heard, fence, hls, detach } = make()
      await fence.close(8, 7.98, vi.fn())
      video.currentTime = 7.98
      fence.open()
      await settle()
      vi.useFakeTimers()
      try {
        const replace = () => {
          film.at = 0
          heard.attached.forEach(fn => fn('attached', { mediaSource: setup().source }))
          vi.advanceTimersByTime(1000)
          video.dispatchEvent(new Event('loadedmetadata'))
        }
        replace()
        expect(hls.reopen).not.toHaveBeenCalled()
        if (action === 'detach') detach()
        else if (action === 'scrub') {
          video.currentTime = 3
          video.dispatchEvent(new Event('seeking'))
        } else if (action === 'early seeked') {
          Object.defineProperty(video, 'readyState', { value: 1 })
          video.dispatchEvent(new Event('seeked'))
        } else if (action !== 'stall') {
          if (action === 'loadeddata') Object.defineProperty(video, 'readyState', { value: 2 })
          video.dispatchEvent(new Event(action))
        }
        vi.advanceTimersByTime(1000)
        const shouldReopen = action === 'stall' || action === 'early seeked'
        if (shouldReopen) {
          expect(hls.reopen).toHaveBeenCalledWith(7.98)
          replace()
          vi.advanceTimersByTime(1000)
        }
        expect(hls.reopen).toHaveBeenCalledTimes(shouldReopen ? 1 : 0)
      } finally {
        vi.useRealTimers()
      }
    },
  )

  it('recovers a sealed stream at its last real position, even after the media clock resets', async () => {
    const { video, heard, fence, hls } = make()
    await fence.close(8, 7.98, vi.fn())
    film.at = 6.25
    // recoverMediaError reads the playhead before detaching the old video.
    expect(video.currentTime).toBe(6.25)
    film.at = 0
    heard.attached.forEach(fn => fn('attached', { mediaSource: setup().source }))
    expect(hls.startLoad).toHaveBeenCalledWith(6.25)
    expect(hls.startLoad).toHaveBeenCalledTimes(1)
  })

  it.each(['play', 'cancel', 'timeout'])('waits for Chromium to paint after the trim seek: %s', async mode => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Chrome/140')
    const { video, fence } = make()
    film.at = 5
    Object.defineProperties(video, {
      buffered: { value: {length: 1, start: () => 0, end: () => 20} },
      readyState: {value: 4},
    })
    vi.spyOn(fence, 'close').mockResolvedValue(true)
    const start = vi.fn()
    const seal = sealShot(video, {inline: true, from: 5, to: 5.28, rest: 5.26, start, out: vi.fn()})!
    await settle()
    vi.useFakeTimers()
    try {
      if (mode === 'timeout') vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1)
      video.dispatchEvent(new Event('seeked'))
      expect(start).not.toHaveBeenCalled()
      if (mode === 'cancel') seal.release()
      vi.advanceTimersByTime(70)
      expect(start).toHaveBeenCalledTimes(mode === 'play' ? 1 : 0)
      vi.advanceTimersByTime(200)
      expect(start).toHaveBeenCalledTimes(mode === 'cancel' ? 0 : 1)
    } finally {
      seal.release()
      vi.restoreAllMocks()
      vi.useRealTimers()
    }
  })

  it('stops trying to trim a source that reopens after every close', async () => {
    const { video, fence } = make()
    Object.defineProperty(video, 'buffered', { value: {length: 1, start: () => 0, end: () => 20} })
    const close = vi.spyOn(fence, 'close').mockResolvedValue(true)
    const lost = vi.fn()
    const seal = sealShot(video, { from: 5, to: 8, rest: 7.98, start: vi.fn(), out: vi.fn(), lost })!
    try {
      await settle()
      close.mock.calls[0][2]()
      await settle()
      close.mock.calls[1][2]()
      await settle()
      expect(lost).toHaveBeenCalledTimes(2)
      expect(close).toHaveBeenCalledTimes(2)
      expect(seal.on()).toBe(false)
    } finally {
      seal.release()
    }
  })

  it('re-enables the section clock without re-trimming a reset to zero', async () => {
    const { video, heard, hls } = make()
    const lost = vi.fn()
    Object.defineProperty(video, 'buffered', { value: {length: 1, start: () => 0, end: () => 20} })
    const seal = sealShot(video, { from: 5, to: 8, rest: 7.98, start: vi.fn(), out: vi.fn(), lost })!
    try {
      await settle()
      expect(seal.on()).toBe(true)
      film.at = 0
      film.length = 20
      const replacement = setup().source
      heard.attached.forEach(fn => fn('attached', { mediaSource: replacement }))
      expect(seal.on()).toBe(false)
      expect(lost).toHaveBeenCalledOnce()
      expect(hls.stopLoad).toHaveBeenCalledOnce()
    } finally {
      seal.release()
    }
  })

  it('restores the real clock and backup stop once when hls.js replaces a sealed source', async () => {
    const { source, heard, fence, video, hls } = make()
    const lost = vi.fn(() => expect(video.currentTime).toBe(10))
    await fence.close(8, 7.98, lost)
    const attach = (mediaSource: MediaSource) => heard.attached.forEach(fn => fn('attached', { mediaSource }))
    attach(source)
    expect(lost).not.toHaveBeenCalled()
    film.at = 10
    film.length = 25
    const replacement = setup().source
    attach(replacement)
    attach(replacement)
    source.dispatchEvent(new Event('sourceopen'))
    expect(lost).toHaveBeenCalledTimes(1)
    expect(video.duration).toBe(25)
    expect(hls.startLoad).toHaveBeenCalledTimes(1)
    expect(Object.hasOwn(video, 'currentTime')).toBe(false)
  })

  it('cancels an in-flight trim before it can seal the replacement stream', async () => {
    const { fence, heard, video } = make()
    const lost = vi.fn()
    const closing = fence.close(8, 7.98, lost)
    const next = setup()
    next.film.end = 8
    const replacement = next.source
    heard.attached.forEach(fn => fn('attached', { mediaSource: replacement }))
    expect(await closing).toBe(false)
    expect(replacement.readyState).toBe('open')
    expect(lost).not.toHaveBeenCalled()
    expect(Object.hasOwn(video, 'currentTime')).toBe(false)
  })

  it('never applies an old reopen or pending seek to the next source', async () => {
    const { fence, heard, video, hls } = make()
    const lost = vi.fn()
    await fence.close(8, 7.98, lost)
    video.currentTime = 15
    const replacement = setup().source
    replacement.duration = 30
    heard.attached.forEach(fn => fn('attached', { mediaSource: replacement }))
    await settle()
    expect(replacement.duration).toBe(30)
    expect(video.currentTime).toBe(5)
    expect(lost).not.toHaveBeenCalled()
    expect(hls.startLoad).toHaveBeenCalledTimes(1)
  })

  it('opened by something else: told, and as it was', async () => {
    const { film: f, source, fence } = make()
    const lost = vi.fn()
    await fence.close(8, 7.98, lost)
    // Late word of its own opening isn't that.
    source.dispatchEvent(new Event('sourceopen'))
    expect(lost).not.toHaveBeenCalled()
    f.state = 'open'
    source.dispatchEvent(new Event('sourceopen'))
    expect(lost).toHaveBeenCalledTimes(1)
  })
})
