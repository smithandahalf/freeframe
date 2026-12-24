/**
 * Play one stretch of the cut and stop at its end (fork): a double-clicked
 * row in the Cut list or Opticals. Stops watching if you seek away or pause.
 */
let stop: (() => void) | null = null

export function clearSectionStop() { stop?.() }

export function playSection(video: HTMLVideoElement | null | undefined, seek: (t: number, play?: boolean) => void, a: number, b: number) {
  stop?.()
  seek(a, true)
  if (!video) return
  let raf = 0
  let started = false
  let arrived = false
  const t0 = performance.now()
  const end = () => {
    cancelAnimationFrame(raf)
    if (stop === end) stop = null
  }
  const tick = () => {
    const t = video.currentTime
    // The seek takes a moment to land: wait for it (up to 3 s).
    if (!arrived) {
      if (t >= a - 0.25 && t <= b) arrived = true
      else if (performance.now() - t0 > 3000) return end()
      else {
        raf = requestAnimationFrame(tick)
        return
      }
    }
    if (!video.paused) started = true
    // Seeked away, or paused by hand once it was playing: leave it be.
    if (t < a - 0.75 || t > b + 0.75 || (started && video.paused)) return end()
    if (t >= b - 0.5 / 24) {
      video.pause()
      return end()
    }
    raf = requestAnimationFrame(tick)
  }
  raf = requestAnimationFrame(tick)
  stop = end
}
