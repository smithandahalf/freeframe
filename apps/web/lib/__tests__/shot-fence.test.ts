import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type Hls from 'hls.js'
import type { Events } from 'hls.js'
import { attachShotFence, shotFence } from '../shot-fence'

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
    trigger: vi.fn((_e: string, d: { startOffset: number }) => { film.end = Math.min(film.end, d.startOffset) }),
    stopLoad: vi.fn(),
    startLoad: vi.fn(() => { film.end = 20 }),
  }
  const video = document.createElement('video')
  const events = { BUFFER_CREATED: 'created', MEDIA_ATTACHED: 'attached', FRAG_BUFFERED: 'buffered', BUFFER_FLUSHING: 'flushing' } as unknown as typeof Events
  const detach = attachShotFence(video, hls as unknown as Hls, events)
  heard.attached.forEach((fn) => fn('attached', { mediaSource: source }))
  return { film, hls, source, buffer, video, detach, heard, fence: shotFence(video)! }
}

describe('nothing after the shot', () => {
  const real = ['currentTime', 'duration', 'ended'].map((n) => [n, Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, n)!] as const)
  let film: { length: number; at: number; state: string }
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

  it.each([7.9787, 8.0213])('checks picture independently of the AAC packet ending at %s', async end => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('AppleWebKit/605.1.15 Safari/605.1.15')
    const { source, heard, film: f, hls, buffer, fence } = make()
    const audio = { updating: false, buffered: { length: 1, start: () => 0, end: () => end } }
    ;(source.sourceBuffers as unknown as unknown[]).push(audio)
    heard.created.forEach(fn => fn('created', { tracks: { audio: { buffer: audio }, video: { buffer } } }))
    hls.trigger.mockImplementation(() => { f.end = 8 })
    expect(await fence.close(8, 7.98, () => {})).toBe(true)
    expect(fence.unfit(8)).toBe(false)
    expect(hls.trigger).toHaveBeenCalledTimes(1)
  })

  it('finalizes a combined WebKit stream before judging its temporarily short audio range', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('AppleWebKit/605.1.15 Safari/605.1.15')
    const { source, heard, film: f, hls, buffer, fence } = make()
    heard.created.forEach(fn => fn('created', { tracks: { audiovideo: { buffer } } }))
    hls.trigger.mockImplementation(() => { f.end = 7.6 })
    source.endOfStream = () => { f.end = f.length = 8; f.state = 'ended' }
    expect(await fence.close(8, 7.98, () => {})).toBe(true)
    expect(fence.unfit(8)).toBe(false)
  })

  it('keeps the last picture when WebKit removes any frame overlapping the request', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('AppleWebKit/605.1.15 Safari/605.1.15')
    const { film: f, hls, fence, buffer } = make()
    hls.trigger.mockImplementation((_e, { startOffset }) => { f.end = Math.floor((startOffset - 0.0000001) * 25) / 25 })
    expect(await fence.close(8, 7.98, () => {})).toBe(true)
    expect(f.end).toBe(8)
    expect(fence.unfit()).toBe(false)
    fence.open()
    await settle()
    expect(buffer.remove).toHaveBeenCalledWith(8, Infinity)
  })

  it('trims again if the first request leaves the next picture in WebKit', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('AppleWebKit/605.1.15 Safari/605.1.15')
    const { film: f, hls, fence } = make()
    hls.trigger.mockImplementation((_e, { startOffset }) => { f.end = startOffset >= 8 ? 8.04 : 8 })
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
    expect(hls.startLoad).toHaveBeenCalled()
    expect(Object.getOwnPropertyNames(video).filter((n) => ['duration', 'currentTime', 'seeking'].includes(n))).toEqual([])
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
    const events = { BUFFER_CREATED: 'created', MEDIA_ATTACHED: 'attached', FRAG_BUFFERED: 'buffered', BUFFER_FLUSHING: 'flushing' } as unknown as typeof Events
    attachShotFence(video, hls as unknown as Hls, events)
    expect(await shotFence(video)!.close(8, 7.98, () => {})).toBe(true)
  })

  it('nothing is done for the last shot of the film', async () => {
    const { hls, fence } = make()
    expect(await fence.close(20, 19.98, () => {})).toBe(false)
    expect(hls.stopLoad).not.toHaveBeenCalled()
  })

  it('a film with B-frames, whose last frames go with what follows: opened again, and not tried again', async () => {
    const { film: f, hls, fence } = make()
    hls.trigger.mockImplementation((_e: string, d: { startOffset: number }) => { f.end = Math.min(f.end, d.startOffset - 0.0834) })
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
