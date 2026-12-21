import { frameClock } from '@/lib/frame-time'

/**
 * Play one stretch of the cut and stop on its last frame (fork): a
 * double-clicked row in the Cut List, Opticals or the Picture tabs.
 *
 * It starts on the shot's first frame exactly as I does: the middle of that
 * frame, never the edit point itself. The edit point is the frame's very
 * start, and as a floating-point time it can fall a hair before the frame:
 * Safari's player (the Mac app) then lands on the frame before it, the last
 * frame of the previous shot, and played from there. Chrome rounded it the
 * other way. A frame's middle is that frame in every engine.
 *
 * Playback starts only once the first frame is on screen: after the seek,
 * when the next frame is presented (requestVideoFrameCallback). Nothing is
 * waited for beyond the seek itself.
 *
 * It stops on the shot's last frame: each frame presented while it plays is
 * checked, and the player pauses as the last one is shown, before the next
 * shot's first can be. If frames were dropped and the picture got past it,
 * it goes back to the last frame. Then it rests in that frame's middle, so
 * the time and the picture agree.
 *
 * One section at a time: a new one, a seek away, or a pause by hand ends
 * the watch.
 */

type FrameCb = (now: number, meta: { mediaTime: number }) => void
type VideoWithFrames = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: FrameCb) => number
  cancelVideoFrameCallback?: (handle: number) => void
}

let stop: (() => void) | null = null

/** For tests: end any section being watched. */
export function __resetPlaySection() {
  stop?.()
}

export function playSection(
  video: HTMLVideoElement | null | undefined,
  seek: (t: number) => void,
  a: number,
  b: number,
  fps: number,
): void {
  stop?.()
  const f = 1 / (fps > 0 ? fps : 24)
  const first = a + f / 2
  // The last frame's start, and its middle, where the section ends.
  const lastStart = Math.max(a, b - f)
  const rest = lastStart + f / 2
  if (!video) {
    seek(first)
    return
  }
  const v = video as VideoWithFrames
  const frames = typeof v.requestVideoFrameCallback === 'function'
  let ended = false
  let handle: number | null = null
  let raf = 0
  let playing = false
  const end = () => {
    ended = true
    if (handle !== null) v.cancelVideoFrameCallback?.(handle)
    handle = null
    cancelAnimationFrame(raf)
    v.removeEventListener('seeked', onSeeked)
    v.removeEventListener('pause', onPause)
    if (stop === end) stop = null
  }
  stop = end

  // Where the picture is: the frame index from the section's start.
  const frameOf = (t: number) => Math.floor((t - a) / f + 1e-6)
  const lastFrame = frameOf(lastStart)

  const finish = (shown: number) => {
    end()
    v.pause()
    // Past the last frame (dropped frames): back to it. On it: rest in its
    // middle, the same picture.
    if (shown > lastFrame || Math.abs(v.currentTime - rest) > f / 2) v.currentTime = rest
  }

  // While it plays: every frame presented.
  const clock = frameClock(v)
  const onFrame: FrameCb = (_now, meta) => {
    handle = null
    if (ended) return
    const shown = frameOf(clock(meta.mediaTime))
    // Seeked away by hand: leave it be.
    if (shown < 0 || shown > lastFrame + Math.ceil(0.75 / f)) return end()
    if (shown >= lastFrame) return finish(shown)
    handle = v.requestVideoFrameCallback!(onFrame)
  }
  // Where frames can't be followed: the element's time, every animation frame.
  const tick = () => {
    if (ended) return
    const shown = frameOf(v.currentTime)
    if (shown < 0 || shown > lastFrame + Math.ceil(0.75 / f)) return end()
    if (shown >= lastFrame) return finish(shown)
    raf = requestAnimationFrame(tick)
  }

  const go = () => {
    if (ended || playing) return
    playing = true
    v.removeEventListener('seeked', onSeeked)
    v.addEventListener('pause', onPause)
    void v.play().catch(() => end())
    if (lastFrame <= 0) {
      // A one-frame shot: it's already on its last frame.
      finish(0)
      return
    }
    if (frames) handle = v.requestVideoFrameCallback!(onFrame)
    else raf = requestAnimationFrame(tick)
  }
  // Paused by hand once it plays: leave it be.
  function onPause() {
    if (!ended) end()
  }
  // The first frame on screen, then play.
  function onSeeked() {
    if (ended || v.seeking) return
    if (!frames) return go()
    if (handle !== null) v.cancelVideoFrameCallback?.(handle)
    handle = v.requestVideoFrameCallback!(() => {
      handle = null
      // A correction in flight (lib/frame-guard): wait for it to land.
      if (!ended && !v.seeking) go()
    })
  }

  if (!v.paused) v.pause()
  // At (or on its way to) the first frame's middle, where I and a click
  // put it. Not the edit point: that's where Safari shows the frame before.
  const there = Math.abs(v.currentTime - first) < f / 4
  if (v.seeking) {
    // Already on its way (the row's own clicks seek to the same frame):
    // one seek, not two, unless it's going somewhere else.
    if (!there) seek(first)
    v.addEventListener('seeked', onSeeked)
  } else if (there) {
    // The first frame is already on screen.
    go()
  } else {
    v.addEventListener('seeked', onSeeked)
    seek(first)
  }
}
