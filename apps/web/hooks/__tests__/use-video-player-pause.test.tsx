import * as React from 'react'
import { act, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useReviewStore } from '@/stores/review-store'
import { useVideoPlayer, type UseVideoPlayerReturn } from '../use-video-player'

Object.defineProperty(window.navigator, 'userAgent', {
  configurable: true,
  // Reports are what decides where the browser gives them as frames are presented.
  get: () => 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
})

/**
 * A pause settles on the frame on screen (fork): the timecode and the shared
 * playhead (comments, annotations) are that frame's at once, the element's
 * time is moved into it only when it's in another frame, and a pause made
 * by a seek (a comment's time, a panel row) is left to the seek.
 */

type FrameCb = (now: number, meta: { mediaTime: number }) => void
let pending: FrameCb[] = []
let player: UseVideoPlayerReturn

function Harness({ fps }: { fps?: number }) {
  const value = useVideoPlayer('http://example.test/v.mp4', { fps })
  React.useLayoutEffect(() => {
    player = value
  })
  // eslint-disable-next-line react-hooks/refs
  return <video ref={value.videoRef} data-testid="video" />
}

function mount(fps?: number) {
  const view = render(<Harness fps={fps} />)
  const video = view.getByTestId('video') as HTMLVideoElement
  let time = 0
  let paused = true
  let seeking = false
  const seeks: number[] = []
  Object.defineProperty(video, 'currentTime', {
    configurable: true,
    get: () => time,
    set: (v: number) => {
      time = v
      seeks.push(v)
    },
  })
  Object.defineProperty(video, 'paused', { configurable: true, get: () => paused })
  Object.defineProperty(video, 'seeking', { configurable: true, get: () => seeking })
  const present = (mediaTime: number) => {
    const due = pending
    pending = []
    for (const cb of due) cb(0, { mediaTime })
  }
  /** Two refreshes of the display: the time is moved into the picture's frame after them. */
  const refreshed = () => act(async () => { for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r)) })
  const fire = (type: string) => act(async () => { video.dispatchEvent(new Event(type)) })
  return {
    video,
    seeks,
    present,
    fire,
    refreshed,
    setTime: (t: number) => { time = t },
    setPaused: (p: boolean) => { paused = p },
    setSeeking: (s: boolean) => { seeking = s },
  }
}

beforeEach(() => {
  pending = []
  useReviewStore.getState().reset()
  Object.assign(HTMLVideoElement.prototype, {
    requestVideoFrameCallback(cb: FrameCb) {
      pending.push(cb)
      return pending.length
    },
    cancelVideoFrameCallback() {},
  })
})

afterEach(() => {
  // @ts-expect-error test-only cleanup of the prototype stub
  delete HTMLVideoElement.prototype.requestVideoFrameCallback
  // @ts-expect-error test-only cleanup of the prototype stub
  delete HTMLVideoElement.prototype.cancelVideoFrameCallback
})

describe('useVideoPlayer: a pause settles on the frame on screen', () => {
  it('the timecode and the comment playhead are the picture, at once; the time is moved into that frame', async () => {
    const m = mount(24)
    m.setPaused(false)
    await m.fire('play')
    m.present(61 / 24) // frame 61 on screen
    m.setTime(60.9 / 24) // the time stops in frame 60
    m.setPaused(true)
    await m.fire('pause')
    expect(useReviewStore.getState().playheadTime).toBeCloseTo(61.5 / 24, 9)
    expect(player.currentTime).toBeCloseTo(61.5 / 24, 9)
    await m.refreshed()
    expect(m.seeks).toEqual([61.5 / 24])
  })

  it('no seek when the time is already in the frame on screen', async () => {
    const m = mount(24)
    m.setPaused(false)
    await m.fire('play')
    m.present(61 / 24)
    m.setTime(61.3 / 24)
    m.setPaused(true)
    await m.fire('pause')
    await m.refreshed()
    expect(m.seeks).toEqual([])
    expect(useReviewStore.getState().playheadTime).toBeCloseTo(61.5 / 24, 9)
  })

  it('a frame presented just after the pause (Safari) becomes the picture', async () => {
    const m = mount(24)
    m.setPaused(false)
    await m.fire('play')
    m.present(60 / 24)
    m.setTime(60.95 / 24)
    m.setPaused(true)
    await m.fire('pause')
    expect(m.seeks).toEqual([])
    await act(async () => m.present(61 / 24))
    expect(useReviewStore.getState().playheadTime).toBeCloseTo(61.5 / 24, 9)
    await m.refreshed()
    expect(m.seeks).toEqual([61.5 / 24])
  })

  it('playing again at once: no seek at all', async () => {
    const m = mount(24)
    m.setPaused(false)
    await m.fire('play')
    m.present(61 / 24)
    m.setTime(60.9 / 24)
    m.setPaused(true)
    await m.fire('pause')
    m.setPaused(false)
    await m.fire('play')
    await m.refreshed()
    expect(m.seeks).toEqual([])
  })

  it('in Safari: its reports, a frame late, are not followed; the time is the picture, and nothing is moved', async () => {
    const ua = vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)')
    try {
      const m = mount(24)
      m.setPaused(false)
      await m.fire('play')
      m.present(59 / 24)
      m.setTime(60.3 / 24)
      m.setPaused(true)
      await m.fire('pause')
      await m.refreshed()
      expect(useReviewStore.getState().playheadTime).toBeCloseTo(60.5 / 24, 9)
      expect(m.seeks).toEqual([])
    } finally {
      ua.mockRestore()
    }
  })

  it('a pause made by a seek is left to the seek', async () => {
    const m = mount(24)
    m.setPaused(false)
    await m.fire('play')
    m.present(61 / 24)
    m.setSeeking(true)
    m.setTime(100.5 / 24)
    await m.fire('seeking')
    m.setPaused(true)
    await m.fire('pause')
    m.setSeeking(false)
    await act(async () => m.present(102 / 24)) // say hls.js briefly shows a later frame
    expect(m.seeks).toEqual([]) // not moved onto it: the frame guard puts that right
  })

  it('without the rate, as before: the element time', async () => {
    const m = mount(undefined)
    m.setPaused(false)
    await m.fire('play')
    m.present(61 / 24)
    m.setTime(60.9 / 24)
    m.setPaused(true)
    await m.fire('pause')
    expect(useReviewStore.getState().playheadTime).toBeCloseTo(60.9 / 24, 9)
    expect(m.seeks).toEqual([])
  })
})
