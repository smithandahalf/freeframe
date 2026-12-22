import { canFollowFrames, cancelFrame, requestFrame, type FrameCb } from '@/lib/video-frames'
import { frameClock } from '@/lib/frame-time'
import { measureRefresh, pauseMode, screenRefresh } from '@/lib/pause-picture'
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
 * Where the browser reports each frame as it's presented (Chrome, Firefox:
 * requestVideoFrameCallback), the last one reported decides, on the element's
 * clock (lib/frame-time). After a seek on a paused player it's the frame the
 * seek asked for, and reports made then are not believed: hls.js can present
 * a later frame first, which lib/frame-guard puts right. A report far from
 * the element's own time is old, and the time is used.
 *
 * Safari's reports can't be used for this: they come a frame late, or not at
 * all, while another frame is on screen. There the pause itself is made at a
 * moment when the time and the picture are the same frame
 * (lib/pause-picture), and the time decides.
 *
 * It's read synchronously, so a comment begun the instant after pausing
 * already gets the frame on screen, before anything asynchronous happens.
 */

interface Track {
  users: number
  played: boolean // since the last seek (or since it opened)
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
    measureRefresh()
    // Made at the first report: only then is it known what's playing
    // (Safari's own player reports the stream's clock, not the element's).
    let clock: ((t: number) => number) | null = null
    let handle: number | null = null
    let stopped = false
    const track: Track = { users: 0, played: false, presented: null, stop: () => {}, listeners: new Set() }
    // Paused where a seek put it, not played since: the seek's frame is the picture.
    let sought = true
    const loop: FrameCb = (_n, meta) => {
      if (stopped) return
      handle = requestFrame(video, loop)
      if (video.seeking || (sought && video.paused)) return
      sought = false
      const before = track.presented
      track.presented = (clock ??= frameClock(video))(meta.mediaTime)
      if (video.paused && before !== track.presented) for (const fn of track.listeners) fn()
    }
    // A seek: its own time is the frame, until it plays on from there.
    const onSeeking = () => {
      track.presented = null
      track.played = false
      sought = true
    }
    const onPlaying = () => {
      track.played = true
    }
    // A seek made while playing (or as it starts) ends without a new `playing`.
    const onTime = () => {
      if (!video.paused && !video.seeking) track.played = true
    }
    if (canFollowFrames(video)) handle = requestFrame(video, loop)
    video.addEventListener('seeking', onSeeking)
    video.addEventListener('playing', onPlaying)
    video.addEventListener('timeupdate', onTime)
    // A new source: nothing presented yet, and its own clock.
    const onEmptied = () => {
      clock = null
      onSeeking()
    }
    video.addEventListener('emptied', onEmptied)
    track.stop = () => {
      stopped = true
      if (handle !== null) cancelFrame(video, handle)
      video.removeEventListener('seeking', onSeeking)
      video.removeEventListener('playing', onPlaying)
      video.removeEventListener('timeupdate', onTime)
      video.removeEventListener('emptied', onEmptied)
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
  const mode = pauseMode()
  // Safari's reports run a frame behind its screen as often as not (measured
  // on a Mac Studio, by pixels), and a pause there is made where its time is
  // right (lib/pause-picture): the time is the picture.
  const p = mode === 'reported' ? tracks.get(video)?.presented : null
  // A presented frame's media time is its start (engines round it: Chrome to
  // the microsecond, a hair early), so the nearest frame; a time is in the
  // frame it falls in (lib/frame-rate).
  if (p !== null && p !== undefined && !video.seeking && Math.abs(p - video.currentTime) * r.num <= NEAR * r.den) return Math.max(0, Math.round((p * r.num) / r.den))
  // Tried in preview builds only: the next frame, when it may be up already.
  const ahead = mode === 'forward' && video.paused && !video.seeking && !!tracks.get(video)?.played ? screenRefresh() : 0
  return frameAt(video.currentTime + ahead, r)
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
