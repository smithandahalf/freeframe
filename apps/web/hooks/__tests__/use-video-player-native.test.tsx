import * as React from 'react'
import { act, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useReviewStore } from '@/stores/review-store'
import { useVideoPlayer, type UseVideoPlayerReturn } from '../use-video-player'

/**
 * Safari's own HLS in the players (fork, #386; the 'safari' path, and the
 * quick look): WebKit plays the master
 * playlist itself; the quality menu comes from the master's renditions; a
 * manual choice plays that rendition's playlist, keeping the frame, the play
 * state and the rate, and the reload's own events don't reach the playhead.
 */

const hls = vi.hoisted(() => {
  const instances: unknown[] = []
  class FakeHls {
    static Events = { MANIFEST_PARSED: 'm', ERROR: 'e', LEVEL_SWITCHED: 'l', FRAG_BUFFERED: 'f' }
    static isSupported = () => true
    constructor() {
      instances.push(this)
    }
    on() {}
    off() {}
    loadSource() {}
    attachMedia() {}
    destroy() {}
    startLoad() {}
  }
  return { FakeHls, instances }
})
vi.mock('hls.js', () => ({ default: hls.FakeHls, Events: hls.FakeHls.Events }))

const MASTER_URL = 'http://example.test/stream/hls/master.m3u8?token=t'
const MASTER = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=9000000,RESOLUTION=1920x1080
1080p/playlist.m3u8?token=t
#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720
720p/playlist.m3u8?token=t
`
const SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15'
const realUA = navigator.userAgent

let player: UseVideoPlayerReturn
function Harness({ startAt }: { startAt?: () => number | null }) {
  const value = useVideoPlayer(MASTER_URL, { startAt })
  React.useLayoutEffect(() => { player = value })
  // The fixture attaches the real hook's ref so native events reach its listeners.
  // eslint-disable-next-line react-hooks/refs
  return <video ref={value.videoRef} data-testid="video" />
}

function mount(startAt?: () => number | null) {
  const view = render(<Harness startAt={startAt} />)
  const video = view.getByTestId('video') as HTMLVideoElement
  let time = 0
  let paused = true
  const seeks: number[] = []
  let size = [0, 0]
  Object.defineProperty(video, 'currentTime', {
    configurable: true,
    get: () => time,
    set: (v: number) => {
      time = v
      seeks.push(v)
    },
  })
  Object.defineProperty(video, 'paused', { configurable: true, get: () => paused })
  Object.defineProperty(video, 'duration', { configurable: true, get: () => 600 })
  Object.defineProperty(video, 'videoWidth', { configurable: true, get: () => size[0] })
  Object.defineProperty(video, 'videoHeight', { configurable: true, get: () => size[1] })
  const play = vi.fn(() => {
    paused = false
    return Promise.resolve()
  })
  video.play = play
  return {
    unmount: view.unmount,
    video,
    seeks,
    play,
    setTime: (t: number) => { time = t },
    setPaused: (p: boolean) => { paused = p },
    setSize: (w: number, h: number) => { size = [w, h] },
  }
}

/** Lets the master playlist's fetch and parse finish. */
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })

const fire = (video: HTMLVideoElement, type: string) => act(async () => { video.dispatchEvent(new Event(type)) })

beforeEach(() => {
  useReviewStore.getState().reset()
  hls.instances.length = 0
  window.localStorage.clear()
  window.localStorage.setItem('ff-playback-engine', 'safari')
  Object.defineProperty(window.navigator, 'userAgent', { configurable: true, get: () => SAFARI })
  vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockImplementation((t: string) => (t === 'application/vnd.apple.mpegurl' ? 'maybe' : ''))
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
  vi.stubGlobal('fetch', vi.fn(async () => new Response(MASTER, { status: 200 })))
})

afterEach(() => {
  Object.defineProperty(window.navigator, 'userAgent', { configurable: true, get: () => realUA })
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('useVideoPlayer in Safari: its own HLS', () => {
  it('plays the master playlist natively and lists its renditions', async () => {
    const m = mount()
    await flush()
    expect(hls.instances).toHaveLength(0)
    expect(m.video.src).toBe(MASTER_URL)
    expect(m.video.dataset.engine).toBe('native')
    expect(player.qualityLevels.map((l) => l.label)).toEqual(['1080p', '720p'])
    expect(player.selectedQuality).toBe(-1)
    expect(player.currentQuality).toBe(-1) // no picture yet: no Auto resolution
  })

  it('names the Auto rendition only from the decoded picture', async () => {
    const m = mount()
    await flush()
    m.setSize(1280, 720)
    await fire(m.video, 'resize')
    expect(player.currentQuality).toBe(1)
    m.setSize(1440, 1080) // no rendition is this size
    await fire(m.video, 'resize')
    expect(player.currentQuality).toBe(-1)
  })

  it('opens at the restored playhead once the length is known', async () => {
    const m = mount(() => 42.5)
    await flush()
    await fire(m.video, 'loadedmetadata')
    expect(m.seeks).toEqual([42.5])
  })

  it('opens the film straight at the place; no seek when it did', async () => {
    const m = mount(() => 42.5)
    expect(m.video.src).toBe('')
    await flush()
    expect(m.video.src).toMatch(/^data:application\/vnd\.apple\.mpegurl;base64,/)
    expect(atob(m.video.src.split(',')[1])).toContain('#EXT-X-START:TIME-OFFSET=42.500000,PRECISE=YES')
    m.setTime(42.5)
    await fire(m.video, 'loadedmetadata')
    expect(m.seeks).toEqual([])
  })

  it('if that fails to open, plays the stream as it is', async () => {
    const m = mount(() => 42.5)
    await flush()
    await fire(m.video, 'error')
    expect(m.video.src).toBe(MASTER_URL)
    expect(player.error).toBeNull()
    await fire(m.video, 'loadedmetadata')
    expect(m.seeks).toEqual([42.5])
  })

  it('a manual quality plays that rendition, back on the same frame, still paused', async () => {
    const m = mount()
    await flush()
    await fire(m.video, 'loadedmetadata')
    m.setTime(61.3125)
    act(() => player.setPlaybackRate(1.5))
    await act(async () => player.setQuality(1))
    expect(m.video.src).toBe('http://example.test/stream/hls/720p/playlist.m3u8?token=t')
    expect(player.selectedQuality).toBe(1)
    expect(player.currentQuality).toBe(1)
    // The reload resets the element.
    m.setTime(0)
    m.video.playbackRate = 1
    await fire(m.video, 'timeupdate')
    await fire(m.video, 'loadedmetadata')
    expect(m.video.playbackRate).toBe(1.5)
    expect(m.seeks.at(-1)).toBe(61.3125)
    await fire(m.video, 'seeked')
    expect(m.play).not.toHaveBeenCalled()
    expect(player.currentTime).toBe(61.3125)
  })

  it('a switch while playing plays on from the same time; the reload never moves the playhead', async () => {
    const m = mount()
    await flush()
    await fire(m.video, 'loadedmetadata')
    m.setPaused(false)
    await fire(m.video, 'play')
    m.setTime(12.5)
    useReviewStore.getState().setPlayheadTime(12.5)
    await act(async () => player.setQuality(0))
    // The reload pauses the element and starts it at 0: not the user's.
    m.setPaused(true)
    m.setTime(0)
    await fire(m.video, 'pause')
    await fire(m.video, 'timeupdate')
    expect(player.isPlaying).toBe(true)
    expect(useReviewStore.getState().playheadTime).toBe(12.5)
    await fire(m.video, 'loadedmetadata')
    expect(m.seeks.at(-1)).toBe(12.5)
    await fire(m.video, 'seeked')
    expect(m.play).toHaveBeenCalledTimes(1)
  })

  it('a seek during the switch is where it lands', async () => {
    const m = mount()
    await flush()
    await fire(m.video, 'loadedmetadata')
    m.setTime(10)
    await act(async () => player.setQuality(1))
    act(() => player.seek(20))
    await fire(m.video, 'loadedmetadata')
    expect(m.seeks.at(-1)).toBe(20)
  })

  it('choosing what is already playing reloads nothing', async () => {
    const m = mount()
    await flush()
    await act(async () => player.setQuality(-1))
    expect(m.video.src).toBe(MASTER_URL)
    await act(async () => player.setQuality(1))
    const src = m.video.src
    await act(async () => player.setQuality(1))
    expect(m.video.src).toBe(src)
  })

  it('lets go of the stream when the player closes', async () => {
    const m = mount()
    await flush()
    expect(m.video.getAttribute('src')).toBe(MASTER_URL)
    m.unmount()
    expect(m.video.hasAttribute('src')).toBe(false)
    expect(HTMLMediaElement.prototype.load).toHaveBeenCalled()
  })

  it.each(['current', 'previous'])("the '%s' path plays through hls.js in Safari", async (path) => {
    window.localStorage.setItem('ff-playback-engine', path)
    const m = mount()
    await flush()
    expect(hls.instances).toHaveLength(1)
    expect(m.video.dataset.engine).toBe('hlsjs')
  })
})
