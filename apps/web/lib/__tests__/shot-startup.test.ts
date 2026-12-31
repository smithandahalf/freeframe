import { afterEach, expect, it, vi } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { api } from '../api'
import { monitorMaster, rememberMonitorMaster } from '../monitor-master'
import { useQuickLookSource } from '../quick-look-quality'
import { requestThumbnail } from '../shot-thumbnails'
import { shotOpeningReady, shotStartup } from '../shot-startup'

vi.mock('../api', () => ({ api: { get: vi.fn() } }))
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('opens Quick Look at the chosen quality from a warm signed monitor master without another request', async () => {
  const url = '/stream/master.m3u8?Expires=4102444800&Signature=a'
  const absolute = new URL(url, window.location.href).href
  const text = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=400000,RESOLUTION=1280x720\n720.m3u8\n'
  rememberMonitorMaster(absolute, text)
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  const hook = renderHook(() => useQuickLookSource(url, 'best'))
  await waitFor(() => expect(hook.result.current.src).toBe(new URL('720.m3u8', absolute).href))
  expect(fetch).not.toHaveBeenCalled()
  expect(monitorMaster(url + 'b')).toBeUndefined()
  vi.spyOn(Date,'now').mockReturnValue(Date.now()+31000)
  expect(monitorMaster(url)).toBeUndefined()
})

it('limits simultaneous stills, coalesces duplicates and skips rows scrolled past', async () => {
  const done: (() => void)[] = []
  const get = vi.mocked(api.get)
  get.mockImplementation(() => new Promise(resolve => done.push(() => resolve({ url:'frame' }))))
  const show = vi.fn()
  requestThumbnail('1', url => show(url))
  requestThumbnail('1', url => show(url))
  requestThumbnail('2', show)
  const stop = requestThumbnail('3', show)
  requestThumbnail('4', show)
  stop()
  expect(get).toHaveBeenCalledTimes(2)
  done[0]()
  await waitFor(() => expect(get).toHaveBeenCalledTimes(3))
  expect(get.mock.calls.map(call => call[0])).toEqual(['1','2','4'])
  done[1]()
  done[2]()
  await waitFor(() => expect(show).toHaveBeenCalledTimes(4))
})

it('separates the click delay, setup and first verified picture, ignoring loops', () => {
  const now = vi.spyOn(performance,'now').mockReturnValue(300)
  const load = shotStartup(20)
  now.mockReturnValue(450)
  load.seek()
  now.mockReturnValue(900)
  load.shown()
  now.mockReturnValue(2000)
  load.seek()
  load.shown()
  expect(load.summary()).toBe('880 ms to first frame · 280 ms click delay · 150 ms setup · 450 ms seek and frame check')
})

it('lets the first picture settle after a stall without holding normal starts', () => {
  expect(shotOpeningReady(16, 16, 19, 42)).toBe(false)
  expect(shotOpeningReady(32, 16, 19, 42)).toBe(true)
  expect(shotOpeningReady(110, 94, 19, 42)).toBe(false)
  expect(shotOpeningReady(127, 17, 19, 42)).toBe(true)
  expect(shotOpeningReady(175, 65, 19, 42)).toBe(true)
})
