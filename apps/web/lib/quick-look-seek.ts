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
