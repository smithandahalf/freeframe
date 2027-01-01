import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { isWebKitOnly } from '../hls-bandwidth'
import { shortAudioBuffers, trackPlaybackLatency } from '../playback-latency'

vi.mock('../workspace-mode', () => ({ workspaceEnabled: () => true }))
vi.mock('../hls-bandwidth', () => ({ isWebKitOnly: vi.fn(() => true) }))

const opened = vi.fn()
const closed = vi.fn(async () => {})
const release: (() => void)[] = []
function viewer(rate?: number) {
  const v = document.createElement('video')
  if (rate) {
    const stage = document.createElement('div')
    stage.dataset.twinFps = String(rate)
    stage.appendChild(v)
  }
  const dispose = trackPlaybackLatency(v)
  if (dispose) release.push(dispose)
  return v
}
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('AudioContext', class {
    state = 'running'
    baseLatency = 0.003
    close = closed
    constructor(options: AudioContextOptions) { opened(options) }
  })
})
afterEach(() => {
  release.splice(0).forEach(fn => fn())
  vi.runOnlyPendingTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  vi.useRealTimers()
})

it('shares one clock and waits for both players to rest', () => {
  const a = viewer(), b = viewer()
  expect(opened).not.toHaveBeenCalled()
  document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' }))
  expect(shortAudioBuffers()).toBe(true)
  Object.defineProperty(b, 'paused', { configurable: true, value: false })
  b.dispatchEvent(new Event('play'))
  a.dispatchEvent(new Event('pause'))
  expect(opened).toHaveBeenCalledExactlyOnceWith({ latencyHint: 'interactive' })
  vi.advanceTimersByTime(31000)
  expect(closed).not.toHaveBeenCalled()
  Object.defineProperty(b, 'paused', { value: true })
  b.dispatchEvent(new Event('pause'))
  vi.advanceTimersByTime(30000)
  expect(closed).toHaveBeenCalledOnce()
  expect(shortAudioBuffers()).toBe(false)
})

it('keeps the clock through a tool switch and drops listeners on exit', () => {
  viewer()
  document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' }))
  release.pop()?.()
  viewer()
  vi.advanceTimersByTime(750)
  expect(shortAudioBuffers()).toBe(true)
  release.pop()?.()
  vi.advanceTimersByTime(500)
  document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' }))
  expect(opened).toHaveBeenCalledOnce()
  expect(shortAudioBuffers()).toBe(false)
})

it('uses ordinary timing when unavailable, blocked or on another browser', () => {
  vi.mocked(isWebKitOnly).mockReturnValueOnce(false)
  viewer()
  document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' }))
  expect(opened).not.toHaveBeenCalled()
  vi.stubGlobal('AudioContext', class { constructor() { throw new Error('blocked') } })
  viewer()
  document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' }))
  expect(shortAudioBuffers()).toBe(false)
  vi.stubGlobal('AudioContext', class { state = 'running'; baseLatency = 0.085; close = closed })
  viewer()
  document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' }))
  expect(shortAudioBuffers()).toBe(false)
  window.dispatchEvent(new Event('pagehide'))
  expect(closed).toHaveBeenCalledOnce()
})

it('returns both panes to ordinary timing when a high-rate cut opens', () => {
  viewer(24)
  const start = () => document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' }))
  start()
  expect(shortAudioBuffers()).toBe(true)
  viewer(59.94)
  start()
  expect(shortAudioBuffers()).toBe(false)
  expect(opened).toHaveBeenCalledOnce()
  release.pop()?.()
  start()
  expect(shortAudioBuffers()).toBe(true)
})
