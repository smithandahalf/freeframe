import * as React from 'react'
import { SWRConfig, useSWRConfig } from 'swr'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'

const get = vi.fn()
vi.mock('@/lib/api', () => ({ api: { get: (...a: unknown[]) => get(...a) } }))

import { streamPath, useAssetStream, useStreamRecovery } from '../use-asset-stream'

let n = 0
beforeEach(() => {
  n = 0
  get.mockReset()
  get.mockImplementation(async () => ({ url: `https://nas.test/master.m3u8?token=${++n}` }))
})

/**
 * The server asked again now, as a player opening half a minute or more after
 * the last one does (SWR answers sooner ones itself, without asking).
 */
async function askAgain(mutate: (key: string) => Promise<unknown>, path: string) {
  const asked = get.mock.calls.length
  await act(async () => {
    await mutate(path)
  })
  expect(get.mock.calls.length).toBe(asked + 1)
}

/** One page's shared answers. */
function page() {
  const cache = new Map()
  return function Page({ children }: { children: React.ReactNode }) {
    return <SWRConfig value={{ provider: () => cache as never, dedupingInterval: 0 }}>{children}</SWRConfig>
  }
}

describe('useAssetStream', () => {
  it('a quick look opening asks again, and the viewer behind keeps its address', async () => {
    const wrapper = page()
    const both = renderHook(
      ({ look }: { look: boolean }) => {
        const main = useAssetStream(streamPath('a', 'v1')).url
        const quick = useAssetStream(look ? streamPath('a', 'v1') : null).url
        const { mutate } = useSWRConfig()
        return { main, quick, mutate }
      },
      { wrapper, initialProps: { look: false } },
    )
    await waitFor(() => expect(both.result.current.main).toContain('token=1'))
    const seen = new Set<string | null>()
    both.rerender({ look: true })
    seen.add(both.result.current.main)
    await waitFor(() => expect(both.result.current.quick).not.toBeNull())
    await askAgain(both.result.current.mutate, streamPath('a', 'v1'))
    seen.add(both.result.current.main)
    both.rerender({ look: false })
    seen.add(both.result.current.main)
    expect([...seen]).toEqual(['https://nas.test/master.m3u8?token=1'])
  })

  it('another version is another address', async () => {
    const h = renderHook(({ v }: { v: string }) => useAssetStream(streamPath('a', v)).url, { wrapper: page(), initialProps: { v: 'v1' } })
    await waitFor(() => expect(h.result.current).toContain('token=1'))
    h.rerender({ v: 'v2' })
    expect(h.result.current).toBeNull()
    await waitFor(() => expect(h.result.current).toContain('token=2'))
  })

  it('no film, no request', () => {
    expect(renderHook(() => useAssetStream(null).url, { wrapper: page() }).result.current).toBeNull()
    expect(get).not.toHaveBeenCalled()
  })
})

describe('an address running out', () => {
  const HOUR = 60 * 60 * 1000
  const start = Date.UTC(2026, 11, 22, 17)
  let now = start
  beforeEach(() => {
    now = start
    vi.spyOn(Date, 'now').mockImplementation(() => now)
  })
  afterEach(() => vi.restoreAllMocks())

  const stamp = (t: number) => new Date(t).toISOString().replace(/[-:]|\.\d+/g, '')
  /** A plain file, as the server signs it: an hour. */
  const file = () => ({ url: `https://nas.test/film.mp4?X-Amz-Date=${stamp(now)}&X-Amz-Expires=3600&n=${++n}` })
  /** A stream: a day. */
  const hls = () => ({ url: `https://nas.test/master.m3u8?n=${++n}&token=h.${btoa(JSON.stringify({ exp: (now + 24 * HOUR) / 1000 }))}.s` })
  /** One that doesn't say. */
  const plain = () => ({ url: `https://nas.test/film.mp4?n=${++n}` })

  function player(path: string, playing = false, wrapper = page()) {
    const video = document.createElement('video')
    let paused = !playing
    Object.defineProperty(video, 'paused', { get: () => paused })
    video.play = vi.fn(async () => {
      paused = false
    })
    const h = renderHook(
      ({ error, on }: { error: string | null; on?: string }) => {
        const stream = useAssetStream(on ?? path)
        useStreamRecovery(stream, { current: video }, error)
        return { url: stream.url, mutate: useSWRConfig().mutate }
      },
      { wrapper, initialProps: { error: null } as { error: string | null; on?: string } },
    )
    return { h, video, wrapper }
  }
  const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 30))))
  const comeBack = async () => {
    act(() => void window.dispatchEvent(new Event('focus')))
    await settle()
  }

  it('a file (an hour): a failed player gets a new address, at the same place, playing on', async () => {
    get.mockImplementation(async () => file())
    const { h, video } = player(streamPath('f', 'v1'), true)
    await waitFor(() => expect(h.result.current.url).toContain('n=1'))
    video.currentTime = 1234.5
    now += HOUR + 1000 // well inside the twelve hours once assumed
    h.rerender({ error: 'Video playback error' })
    await waitFor(() => expect(h.result.current.url).toContain('n=2'))
    video.currentTime = 0 // opened again
    video.dispatchEvent(new Event('canplay'))
    expect(video.currentTime).toBe(1234.5)
    expect(video.play).toHaveBeenCalledTimes(1)
  })

  it('an address of unknown age: kept while it works, replaced when the player fails', async () => {
    get.mockImplementation(async () => plain())
    const { h } = player(streamPath('f', 'v2'))
    await waitFor(() => expect(h.result.current.url).toContain('n=1'))
    now += 100 * HOUR
    await askAgain(h.result.current.mutate, streamPath('f', 'v2'))
    await comeBack()
    expect(h.result.current.url).toContain('n=1')
    h.rerender({ error: 'HLS error: networkError' })
    await waitFor(() => expect(h.result.current.url).toContain('n=3'))
  })

  it('its age is never forgotten, however many films were opened since', async () => {
    get.mockImplementation(async () => file())
    const { h, wrapper } = player(streamPath('f', 'v3'))
    await waitFor(() => expect(h.result.current.url).toContain('n=1'))
    const others = renderHook(({ i }: { i: number }) => useAssetStream(streamPath('other', `v${i}`)).url, { wrapper, initialProps: { i: 0 } })
    for (let i = 1; i <= 210; i++) others.rerender({ i })
    await settle()
    now += HOUR + 1000
    const before = h.result.current.url
    await comeBack()
    await waitFor(() => expect(h.result.current.url).not.toBe(before))
    expect(h.result.current.url).toContain('film.mp4')
  })

  it('playing on an address that has run out: not reloaded by a new answer, nor by coming back', async () => {
    get.mockImplementation(async () => file())
    const { h } = player(streamPath('f', 'v4'), true)
    await waitFor(() => expect(h.result.current.url).toContain('n=1'))
    now += 2 * HOUR
    await askAgain(h.result.current.mutate, streamPath('f', 'v4'))
    await comeBack()
    expect(h.result.current.url).toContain('n=1')
  })

  it('come back to it paused: renewed once it has run out, not before', async () => {
    get.mockImplementation(async () => hls())
    const { h } = player(streamPath('f', 'v5'))
    await waitFor(() => expect(h.result.current.url).toContain('n=1'))
    now += 20 * HOUR
    await comeBack()
    expect(h.result.current.url).toContain('n=1')
    now += 5 * HOUR
    await comeBack()
    await waitFor(() => expect(h.result.current.url).toContain('n=2'))
  })

  it('a player opening does not start on a remembered address that has run out', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] })
    try {
      get.mockImplementation(async () => file())
      const path = streamPath('f', 'v6')
      const wrapper = page()
      const first = renderHook(() => useAssetStream(path).url, { wrapper })
      await act(async () => void (await vi.advanceTimersByTimeAsync(50)))
      expect(first.result.current).toContain('n=1')
      first.unmount()
      now += 2 * HOUR
      await vi.advanceTimersByTimeAsync(31_000) // past SWR's half minute
      const urls: (string | null)[] = []
      renderHook(() => urls.push(useAssetStream(path).url), { wrapper })
      await act(async () => void (await vi.advanceTimersByTimeAsync(50)))
      expect(get).toHaveBeenCalledTimes(2)
      expect(urls[0]).toBeNull()
      expect(urls.filter(Boolean).every((u) => u?.includes('n=2'))).toBe(true)
      expect(urls[urls.length - 1]).toContain('n=2')
    } finally {
      vi.useRealTimers()
    }
  })

  it('one that never says: the server is asked, and its answer taken even when it is the same', async () => {
    get.mockImplementation(async () => ({ url: 'https://nas.test/open/film.mp4' }))
    const path = streamPath('f', 'v9')
    const wrapper = page()
    const first = renderHook(() => useAssetStream(path).url, { wrapper })
    await waitFor(() => expect(first.result.current).toBe('https://nas.test/open/film.mp4'))
    const second = renderHook(() => useAssetStream(path).url, { wrapper })
    expect(second.result.current).toBeNull()
    await waitFor(() => expect(second.result.current).toBe('https://nas.test/open/film.mp4'))
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('no answer from the server: the one left behind is tried', async () => {
    get.mockImplementation(async () => plain())
    const path = streamPath('f', 'v10')
    const wrapper = page()
    const first = renderHook(() => useAssetStream(path).url, { wrapper })
    await waitFor(() => expect(first.result.current).toContain('n=1'))
    get.mockImplementation(async () => {
      throw new Error('offline')
    })
    const second = renderHook(() => useAssetStream(path).url, { wrapper })
    await waitFor(() => expect(second.result.current).toContain('n=1'))
  })

  it('leaves decoder recovery alone when the address is unchanged', async () => {
    const url = 'https://nas.test/open/film.m3u8'
    get.mockImplementation(async () => ({ url }))
    const { h, video } = player(streamPath('f', 'same'))
    await waitFor(() => expect(h.result.current.url).toBe(url))
    video.currentTime = 0 // temporary clock during MediaSource replacement
    h.rerender({ error: 'Video playback error' })
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2))
    video.currentTime = 1.125 // decoder recovered its position
    video.dispatchEvent(new Event('canplay'))
    expect(video.currentTime).toBe(1.125)
    expect(video.play).not.toHaveBeenCalled()
  })

  it.each([0.02, 0.3, 0.49])('recovery is on the very frame: opened %s s away, it is put back exactly', async (off) => {
    get.mockImplementation(async () => file())
    const { h, video } = player(streamPath('f', 'x1'))
    await waitFor(() => expect(h.result.current.url).toContain('n=1'))
    const frame = 23598.5 / 24 // the middle of a frame
    video.currentTime = frame
    now += HOUR + 1000
    h.rerender({ error: 'Video playback error' })
    await waitFor(() => expect(h.result.current.url).toContain('n=2'))
    video.currentTime = frame + off
    video.dispatchEvent(new Event('canplay'))
    expect(video.currentTime).toBe(frame)
    expect(video.play).not.toHaveBeenCalled() // it was paused
    // Once: moved by hand after that, it stays.
    video.currentTime = 5
    video.dispatchEvent(new Event('canplay'))
    expect(video.currentTime).toBe(5)
  })

  it('scrubbed while the new address was on its way: put back where it was left', async () => {
    get.mockImplementation(async () => file())
    const { h, video } = player(streamPath('f', 'x2'))
    await waitFor(() => expect(h.result.current.url).toContain('n=1'))
    let answer = () => {}
    get.mockImplementation(() => new Promise((r) => (answer = () => r(file()))))
    video.currentTime = 100
    now += HOUR + 1000
    h.rerender({ error: 'Video playback error' })
    video.currentTime = 200
    await act(async () => answer())
    await waitFor(() => expect(h.result.current.url).toContain('n=2'))
    video.currentTime = 0
    video.dispatchEvent(new Event('canplay'))
    expect(video.currentTime).toBe(200)
  })

  it('a late answer, after moving to another version: that one keeps its address and its place', async () => {
    get.mockImplementation(async () => file())
    const { h, video } = player(streamPath('f', 'x3'), true)
    await waitFor(() => expect(h.result.current.url).toContain('n=1'))
    let answer = () => {}
    get.mockImplementation(() => new Promise((r) => (answer = () => r(file()))))
    video.currentTime = 1234.5
    now += HOUR + 1000
    h.rerender({ error: 'Video playback error' }) // asks
    const late = answer
    get.mockImplementation(async () => file())
    h.rerender({ error: null, on: streamPath('f', 'x4') })
    await waitFor(() => expect(h.result.current.url).toContain('n=2'))
    video.currentTime = 7
    await act(async () => late())
    await settle()
    video.dispatchEvent(new Event('canplay'))
    expect(h.result.current.url).toContain('n=2')
    expect(video.currentTime).toBe(7)
    expect(video.play).not.toHaveBeenCalled()
    // Nor on coming back to the first: its old place is not put on it.
    h.rerender({ error: null, on: streamPath('f', 'x3') })
    await waitFor(() => expect(h.result.current.url).not.toBeNull())
    video.currentTime = 9
    video.dispatchEvent(new Event('canplay'))
    expect(video.currentTime).toBe(9)
  })

  it('moved to another film after the renewal, before it could play: the other is not moved', async () => {
    get.mockImplementation(async () => file())
    const { h, video } = player(streamPath('f', 'x5'), true)
    await waitFor(() => expect(h.result.current.url).toContain('n=1'))
    video.currentTime = 1234.5
    now += HOUR + 1000
    h.rerender({ error: 'Video playback error' })
    await waitFor(() => expect(h.result.current.url).toContain('n=2'))
    h.rerender({ error: null, on: streamPath('g', 'x5') })
    await waitFor(() => expect(h.result.current.url).toContain('n=3'))
    video.currentTime = 7
    video.dispatchEvent(new Event('canplay'))
    expect(video.currentTime).toBe(7)
    expect(video.play).not.toHaveBeenCalled()
  })

  it('a fault that is not the address is left alone; one that keeps failing is not asked for over and over', async () => {
    get.mockImplementation(async () => file())
    const good = player(streamPath('f', 'v7'))
    await waitFor(() => expect(good.h.result.current.url).toContain('n=1'))
    good.h.rerender({ error: 'Video playback error' })
    await settle()
    expect(get).toHaveBeenCalledTimes(1)

    get.mockImplementation(async () => plain())
    const bad = player(streamPath('f', 'v8'))
    await waitFor(() => expect(bad.h.result.current.url).toContain('n=2'))
    bad.h.rerender({ error: 'Video playback error' })
    await waitFor(() => expect(bad.h.result.current.url).toContain('n=3'))
    await settle()
    expect(get).toHaveBeenCalledTimes(3)
  })
})
