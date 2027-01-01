import { isWebKitOnly } from './hls-bandwidth'
import { canFollowFrames, cancelFrame, requestFrame, type FrameCb } from './video-frames'

// Keep a picture from inside the section on top while the audio finishes and
// the paused seek lands. The native player can present one more picture even
// when asked to pause exactly at Out. Never seek or pause from this observer.
const active = new WeakMap<HTMLVideoElement, () => void>()
const heldUntil = new WeakMap<HTMLVideoElement, number>()

// A combined stream may run through Out under a held picture. Labels,
// row selection and rulers follow the picture, never the extra audio.
// The transport must still use the element clock to know when to stop.
export function pictureTime(v: HTMLVideoElement) {
  const t = v.currentTime
  const last = heldUntil.get(v)
  return last === undefined || v.seeking ? t : Math.min(t, last)
}

// WebKit's media clock can gain on a long wall-clock timer after a stall.
// Resample shortly before Out, then poll only during the last packet or two.
// This schedules a clock read, never an early pause.
export function tailClockDelay(remainingMs: number) {
  return remainingMs > 40 ? remainingMs - 32 : Math.min(4, remainingMs)
}

export function holdShotTail(v: HTMLVideoElement, from: number, out: number, f: number, audition = false) {
  active.get(v)?.()
  const parent = v.parentElement
  if (!parent || !v.videoWidth || !v.videoHeight || !canFollowFrames(v)) return null
  const canvas = document.createElement('canvas')
  canvas.setAttribute('aria-hidden', 'true')
  canvas.dataset.shotTail = ''
  canvas.className = 'pointer-events-none absolute inset-0 h-full w-full bg-black object-contain'
  // A fully opaque canvas lets the compositor discard the covered video.
  // Keep that layer painting so uncovering it cannot flash an old frame.
  canvas.style.opacity = '0.999'
  canvas.style.transform = v.style.transform
  canvas.style.transformOrigin = v.style.transformOrigin
  const g = canvas.getContext('2d')
  if (!g) return null
  let handle: number | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let held = false
  let stopped = false
  let settling = false
  let paint = 0
  let opening = 0
  let followTimer: ReturnType<typeof setTimeout> | undefined
  let openingTimer: ReturnType<typeof setTimeout> | undefined
  const stopOpening = () => {
    if (opening) cancelAnimationFrame(opening)
    opening = 0
    clearTimeout(openingTimer)
    openingTimer = undefined
  }
  const stop = () => {
    if (stopped) return
    stopped = true
    if (handle !== undefined) cancelFrame(v, handle)
    if (paint) cancelAnimationFrame(paint)
    clearTimeout(timer)
    stopOpening()
    clearTimeout(followTimer)
    canvas.remove()
    v.removeEventListener('pause', paused)
    v.removeEventListener('emptied', stop)
    v.removeEventListener('play', stop)
    v.removeEventListener('seeked', reveal)
    v.removeEventListener('canplay', revealParked)
    if (active.get(v) === stop) {
      active.delete(v)
      heldUntil.delete(v)
    }
  }
  const reveal = () => {
    if (stopped || v.seeking || v.readyState < 2) return
    heldUntil.delete(v)
    clearTimeout(timer)
    if (paint) cancelAnimationFrame(paint)
    paint = requestAnimationFrame(() => {
      paint = requestAnimationFrame(() => {
        if (!v.seeking && v.readyState >= 2) stop()
      })
    })
  }
  const revealParked = () => {
    if (v.currentTime >= out - f && v.currentTime < out) reveal()
  }
  // A user pause or an already sealed shot may never request another seek.
  const paused = () => {
    if (!settling && v.paused) {
      clearTimeout(timer)
      timer = setTimeout(stop, 600)
    }
  }
  // At high rates Chrome can already be drawing the next shot while
  // currentTime and the callback still describe this one. Check and draw
  // the very same decoded frame, then keep it once we have the last one.
  const webkit = isWebKitOnly()
  // Protect the last 600 ms plus time for three frame callbacks. Bound
  // canvas work on long shots and leave voice auditions on their short tail.
  const windowSeconds = webkit ? (audition ? Math.max(0.35, 3 * f) : 0.6 + 3 * f) : 3 * f
  const highRate = f <= 1 / 50 && !webkit
  let finalPicture = false
  const copy = () => {
    if (finalPicture) return
    // WebKit may draw the next decoded picture while the callback still
    // names the last one. Its VideoFrame timestamp can also be zero. Once
    // inside the last half-frame keep the safe cover until the parked seek.
    if (webkit && !audition && held && v.currentTime >= out - f / 2) return
    let frame: VideoFrame | undefined
    if (highRate && typeof VideoFrame !== 'undefined') {
      try { frame = new VideoFrame(v) } catch { /* unavailable on some sources */ }
    }
    if (highRate && !frame && v.currentTime >= out - 1.75 * f) return
    if (!held) {
      canvas.width = v.videoWidth
      canvas.height = v.videoHeight
    }
    try {
      if (frame) {
        const pts = frame.timestamp / 1e6
        if (pts < from - f / 2 || pts >= out - 0.001) return
        finalPicture = pts >= out - f - 0.001
      }
      g.drawImage(frame ?? v, 0, 0, canvas.width, canvas.height)
    } catch { return stop() }
    finally { frame?.close() }
    if (!held) {
      v.after(canvas)
      held = true
      heldUntil.set(v, Math.max(from, out - f / 2))
    }
  }
  // Once callbacks take over from the opening still they may go quiet
  // again, including on longer shots. Refresh only a stale cover, never
  // extend playback or use a timer to guess the picture at the edit.
  let lastDraw = 0
  const follow = () => {
    if (stopped || settling || v.paused || v.seeking || v.parentElement !== parent) return
    const t = v.currentTime
    if (t < from || t >= out - 1.5 * f || v.readyState < 2) return
    if (t <= lastDraw) return
    lastDraw = t
    copy()
    if (!stopped) followTimer = setTimeout(follow, f * 1000)
  }
  const capture: FrameCb = (_, meta) => {
    handle = undefined
    if (stopped || v.parentElement !== parent) return stop()
    // Cancellation cannot retract an already dispatched callback. Only
    // reveal the underlying video after its final seek has painted.
    if (settling) return
    const t = v.currentTime
    // WebKit can report zero on a reused stream. Fall back to the clock,
    // but never copy a callback from the far side of the cut.
    // Never convert an explicit out-of-range report into an in-range
    // sample just because the media clock is behind.
    if (webkit && !audition && held && meta.mediaTime >= out - 0.001) {
      if (t < out - f / 2) handle = requestFrame(v, capture)
      return
    }
    const pts = Math.abs(meta.mediaTime - t) < 2 * f && meta.mediaTime > 0 ? meta.mediaTime : t
    if (!v.seeking && !v.paused && t >= from && t >= out - windowSeconds && t < out &&
        pts >= from - f / 2 && pts < out - 0.001 && v.readyState >= 2) {
      if (pts >= from + f - 0.001) {
        stopOpening()
        if (webkit && !audition && t < out - 1.5 * f) {
          lastDraw = t
          clearTimeout(followTimer)
          followTimer = setTimeout(follow, f * 1250)
        }
      }
      copy()
      if (stopped) return
      if (finalPicture || (!highRate && pts >= out - f - 0.001)) return
    }
    if (t < out) handle = requestFrame(v, capture)
  }
  active.set(v, stop)
  v.addEventListener('pause', paused)
  v.addEventListener('emptied', stop)
  // The first callback can arrive too late on a seven-frame shot. Copy
  // the settled In before play, then keep drawing as the decoder advances.
  if (webkit && !audition && !v.seeking && v.readyState >= 2 &&
      v.currentTime >= Math.max(from, out - windowSeconds) && v.currentTime < from + f) {
    copy()
    if (stopped) return null
    // On a short shot WebKit may miss the first video callback after
    // play. Give the seeded canvas a chance to show the second picture
    // at refresh time, without sampling near Out or extending playback.
    if (out - from >= 4 * f) {
      const deadline = performance.now() + 1000 * (0.1 + 2 * f)
      const followOpening = () => {
        opening = 0
        if (stopped || settling || v.seeking || v.paused || v.parentElement !== parent) return
        const elapsed = v.currentTime - from
        if (elapsed < 0 || elapsed >= 2 * f || performance.now() > deadline) return
        if (elapsed >= f && v.readyState >= 2) copy()
        if (!stopped) opening = requestAnimationFrame(followOpening)
      }
      opening = requestAnimationFrame(followOpening)
      // WebKit can defer both display callbacks while the decoded video
      // keeps advancing under the still. Its clock can lead the picture by
      // several frames. Copy the live picture until callbacks take over,
      // never the clock's idea of the frame. Leave the cut itself alone.
      const expires = performance.now() + 600
      const interval = Math.min(12, f * 1000 / 3)
      const rescue = () => {
        if (stopped || settling || v.seeking || v.paused || v.parentElement !== parent ||
            performance.now() >= expires) return
        const t = v.currentTime
        if (t < from || t >= out - 1.5 * f) return
        if (t >= from + f && v.readyState >= 2) copy()
        if (!stopped) openingTimer = setTimeout(rescue, interval)
      }
      openingTimer = setTimeout(rescue, interval)
    }
  }
  handle = requestFrame(v, capture)
  return {
    stop,
    held: () => held && !stopped,
    // Chrome can call the monitor's early stop before this observer
    // sees the same frame. Protect the picture before deferring that stop.
    protect() {
      if (!held && !stopped && !v.seeking && !v.paused && v.readyState >= 2 &&
          v.currentTime >= from && v.currentTime < out - f / 2) copy()
      return held && !stopped
    },
    settle() {
      if (!held || stopped) return stop()
      stopOpening()
      clearTimeout(followTimer)
      settling = true
      if (handle !== undefined) cancelFrame(v, handle)
      handle = undefined
      v.addEventListener('play', stop, {once: true})
      v.addEventListener('seeked', reveal)
      v.addEventListener('canplay', revealParked)
      // A no-op seek may not fire seeked. The timeout is only for a
      // decoder already parked on the final frame. While seeking, even
      // an in-range currentTime can still have the next shot underneath.
      clearTimeout(timer)
      timer = setTimeout(revealParked, 600)
    },
  }
}
