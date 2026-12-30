import type { Events } from 'hls.js'
import { isWebKitOnly } from '@/lib/hls-bandwidth'
import { playbackEngine } from '@/lib/playback-engine'
import { canFollowFrames, cancelFrame, requestFrame, type FrameCb } from '@/lib/video-frames'

/**
 * Frame guard (fork, #386): after a seek, check the picture actually
 * presented, and make bounded corrections if it is wrong.
 *
 * With hls.js (Media Source Extensions), a paused element asked to seek to a
 * time whose segment isn't buffered yet, while the segment after it is,
 * completes the seek on that next segment's first frame and reports the time
 * it was asked for. When the missing segment arrives, the paused picture isn't
 * redrawn. So the time is right and the picture is a later frame. Seen in
 * Chromium and WebKit, at every rate, mostly after opening partway in (a
 * restored playhead) and stepping or seeking back into the segment before.
 *
 * The check reads the presented frame's media time from
 * requestVideoFrameCallback, which on the hls.js path is on the element's own
 * clock. A frame is wrong when it starts after the time asked for (or well
 * before it). Then, once hls.js has buffered the time asked for, the element
 * is asked for that same frame again, once:
 *
 * - only for the latest seek: any newer seek (scrubbing, a step, a click)
 *   supersedes the pending correction, so a correction can't move the
 *   picture away from where the user has gone since;
 * - at most once per seek, so it can't loop;
 * - only while paused: playing on carries the picture on from the stream,
 *   and a correction there would be a visible jump of its own;
 * - with no delays: as soon as its data is there.
 *
 * WebKit reports no frame for a seek made while paused, so there the check is
 * of the cause itself: a seek done while its time isn't in what's buffered
 * (WebKit takes data starting up to a twelfth of a second later for it) can't
 * have shown that frame. Its silence otherwise says nothing, and nothing is
 * done.
 *
 * The same frame, asked for 0.1 ms later than the first time: Chromium skips
 * a seek to the time a paused element is already at (it knows that frame is
 * presented, though here it isn't), so the very same time would do nothing.
 * 0.1 ms (1.5 in WebKit) is well inside the frame: our seeks aim at a frame's middle, and
 * half a frame is 4 ms or more at every rate up to 120 fps. The check after it
 * confirms the frame; if it's still wrong, the guard leaves it (no loop).
 *
 * Safari's own HLS player (the quick look's, in WebKit) presents the right frame
 * and reports media time on the stream's clock, not the element's, so the
 * guard is only attached to hls.js.
 */

export interface FrameGuardStats {
  /** Seeks whose presented frame was read. */
  checked: number
  /** Of those, how many showed a different frame from the one asked for. */
  wrong: number
  /** Corrections made. */
  corrected: number
  /** Wrong even after a correction (left as it is; no second attempt). */
  gaveUp: number
}

/** The presented frame starts more than this after the time asked for: a later frame. */
const AFTER = 0.001
/** ...or more than this before it: an earlier frame than any rate we play would show. */
const BEFORE = 0.25
/** How much later the re-presentation asks (see above): far less than half a frame. */
export const REPRESENT_AFTER = 0.0001
/** In WebKit: it takes a seek of under a millisecond for one that's already
 *  there, says it's done and redraws nothing. Still well inside the frame. */
export const REPRESENT_AFTER_WEBKIT = 0.0015

export function presentsWrongFrame(mediaTime: number, target: number): boolean {
  return mediaTime > target + AFTER || mediaTime < target - BEFORE
}

const same = (a: number, b: number) => Math.abs(a - b) < 1e-6

// A timed shot supplies a known frame boundary. Other seeks (including
// variable-rate sources) still use the conservative general tolerance.
const shotEnds = new WeakMap<HTMLVideoElement, { middle: number; start: number }>()
export function expectShotEnd(v: HTMLVideoElement, middle: number, start: number) {
  shotEnds.set(v, { middle, start })
}

function covers(buffered: TimeRanges, t: number): boolean {
  for (let i = 0; i < buffered.length; i++) {
    if (buffered.start(i) <= t && t < buffered.end(i)) return true
  }
  return false
}

export interface FrameGuardOptions {
  /** Subscribe to "more media was buffered" (hls.js FRAG_BUFFERED); returns an unsubscribe. */
  onBuffered: (fn: () => void) => () => void
  /** Told of each check's outcome (diagnostics). */
  onResult?: (r: { target: number; presented: number; wrong: boolean; corrected: boolean; gaveUp: boolean }) => void
}

export function attachFrameGuard(video: HTMLVideoElement, opts: FrameGuardOptions): {
  detach: () => void
  stats: FrameGuardStats
} {
  const v = video
  const stats: FrameGuardStats = { checked: 0, wrong: 0, corrected: 0, gaveUp: 0 }
  if (!canFollowFrames(v)) {
    return { detach: () => {}, stats }
  }

  // WebKit: no frame reports for paused seeks (see above).
  const silent = isWebKitOnly()
  let gen = 0 // bumped by every seek that isn't our own correction
  let target = 0
  let correctedThisSeek = false
  let ownSeek: number | null = null // the time of the correction in flight
  let pending: { gen: number; t: number } | null = null
  let frameHandle: number | null = null
  let raf = 0

  // Some versions of WebKit report the requested clock time even while
  // displaying an earlier frame. Others drop an immediate second seek.
  // Give the decoder a chance to settle, then make one distinct request.
  let retry: number | undefined
  let restoreAt: number | null = null
  let retryAt = -1
  let retried = false
  let firstPaused = true
  let coldReverse = false
  const onPlay = () => {
    cancelRetry()
    coldReverse = false
    firstPaused = true
  }
  const cancelRetry = () => { if (retry !== undefined) cancelAnimationFrame(retry); retry = undefined; restoreAt = null }
  const retryAfterPaint = () => {
    if (retried || retry !== undefined || !v.paused || !silent) return false
    const at = v.currentTime
    retryAt = at
    const id = gen
    // Wait through a paint, even when the report arrived just before refresh.
    retry = requestAnimationFrame(() => {
      if (id !== gen || retry === undefined) return
      retry = requestAnimationFrame(redraw)
    })
    function redraw() {
      if (id !== gen || retry === undefined) return
      retry = undefined
      if (detached || !v.paused || v.seeking || !same(v.currentTime, at)) return
      const next = correctedThisSeek ? target : target + REPRESENT_AFTER_WEBKIT
      if (!covers(v.buffered, next) || same(next, at)) return
      if (!correctedThisSeek) restoreAt = next
      retried = correctedThisSeek = true
      stats.corrected++
      ownSeek = next
      v.currentTime = next
    }
    return true
  }

  const tryCorrect = () => {
    const p = pending
    if (!p) return
    // Superseded, moved, or started playing: nothing to put right any more.
    if (p.gen !== gen || !v.paused || !same(v.currentTime, p.t)) {
      pending = null
      return
    }
    if (v.seeking || !covers(v.buffered, p.t)) return
    pending = null
    correctedThisSeek = true
    ownSeek = p.t + (silent ? REPRESENT_AFTER_WEBKIT : REPRESENT_AFTER)
    stats.corrected++
    v.currentTime = ownSeek
  }

  const judge = (mediaTime: number) => {
    const g = gen
    const t = target
    stats.checked++
    const shot = shotEnds.get(v)
    // Reopening a shot refreshes the same picture 0.1 ms later.
    const atEnd = shot && (same(shot.middle, t) || same(shot.middle + REPRESENT_AFTER, t))
    const early = atEnd && mediaTime < shot.start - AFTER
    const wrong = v.paused && (presentsWrongFrame(mediaTime, t) || !!early)
    let gaveUp = false
    pending = null
    if (wrong) {
      stats.wrong++
      if (correctedThisSeek) {
        if (!retryAfterPaint()) {
          gaveUp = true
          stats.gaveUp++
        }
      } else {
        pending = { gen: g, t }
        tryCorrect()
      }
    }
    // A clock echo is ambiguous. Restrict this fallback to the first
    // paused jump on a source or after playing.
    if (!wrong && firstPaused && t > 0 && same(mediaTime, t)) retryAfterPaint()
    if (v.paused && !wrong && retry === undefined && restoreAt === null) firstPaused = false
    opts.onResult?.({ target: t, presented: mediaTime, wrong, corrected: correctedThisSeek, gaveUp })
  }

  // Every frame presented, all the time (it costs nothing while nothing is
  // presented). A seek's frame can be presented before the `seeking` event
  // is even dispatched (events are queued tasks), so a watch started there
  // misses it; this one doesn't. `awaiting`: a finished seek whose frame
  // hasn't been judged yet.
  let last: number | null = null
  let awaiting = false
  let quiet = 0
  let detached = false
  // WebKit: a frame reported since the last seek; an older report is of an
  // older picture. (Chromium reports every seek's frame, if at times before
  // `seeking` is heard.)
  let heard = false
  /** The seek finished with its time not buffered. */
  let missing = false
  // WebKit can finish a reverse seek on the next segment's keyframe.
  // The requested segment may arrive between seeking and seeked, with
  // no presentation report to tell us that the old picture survived.
  const loop: FrameCb = (_now, meta) => {
    if (detached) return
    last = meta.mediaTime
    heard = true
    frameHandle = requestFrame(v, loop)
    // After the seek: the frame it presented.
    if (awaiting && !v.seeking) {
      awaiting = false
      cancelAnimationFrame(raf)
      judge(meta.mediaTime)
    }
  }
  frameHandle = requestFrame(v, loop)

  // No new frame once a seek is done: it was presented before `seeked` (or
  // the picture didn't change). Then what's on screen is judged, once the
  // display has refreshed a few times without a new frame, so a frame that
  // is merely about to be presented isn't taken for a wrong one.
  const waitQuiet = () => {
    if (!awaiting || v.seeking) return
    if (++quiet < 4) {
      raf = requestAnimationFrame(waitQuiet)
      return
    }
    awaiting = false
    if (silent && !heard) {
      // Asked again already, or it had its data: right as far as can be told.
      if (missing) judge(Infinity)
      else if (coldReverse && !correctedThisSeek) retryAfterPaint()
      return
    }
    if (last !== null) judge(last)
  }

  const onSeeking = () => {
    awaiting = false
    heard = false
    cancelAnimationFrame(raf)
    if (ownSeek !== null && same(v.currentTime, ownSeek)) {
      ownSeek = null
      return
    }
    ownSeek = null
    // A repeated request at the identical time is a no-op on WebKit.
    // It can emit seeking/seeked without ever delivering another frame.
    if (retry !== undefined && same(v.currentTime, retryAt)) return
    cancelRetry()
    retried = false
    gen++
    coldReverse = silent && v.paused && v.currentTime < target && !covers(v.buffered, v.currentTime)
    target = v.currentTime
    correctedThisSeek = false
    pending = null
  }

  const onSeeked = () => {
    if (v.seeking) return
    // A clock echo needs a distinct decoder request. Return to the exact
    // requested time as soon as that seek completes, before judging again.
    if (restoreAt !== null && same(v.currentTime, restoreAt) && v.paused) {
      restoreAt = null
      ownSeek = target
      v.currentTime = target
      return
    }
    awaiting = true
    missing = !covers(v.buffered, v.currentTime)
    quiet = 0
    cancelAnimationFrame(raf)
    raf = requestAnimationFrame(waitQuiet)
  }

  v.addEventListener('play', onPlay)
  v.addEventListener('emptied', onPlay)
  v.addEventListener('seeking', onSeeking)
  v.addEventListener('seeked', onSeeked)
  const unsubscribe = opts.onBuffered(tryCorrect)
  return {
    stats,
    detach: () => {
      detached = true
      cancelRetry()
      v.removeEventListener('play', onPlay)
      v.removeEventListener('emptied', onPlay)
      v.removeEventListener('seeking', onSeeking)
      v.removeEventListener('seeked', onSeeked)
      shotEnds.delete(v)
      unsubscribe()
      if (frameHandle !== null) cancelFrame(v, frameHandle)
      frameHandle = null
      cancelAnimationFrame(raf)
      awaiting = false
      pending = null
    },
  }
}

/** The guard on an hls.js player set up by hand (the share pages); returns its detach. */
export function guardHls(
  video: HTMLVideoElement,
  hls: { on: (e: Events.FRAG_BUFFERED, fn: () => void) => void; off: (e: Events.FRAG_BUFFERED, fn: () => void) => void },
  buffered: Events.FRAG_BUFFERED,
): () => void {
  if (playbackEngine() === 'previous') return () => {}
  return attachFrameGuard(video, {
    onBuffered: (fn) => {
      hls.on(buffered, fn)
      return () => hls.off(buffered, fn)
    },
  }).detach
}
