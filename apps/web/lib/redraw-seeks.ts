import { isWebKitOnly } from '@/lib/hls-bandwidth'
import { canFollowFrames, cancelFrame, requestFrame, type FrameCb } from '@/lib/video-frames'

/**
 * The first jump after playing, on Safari's own player (fork).
 *
 * Played, paused and then sought, it says it's done and gives the new time, and
 * goes on showing the picture it was paused on, for good: the next seek is the
 * one that's drawn. In the Mac's own web view (macOS 26.7) it was so for all of
 * 60 such seeks at 23.976, 29.97 and 59.94 fps, and never with hls.js, nor
 * before it has played.
 *
 * It can be told, though: once the seek is done the player reports a frame, and
 * it's the old one. Asked again as the seek is done, before that report, 8 of 30
 * still weren't drawn; asked after it, all were. So it's asked again once the
 * report has come, or after a few refreshes where none does, for a time inside
 * the same frame. Until then the old picture stays; no other is ever shown.
 *
 * Only a paused seek, and only the first after it has played. A newer seek has
 * its own turn; playing on needs none.
 */

/** Later than was asked, s: less than a millisecond is taken for no seek at all.
 *  Well inside the frame, as our seeks aim at its middle. */
const WITHIN = 0.0015
/** Refreshes, at least, after the seek; and at most, where nothing's reported:
 *  longer the second time, for a computer that was busy (3 of 10 on one, just
 *  opened, weren't drawn by one asking alone). */
const LEAST = 4
const MOST = [12, 30]
/** Asked again at most this often for one seek. */
const TIMES = 2

export function redrawSeeks(video: HTMLVideoElement): () => void {
  if (!isWebKitOnly()) return () => {}
  /** It has played since a seek was last drawn. */
  let played = !video.paused || video.played.length > 0
  let raf = 0
  let frame: number | null = null
  let own: number | null = null
  let times = 0
  /** The picture it was last said to show, before the seek. */
  let before: number | null = null
  let following: number | null = null
  const follow: FrameCb = (_now, { mediaTime }) => {
    before = mediaTime
    following = video.paused ? null : requestFrame(video, follow)
  }

  const cancel = () => {
    cancelAnimationFrame(raf)
    raf = 0
    if (frame !== null) cancelFrame(video, frame)
    frame = null
  }
  /** Follows what's reported until it's plain whether `t` was drawn. */
  const look = (t: number, last: boolean) => {
    cancel()
    let n = 0
    let stale: boolean | null = null
    const heard: FrameCb = (_now, { mediaTime }) => {
      // The frame `t` is in, or another. (Frame rates aren't known here: a step
      // of one frame is told by its being the picture there was.)
      stale = mediaTime > t + 0.001 || mediaTime < t - 0.045 || mediaTime === before
      frame = requestFrame(video, heard)
    }
    if (canFollowFrames(video)) frame = requestFrame(video, heard)
    const tick = () => {
      raf = 0
      if (!video.paused || video.seeking) return cancel()
      n++
      if (stale === false) {
        played = false
        return cancel()
      }
      if (n < LEAST || (stale === null && n < (MOST[times] ?? 0))) {
        raf = requestAnimationFrame(tick)
        return
      }
      cancel()
      if (last) {
        played = false
        return
      }
      times++
      // (There and back: it's never further off than that.)
      own = times % 2 ? t + WITHIN : t - WITHIN
      video.currentTime = own
    }
    raf = requestAnimationFrame(tick)
  }
  const onPlay = () => {
    played = true
    cancel()
    if (following === null && canFollowFrames(video)) following = requestFrame(video, follow)
  }
  const onSeeking = () => {
    cancel()
    if (own === null || Math.abs(video.currentTime - own) > 1e-4) times = 0
    own = null
  }
  const onSeeked = () => {
    if (!played || !video.paused || video.seeking) return
    look(video.currentTime, times >= TIMES)
  }
  const onEmptied = () => {
    played = false
    cancel()
  }
  video.addEventListener('play', onPlay)
  video.addEventListener('seeking', onSeeking)
  video.addEventListener('seeked', onSeeked)
  video.addEventListener('emptied', onEmptied)
  return () => {
    cancel()
    if (following !== null) cancelFrame(video, following)
    video.removeEventListener('play', onPlay)
    video.removeEventListener('seeking', onSeeking)
    video.removeEventListener('seeked', onSeeked)
    video.removeEventListener('emptied', onEmptied)
  }
}
