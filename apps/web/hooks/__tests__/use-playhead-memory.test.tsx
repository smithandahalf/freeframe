import * as React from 'react'
import { render } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { usePlayheadMemory } from '../use-playhead-memory'
import { _resetPlayheads, frameMiddle, readPlayhead, writePlayhead } from '@/lib/playhead'

/** The place kept through a player's end, and a restore Safari dropped (fork). */
const KEY = 'film:v1'
const FPS = 24

function setup({ remembered, at }: { remembered?: number; at?: { frame: number; fps: number } } = {}) {
  if (at) writePlayhead(KEY, frameMiddle(at.frame, at.fps), at.fps)
  if (remembered !== undefined) writePlayhead(KEY, remembered, FPS)
  const state = { time: 0, paused: true, ready: 0, seeking: false }
  const seeks: number[] = []
  function Player({ fps = FPS }: { fps?: number }) {
    const ref = React.useRef<HTMLVideoElement>(null)
    // The stream: taken off the video first, as useVideoPlayer's is. In
    // Safari the video can go on saying it's playing, at 0.
    React.useEffect(
      () => () => {
        state.time = 0
      },
      [],
    )
    usePlayheadMemory(ref, KEY, fps, 'film.m3u8')
    return (
      <video
        ref={(v) => {
          ref.current = v
          if (!v || Object.prototype.hasOwnProperty.call(v, 'paused')) return
          Object.defineProperties(v, {
            currentTime: { get: () => state.time, set: (t: number) => { state.time = t; seeks.push(t) } },
            paused: { get: () => state.paused },
            readyState: { get: () => state.ready },
            seeking: { get: () => state.seeking },
            duration: { get: () => 10_000 },
          })
        }}
      />
    )
  }
  const view = render(<Player />)
  const v = view.container.querySelector('video')!
  const fire = (type: string) => v.dispatchEvent(new Event(type))
  const rate = (fps: number) => view.rerender(<Player fps={fps} />)
  return { state, seeks, fire, rate, unmount: view.unmount }
}
const place = () => readPlayhead(KEY)?.frame

describe('usePlayheadMemory', () => {
  beforeEach(() => {
    _resetPlayheads()
    window.sessionStorage.clear()
  })

  it('left while playing: the place is saved before the stream is gone', () => {
    const { state, fire, unmount } = setup()
    state.ready = 4
    fire('loadedmetadata')
    state.time = 64.65
    fire('seeking')
    fire('seeked')
    state.paused = false
    fire('play')
    state.time = 67.1
    unmount()
    expect(place()).toBe(Math.floor(67.1 * FPS))
  })

  it('a restore dropped to 0 is asked again, once, and never saved over the place', () => {
    const { state, seeks, fire, unmount } = setup({ remembered: 50 })
    const at = seeks.length
    state.ready = 1
    fire('loadedmetadata')
    expect(seeks.length).toBe(at + 1)
    fire('seeking')
    state.time = 0 // Safari starts the video at 0 after all
    fire('seeked')
    expect(seeks.length).toBe(at + 2)
    expect(place()).toBe(50 * FPS)
    fire('seeking')
    state.time = 0
    fire('seeked')
    expect(seeks.length).toBe(at + 2) // no loop
    unmount()
    expect(place()).toBe(50 * FPS)
  })

  it('going to the head by hand while it restores is kept', () => {
    const { state, fire, unmount } = setup({ remembered: 50 })
    state.ready = 1
    fire('loadedmetadata')
    fire('seeking')
    state.time = 0
    fire('seeking') // someone's own
    fire('seeked')
    expect(place()).toBe(0)
    unmount()
    expect(place()).toBe(0)
  })

  // A tool starts at the AAF's "24" and learns the picture's exact rate a
  // moment later, often with its place still being restored.
  const EXACT = 24000 / 1001
  it.each([1, 47, 48, 5000, 86399, 143_999])('the exact rate known mid-restore: frame %i stays that frame', (frame) => {
    for (const leaves of ['before the seek is done', 'after it']) {
      _resetPlayheads()
      const { state, seeks, fire, rate, unmount } = setup({ at: { frame, fps: EXACT } })
      const before = seeks.length
      state.ready = 1
      fire('loadedmetadata')
      const asked = seeks[before]
      state.seeking = true
      rate(EXACT)
      expect(state.time).toBe(asked) // not moved by the rate
      if (leaves === 'after it') {
        fire('seeking')
        state.seeking = false
        fire('seeked')
      }
      unmount()
      const kept = readPlayhead(KEY)!
      expect([kept.frame, kept.num, kept.den]).toEqual([frame, 24000, 1001])
    }
  })

  it('left before it has loaded: nothing is written', () => {
    const { unmount } = setup({ remembered: 50 })
    unmount()
    expect(place()).toBe(50 * FPS)
  })
})
