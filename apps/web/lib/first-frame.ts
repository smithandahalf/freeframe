/**
 * Is the shot's first frame what's on screen (fork)? A quick look opens under
 * a cover, and this decides when it may come off: never on another picture,
 * however long the right one takes.
 */

/** Playing a playlist through the browser's own HLS player (Safari, the Mac app). */
export function ownPlayer(video: HTMLVideoElement): boolean {
  return /\.m3u8|^data:/i.test(video.currentSrc || video.src || '')
}

function has(buffered: TimeRanges, t: number): boolean {
  for (let i = 0; i < buffered.length; i++) if (buffered.start(i) <= t && t < buffered.end(i)) return true
  return false
}

/**
 * - `yes`: the frame reported is the one at `target`.
 * - `perhaps`: everything says so but no frame has been reported since the
 *   seek (a browser doesn't always); a few refreshes settle it.
 * - `wrong`: the seek is done, its data is here, and another frame was
 *   reported. hls.js can finish a seek on the first frame of a later segment
 *   while the one asked for is still loading; asked again, it shows the right one.
 * - `no`: still getting there.
 *
 * `reported`: the start of the last frame reported since the seek, on the
 * video's clock, or null. `asked`: how many times it's been asked again: a
 * frame that starts well before `target` and is still the answer then is what
 * the file has there (a lower frame rate than the cut's). A later one never is.
 */
export function firstFrame(
  video: HTMLVideoElement,
  { target, f, reported, asked, retriedZero }: { target: number; f: number; reported: number | null; asked: number; retriedZero?: boolean },
): 'yes' | 'perhaps' | 'wrong' | 'no' {
  if (video.seeking || video.readyState < 2 || Math.abs(video.currentTime - target) > f / 2) return 'no'
  const holds = reported !== null && reported <= target + 0.001 && reported > target - 1.25 * f
  if (holds) return 'yes'
  // Safari's own player reports on another clock: only a match says anything.
  if (ownPlayer(video)) return 'perhaps'
  if (!has(video.buffered, target)) return 'no'
  // On a reused WebKit hls.js monitor, even a new frame callback after a
  // corrective seek can report zero for a visibly nonzero frame. Treat that
  // repeat as missing evidence, never a positive match. The caller waits
  // for the same stable refreshes as it does when no callback arrives.
  if (reported === null || (reported === 0 && retriedZero && asked > 0)) return 'perhaps'
  if (asked > 0 && reported <= target && reported > target - 0.25) return 'yes'
  return 'wrong'
}
