/** During a drag keep just the newest destination behind a native seek.
 * On release commit it immediately, even if WebKit is still decoding. */
export function previewDrag(video: HTMLVideoElement, seek: (time: number) => void) {
  let pending: number | null = null
  let last: number | null = null
  const apply = () => {
    if (pending === null) return
    const t = pending
    pending = null
    if (last !== t) {
      last = t
      seek(t)
    }
  }
  const drain = () => {
    if (!video.seeking) apply()
  }
  video.addEventListener('seeked', drain)
  return {
    move(t: number) {
      pending = t
      if (last === null) apply()
      else drain()
    },
    finish(commit: boolean) {
      video.removeEventListener('seeked', drain)
      if (commit) apply()
      pending = null
    },
  }
}

/** Out is exclusive. Keep the last frame centre reachable at the right edge. */
export function previewTime(frameStart: number, out: number, frameDuration: number) {
  return Math.max(0, Math.min(frameStart + frameDuration / 2, out - frameDuration / 2))
}

/** Pauses, then goes to `t` once the pause has taken: in Safari a seek made in
 *  the same moment as the pause can finish without redrawing the picture.
 *  Returns a cancel, for when something else has moved the picture meanwhile. */
export function seekOncePaused(video: HTMLVideoElement, t: number): () => void {
  // Natural completion has already dispatched pause. No second event follows.
  if (video.paused) {
    video.currentTime = t
    return () => {}
  }
  const settle = () => {
    if (video.paused) video.currentTime = t
  }
  video.addEventListener('pause', settle, { once: true })
  video.pause()
  return () => video.removeEventListener('pause', settle)
}

/** Seconds before the shot's end that it pauses, by the clock: a frame and a
 *  half, and never less than a pause takes to hold (a refresh or two, more on
 *  a busy computer). The last frame is then shown by a seek, which takes about
 *  as long as was left, so it comes up on time. */
export const stopAhead = (f: number) => Math.max(0.045, 1.5 * f)

/**
 * Where to pause instead when the shot can be let run into its last frame
 * (fork): Safari's own player, the Mac app. Pausing `stopAhead` early leaves
 * the frame before the last on screen until the seek has landed, which on a
 * feature at 1080p takes about 0.2 s (Mac Studio) where a frame is 0.04: the
 * picture catches just before the end. Paused inside the last frame instead,
 * that frame comes up by playing, on time, and the seek after it only
 * confirms what's already there.
 *
 * Far enough in that the display has refreshed since it began (RIDE), and
 * half a frame before the next shot's. That's only time enough up to 30
 * frames a second, and while the page has been keeping up. `gap` is the longest wait between refreshes lately, `seen` how many
 * there have been since it began to play. Otherwise the early stop: a held
 * frame is better than the next shot's.
 */
export function rideIn(f: number, gap: number, seen: number): boolean {
  return f >= 1 / 31 && seen >= 8 && gap <= 0.6 * f * 1000 + 1
}
// The workspace borrows a running hls.js stream. WebKit can report
// mediaTime=0 or repeat callbacks at display rate on that stream, so frame
// deltas cannot predict the last picture there. Use Quick Look's clock.
export function inlineShotClock(inline: boolean, webkit: boolean, engine?: string): boolean {
  return inline && webkit && engine === 'hlsjs'
}
export const RIDE = 0.45

/** How the page has been keeping up while something plays: the longest wait
 *  between its last dozen refreshes, and how many there have been. */
export function watchPace(): { gap: () => number; seen: () => number; stop: () => void } {
  const gaps: number[] = []
  let at = 0
  let seen = 0
  let raf = 0
  const look = () => {
    const now = performance.now()
    if (seen++) {
      gaps.push(now - at)
      if (gaps.length > 12) gaps.shift()
    }
    at = now
    raf = requestAnimationFrame(look)
  }
  raf = requestAnimationFrame(look)
  return {
    gap: () => Math.max(0, ...gaps, performance.now() - at),
    seen: () => seen,
    stop: () => cancelAnimationFrame(raf),
  }
}

export interface EndNote {
  how: 'ride' | 'early'
  /** Frames into the last frame (negative: before it) when paused, once the pause took, and a moment later. */
  asked: number
  took: number | null
  gap: number
}

const NOTES = process.env.NEXT_PUBLIC_PLAYER_HARNESS === '1' || process.env.NEXT_PUBLIC_PLAYBACK_DIAGNOSTICS === '1'

/** For the tests and the preview: how each quick look ended (`window.__ffEnds`). */
export function noteEnd(video: HTMLVideoElement, how: EndNote['how'], last: number, f: number, gap: number): void {
  if (!NOTES) return
  const into = () => Math.round(((video.currentTime - last) / f) * 100) / 100
  const note: EndNote = { how, asked: into(), took: null, gap: Math.round(gap) }
  const w = window as unknown as { __ffEnds?: EndNote[] }
  ;(w.__ffEnds ??= []).push(note)
  video.addEventListener('pause', () => (note.took = into()), { once: true, capture: true })
}

/** The tests and the preview can ask for the early stop, to compare. */
export function endsEarly(): boolean {
  if (!NOTES) return false
  try {
    return window.localStorage.getItem('ff-end') === 'early'
  } catch {
    return false
  }
}
