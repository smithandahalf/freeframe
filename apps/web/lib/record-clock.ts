/**
 * Where an AAF's record frames fall in a version's picture (fork), and back.
 *
 * Two clocks meet here, each with its own rate and timecode origin:
 * - the cut (AAF): record frames from its sequence start (`start_frame`,
 *   often 01:00:00:00), at its edit rate. The server keeps that rate as the
 *   whole-number timecode base (24 for a 23.976 sequence too);
 * - the picture (the version's file): its exact media rate, and its own start
 *   timecode where it has one (`startFrames` in its own timecode base).
 *
 * The rules:
 * 1. **Same timecode base** (24 AAF, 23.976 or 24 picture): one cut frame is
 *    one picture frame, at the picture's exact rate. True 24 stays 24/1.
 * 2. **Different bases** (a 25 fps copy of a 24 cut): either the copy keeps
 *    the running time ("elapsed": 10 s into the cut is 10 s into the copy),
 *    or it was speed-conformed frame for frame ("frames": the 25 fps copy
 *    plays 4% fast). Which one is decided from the evidence (the picture's
 *    length against the cut's), or given; with no evidence it is assumed to
 *    be running time, and marked `assumed` so the tools can say so.
 * 3. **Origins:** the picture's own start timecode places the cut's start
 *    in it, so leaders, slates and offsets before the cut are kept, when it
 *    is on the same timeline (within ten minutes of the cut's start, by
 *    timecode). A start far away (a review copy reset to 00:00:00:00), or
 *    none, isn't the cut's timeline: the picture then starts with the cut.
 * 4. **Sync:** the cut's picture sync (frames the picture runs late, in cut
 *    frames) and a tool's own nudge apply on top, unchanged.
 */
import { FALLBACK_FPS, frameStart, rateOf, timebase } from '@/lib/frame-rate'

export type Mapping = 'same' | 'elapsed' | 'frames'

/** The picture's side: its rate, its own start timecode as a frame count in
 *  its own base, whether it has one, the cut's picture sync and, where
 *  known, its length (for telling running time from speed-conformed). */
export type SourceBase = {
  fps: number
  startFrames: number
  sync?: number
  hasStart?: boolean
  duration?: number | null
  /** Set by hand where the evidence can't decide (rule 2). */
  mapping?: 'elapsed' | 'frames'
}

export type CutSide = { fps: number; start_frame: number; cut_points?: number[] }

export type RecordClock = {
  /** Cut frames per second, exactly, as they play in this picture. */
  rate: number
  mapping: Mapping
  /** Rule 2 had nothing to go on: running time was assumed. */
  assumed: boolean
  /** Whose start the cut's start is measured from (rule 3). */
  origin: 'file' | 'cut'
  /** Where the cut's start frame falls in the picture, in cut frames from
   *  the picture's first frame (sync not included). */
  originFrames: number
  /** The two rates, for saying what was assumed. */
  cutFps: number
  pictureFps: number | null
}

/** Within this much (timecode seconds) the picture's start is the cut's timeline. */
export const SAME_TIMELINE_S = 600

/** How much shorter than a mapping needs it the picture must be to rule
 *  that mapping out: 1%, well past rounding, well under the 4% between
 *  24 and 25. */
const RULED_OUT = 0.99

type Place = { rate: number; origin: 'file' | 'cut'; originFrames: number }

/** Where the cut sits in the picture under one mapping (rule 3). */
function place(cut: CutSide, base: SourceBase, mapping: Mapping, cutFps: number, pictureFps: number): Place {
  const cutBase = timebase(cutFps)
  const mediaBase = timebase(pictureFps)
  const rate = mapping === 'elapsed' ? cutFps : pictureFps
  if (base.hasStart !== false) {
    // Both starts as timecode seconds (frame counts over their own base).
    const apart = cut.start_frame / cutBase - base.startFrames / mediaBase
    if (Math.abs(apart) <= SAME_TIMELINE_S) {
      const originFrames =
        mapping === 'same'
          ? cut.start_frame - base.startFrames // whole frames, the same base
          : mapping === 'frames'
            ? // Frame for frame: the gap counted in the picture's frames,
              // which are cut frames here.
              (cut.start_frame * mediaBase) / cutBase - base.startFrames
            : apart * cutFps
      return { rate, origin: 'file', originFrames }
    }
  }
  return { rate, origin: 'cut', originFrames: 0 }
}

/**
 * Rule 2 from the evidence, only where it is conclusive: the picture must be
 * at least long enough to hold, under a mapping, whatever comes before the
 * cut (a leader, the picture sync) and the cut up to its last picture cut.
 * A picture clearly too short for one mapping rules it out; the other is
 * then established. Longer than both proves nothing (a tail, credits after
 * the last cut, a slate), so null: running time is assumed, and said so.
 */
export function mappingFromLengths(cut: CutSide, base: SourceBase, cutFps: number, pictureFps: number): 'elapsed' | 'frames' | null {
  const last = cut.cut_points?.length ? Math.max(...cut.cut_points) : null
  const duration = base.duration
  if (!duration || duration <= 0 || last === null || last <= cut.start_frame) return null
  const needs = (m: 'elapsed' | 'frames') => {
    const p = place(cut, base, m, cutFps, pictureFps)
    return Math.max(0, frameStart(last - cut.start_frame + p.originFrames + (base.sync ?? 0), p.rate))
  }
  const elapsedOut = duration < needs('elapsed') * RULED_OUT
  const framesOut = duration < needs('frames') * RULED_OUT
  if (elapsedOut && !framesOut) return 'frames'
  if (framesOut && !elapsedOut) return 'elapsed'
  return null
}

export function recordClock(cut: CutSide, base?: SourceBase | null): RecordClock {
  const cutFps = cut.fps || FALLBACK_FPS
  const cutBase = timebase(cutFps)
  const media = base?.fps && base.fps > 0 ? rateOf(base.fps) : null
  if (!media || !base) {
    // No picture rate known: the cut's own, from its start.
    return { rate: cutFps, mapping: 'same', assumed: false, origin: 'cut', originFrames: 0, cutFps, pictureFps: null }
  }
  const pictureFps = media.num / media.den
  let mapping: Mapping
  let assumed = false
  if (timebase(media) === cutBase) mapping = 'same'
  else {
    const found = base.mapping ?? mappingFromLengths(cut, base, cutFps, pictureFps)
    mapping = found ?? 'elapsed'
    assumed = !found
  }
  const p = place(cut, base, mapping, cutFps, pictureFps)
  return { ...p, mapping, assumed, cutFps, pictureFps }
}

/** Seconds into the picture where a record frame is (its start). The base's
 *  picture sync is added; a tool's nudge is the caller's to add to `frame`. */
export function frameToSeconds(frame: number, cut: CutSide, base?: SourceBase | null): number {
  const c = recordClock(cut, base)
  return Math.max(0, frameStart(frame - cut.start_frame + c.originFrames + (base?.sync ?? 0), c.rate))
}

/** The record frame on screen at a time in the picture: frameToSeconds the
 *  other way (a frame's own time gives that frame back). */
export function recordFrameAt(seconds: number, cut: CutSide, base?: SourceBase | null, offset = 0): number {
  const c = recordClock(cut, base)
  const into = seconds * c.rate - c.originFrames
  return cut.start_frame + Math.floor(into + 1e-6) - (base?.sync ?? 0) - offset
}

/** Where to land for a record frame: the middle of its first frame. */
export function frameMiddleSeconds(frame: number, cut: CutSide, base?: SourceBase | null): number {
  return frameToSeconds(frame, cut, base) + frameStart(0.5, recordClock(cut, base).rate)
}

/** A line for the tools to show when the mapping was assumed (rule 2), or
 *  the picture's own timecode was set aside (rule 3); null when all is
 *  established. */
export function clockNote(c: RecordClock, base?: SourceBase | null): string | null {
  const r = (v: number) => String(Math.round(v * 1000) / 1000)
  if (c.pictureFps !== null && c.mapping !== 'same') {
    const how = c.mapping === 'elapsed' ? 'by running time' : 'frame for frame (speed-conformed)'
    return `This video is ${r(c.pictureFps)} fps and the cut ${r(c.cutFps)}: placed ${how}${c.assumed ? ', assumed (nothing confirms it)' : ''}.`
  }
  if (base && base.hasStart !== false && c.origin === 'cut') {
    return "This video's own timecode doesn't match the cut's: placed from its first frame."
  }
  return null
}
