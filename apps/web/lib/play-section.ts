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
 * Playback starts only once the first frame is on screen: when the seek's
 * frame has been presented (requestVideoFrameCallback, watched from the
 * seek's start, since the frame can come just before `seeked` as well as
 * after it). Nothing is waited for beyond the seek itself.
 *
 * It ends on the shot's last frame without ever presenting the next shot's
 * first: each frame presented while it plays is checked, and when the next
 * presented frame could be the last (one step on, or more where frames are
 * being dropped), it pauses and shows the last frame by a seek to its
 * middle, inside the shot. Pausing on the last frame itself was too late on
 * a busy machine: the next shot's first frame was already on its way.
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

  // Frame indexes from the section's start. A time (the element's, aimed at
  // a frame's middle) is in the frame it falls in; a presented frame's media
  // time is that frame's start, which engines round (Chrome to the
  // microsecond, a hair before the frame), so it's the nearest start.
  const frameOf = (t: number) => Math.floor((t - a) / f + 1e-6)
  const presentedFrame = (mediaTime: number) => Math.round((mediaTime - a) / f)
  const lastFrame = frameOf(lastStart)

  const finish = () => {
    end()
    v.pause()
    // The last frame, in its middle: the time and the picture agree.
    if (Math.abs(v.currentTime - rest) > 1e-6) v.currentTime = rest
  }

  // While it plays: every frame presented. `step` is the most frames one
  // presentation has moved on from the one before (1 unless frames are being
  // dropped), so "the next could be the last" holds on a busy machine too.
  const clock = frameClock(v)
  let prev: number | null = null
  let step = 1
  const onFrame: FrameCb = (_now, meta) => {
    handle = null
    if (ended) return
    const shown = presentedFrame(clock(meta.mediaTime))
    // Seeked away by hand: leave it be.
    if (shown < 0 || shown > lastFrame + Math.ceil(0.75 / f)) return end()
    if (prev !== null && shown > prev) step = Math.max(step, shown - prev)
    prev = shown
    if (shown + step >= lastFrame) return finish()
    handle = v.requestVideoFrameCallback!(onFrame)
  }
  // Where frames can't be followed: the element's time, every animation frame.
  const tick = () => {
    if (ended) return
    const shown = frameOf(v.currentTime)
    if (shown < 0 || shown > lastFrame + Math.ceil(0.75 / f)) return end()
    if (shown + 1 >= lastFrame) return finish()
    raf = requestAnimationFrame(tick)
  }

  const go = () => {
    if (ended || playing) return
    playing = true
    v.removeEventListener('seeked', onSeeked)
    if (handle !== null) v.cancelVideoFrameCallback?.(handle)
    handle = null
    if (lastFrame <= 1) {
      // One or two frames: the first is on screen; the last is the next.
      finish()
      return
    }
    v.addEventListener('pause', onPause)
    void v.play().catch(() => end())
    if (frames) handle = v.requestVideoFrameCallback!(onFrame)
    else raf = requestAnimationFrame(tick)
  }
  // Paused by hand once it plays: leave it be.
  function onPause() {
    if (!ended) end()
  }
  // The first frame on screen, then play: a frame presented once the seek
  // is done, or presented while it was finishing (then `seeked` says so).
  let presented = false
  const watchFirst = () => {
    if (!frames) return
    if (handle !== null) v.cancelVideoFrameCallback?.(handle)
    handle = v.requestVideoFrameCallback!((_now, meta) => {
      handle = null
      if (ended || playing) return
      // Still seeking: remember it; `seeked` decides.
      if (v.seeking) {
        presented = true
        return watchFirst()
      }
      // Not the first frame (hls.js presented a later one; lib/frame-guard
      // re-presents it): wait for the frame that is.
      if (presentedFrame(clock(meta.mediaTime)) !== 0) return watchFirst()
      go()
    })
  }
  function onSeeked() {
    if (ended || v.seeking) return
    if (!frames || presented) go()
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
    watchFirst()
  } else if (there) {
    // The first frame is already on screen.
    go()
  } else {
    v.addEventListener('seeked', onSeeked)
    watchFirst()
    seek(first)
  }
}
