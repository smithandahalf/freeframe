import { isWebKitOnly } from '@/lib/hls-bandwidth'

/**
 * Seeks Safari's engine loses (fork).
 *
 * A seek asked for in the last few milliseconds before the one before it
 * finishes is thrown away by WebKit: `currentTime` reads the new time for a
 * moment, then `seeked` arrives with the old one and the video stays there.
 * Measured on a Mac: 3 of 60 runs of quick frame steps ended a frame short
 * (the key had come and the seek had been asked for); none in Chrome.
 *
 * So the last time asked for is noted, and if a seek finishes somewhere else
 * with nothing more on its way, that time is asked for again, once. Nothing
 * is delayed, and a seek that lands where it was asked to is left alone.
 */

/** Paused, a time further off than this isn't where it was asked to go (a
 *  frame at 120 fps is 8 ms). */
const OFF = 0.004
/** Playing, it has moved on since; a lost seek is only told by a big gap. */
const OFF_PLAYING = 0.25

export function keepSeeks(video: HTMLVideoElement, observeRecovery = false): () => void {
  const webkit = isWebKitOnly()
  if (!webkit && !observeRecovery) return () => {}
  const own = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime')
  if (!own?.get || !own.set) return () => {}
  const read = () => own.get!.call(video) as number
  const ask = (t: number) => own.set!.call(video, t)
  let asked: number | null = null
  let again = false

  Object.defineProperty(video, 'currentTime', {
    configurable: true,
    get: read,
    set(t: number) {
      // Before the video has loaded, a time set is only where it will start.
      if (observeRecovery && video.paused && Number.isFinite(t) && t >= 0) {
        video.dispatchEvent(new CustomEvent('ff-paused-seek', {detail: t}))
      }
      if (!webkit) return ask(t)
      asked = video.readyState >= 1 && Number.isFinite(t) ? t : null
      again = false
      ask(t)
    },
  })

  const onSeeked = () => {
    // Another is on its way: that one decides.
    if (asked === null || video.seeking) return
    const end = Number.isFinite(video.duration) ? video.duration : Infinity
    const want = Math.min(Math.max(asked, 0), end)
    const there = Math.abs(read() - want) <= (video.paused ? OFF : OFF_PLAYING)
    if (there || again) {
      asked = null
      return
    }
    again = true
    ask(want)
  }
  const forget = () => {
    asked = null
  }
  // First of the element's listeners, so the rest see where it's going.
  video.addEventListener('seeked', onSeeked, true)
  video.addEventListener('emptied', forget)
  return () => {
    video.removeEventListener('seeked', onSeeked, true)
    video.removeEventListener('emptied', forget)
    delete (video as { currentTime?: number }).currentTime
  }
}
