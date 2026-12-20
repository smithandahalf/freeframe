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
