import { frameClock } from '@/lib/frame-time'
import { frameAt, frameMiddle, rateOr, type Rate } from '@/lib/frame-rate'

/**
 * The frame on screen (fork): one definition for every tool that needs "the
 * frame you're looking at": the timecode, comments and annotations (and so
 * exported markers), the Universal Playhead, frame stepping, In and Out.
 *
 * When a player pauses, the picture and the element's `currentTime` can be a
 * frame or two apart (measured in Chrome and Safari at every rate: the time
 * stops between presented frames, or one more frame is presented after it).
 * The picture is what the person saw, so it decides.
 *
 * While it plays, and as it pauses, the picture is the last frame presented:
 * its media time (requestVideoFrameCallback), on the element's clock
 * (lib/frame-time takes off Safari's stream offset). After a seek on a paused
 * player, it's the frame the seek asked for, and reports made then are not
 * believed: Safari's own player can report the frame before it, late, or
 * nothing at all, while the right frame is on screen (checked pixel by pixel
 * on the Mac Studio), and hls.js can present a later frame first, which
 * lib/frame-guard puts right. A report far from the element's own time is old
 * (Safari can stop reporting altogether): then, and where frames can't be
 * followed at all, the element's time is used, as before.
 *
 * It's read synchronously, so a comment begun the instant after pausing
 * already gets the frame on screen, before anything asynchronous happens.
 */

type FrameCb = (now: number, meta: { mediaTime: number }) => void
type VF = HTMLVideoElement & { requestVideoFrameCallback?: (cb: FrameCb) => number; cancelVideoFrameCallback?: (h: number) => void }

interface Track {
  users: number
  presented: number | null // element-clock time of the last frame played
  stop: () => void
  listeners: Set<() => void>
}

const tracks = new WeakMap<HTMLVideoElement, Track>()

/**
 * Starts following `video`'s presented frames (shared by every caller;
 * counted). Returns the release. `onChange` is told when the frame on screen
 * changes while paused (a frame presented just after the pause).
 */
export function trackDisplayedFrame(video: HTMLVideoElement, onChange?: () => void): () => void {
  let t = tracks.get(video)
  if (!t) {
    const v = video as VF
    const clock = frameClock(video)
    let handle: number | null = null
    let stopped = false
    const track: Track = { users: 0, presented: null, stop: () => {}, listeners: new Set() }
    // Paused where a seek put it, not played since: the seek's frame is the picture.
    let sought = true
    const loop: FrameCb = (_n, meta) => {
      if (stopped) return
      handle = v.requestVideoFrameCallback!(loop)
      if (video.seeking || (sought && video.paused)) return
      sought = false
      const before = track.presented
      track.presented = clock(meta.mediaTime)
      if (video.paused && before !== track.presented) for (const fn of track.listeners) fn()
    }
    // A seek: its own time is the frame, until it plays on from there.
    const onSeeking = () => {
      track.presented = null
      sought = true
    }
    if (typeof v.requestVideoFrameCallback === 'function') handle = v.requestVideoFrameCallback(loop)
    video.addEventListener('seeking', onSeeking)
    // A new source: nothing presented yet.
    video.addEventListener('emptied', onSeeking)
    track.stop = () => {
      stopped = true
      if (handle !== null) v.cancelVideoFrameCallback?.(handle)
      video.removeEventListener('seeking', onSeeking)
      video.removeEventListener('emptied', onSeeking)
    }
    tracks.set(video, track)
    t = track
  }
  const track = t
  track.users++
  if (onChange) track.listeners.add(onChange)
  return () => {
    if (onChange) track.listeners.delete(onChange)
    if (--track.users <= 0) {
      track.stop()
      tracks.delete(video)
    }
  }
}

/** A pause leaves the picture and the time a frame or two apart; a report
 *  further off than this many frames is an old one. */
const NEAR = 4

/** The frame on screen, as a frame index at the version's rate. */
export function displayedFrame(video: HTMLVideoElement, fps: number | Rate | null | undefined): number {
  const r = rateOr(fps)
  const p = tracks.get(video)?.presented
  // A presented frame's media time is its start (engines round it: Chrome to
  // the microsecond, a hair early), so the nearest frame; a time is in the
  // frame it falls in (lib/frame-rate).
  if (p !== null && p !== undefined && !video.seeking && Math.abs(p - video.currentTime) * r.num <= NEAR * r.den) return Math.max(0, Math.round((p * r.num) / r.den))
  return frameAt(video.currentTime, r)
}

/** The middle of the frame on screen, in seconds: where the players aim at a frame. */
export function displayedTime(video: HTMLVideoElement, fps: number | Rate | null | undefined): number {
  return frameMiddle(displayedFrame(video, fps), fps)
}

/**
 * Whether the element's own time is in the frame on screen. When it isn't
 * (after a pause), playing on would start from the other frame.
 */
export function timeMatchesPicture(video: HTMLVideoElement, fps: number | Rate | null | undefined): boolean {
  return frameAt(video.currentTime, fps) === displayedFrame(video, fps)
}
