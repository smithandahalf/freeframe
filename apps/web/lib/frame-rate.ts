/**
 * Frame rates, exactly (fork). Every rate is a fraction: 24 is 24/1 and
 * 23.976 is 24000/1001, so the two are never the same rate, a frame's time
 * is (frame × den) / num with no running error, and stepping a frame lands
 * on the next frame however far into a two-hour reel you are.
 *
 * Three rates can differ for one picture, and this module keeps them apart:
 * - the media rate: the file's own (from its stream, per version);
 * - the timecode base: the whole number timecode counts in (24 for both 24
 *   and 23.976; 30 for 29.97 and 30), with drop-frame only for 29.97/59.94;
 * - an AAF's rate, which the server today keeps as that whole-number base.
 *
 * Variable-frame-rate files (phones, screen recordings) have no single
 * frame length: the nominal rate is used, so frame numbers there are close,
 * not exact. See docs/frame-rates.md.
 */

export type Rate = { num: number; den: number }

/** The rates FreeFrame is built for, in the order a menu lists them. */
export const RATES: { label: string; num: number; den: number; dropFrame?: boolean }[] = [
  { label: '23.976', num: 24000, den: 1001 },
  { label: '24', num: 24, den: 1 },
  { label: '25', num: 25, den: 1 },
  { label: '29.97 NDF', num: 30000, den: 1001 },
  { label: '29.97 DF', num: 30000, den: 1001, dropFrame: true },
  { label: '30', num: 30, den: 1 },
  { label: '47.952', num: 48000, den: 1001 },
  { label: '48', num: 48, den: 1 },
  { label: '50', num: 50, den: 1 },
  { label: '59.94 NDF', num: 60000, den: 1001 },
  { label: '59.94 DF', num: 60000, den: 1001, dropFrame: true },
  { label: '60', num: 60, den: 1 },
  { label: '100', num: 100, den: 1 },
  { label: '119.88', num: 120000, den: 1001 },
  { label: '120', num: 120, den: 1 },
]

/** Used only where nothing says what the rate is (as before: 24). */
export const FALLBACK_FPS = 24

const NTSC_BASES = [24, 30, 48, 60, 120]

/**
 * A rate as an exact fraction. NTSC rates (n × 1000/1001: 23.976, 29.97,
 * 47.952, 59.94, 119.88) are recognised however they arrive, as 23.976,
 * 23.98 or 24000/1001 = 23.97602…; whole rates are over 1; anything else
 * is kept to the thousandth. Within 0.005 of an NTSC rate means that rate:
 * the nearest whole rate is 0.024 away, so 24 and 23.976 can't be mixed up.
 */
export function rateOf(fps: number | Rate | null | undefined): Rate | null {
  if (fps == null) return null
  if (typeof fps === 'object') {
    if (!(fps.num > 0 && fps.den > 0)) return null
    return rateOf(fps.num / fps.den)
  }
  if (!Number.isFinite(fps) || fps <= 0) return null
  for (const base of NTSC_BASES) {
    if (Math.abs(fps - (base * 1000) / 1001) < 0.005) return { num: base * 1000, den: 1001 }
  }
  if (Math.abs(fps - Math.round(fps)) < 0.001) return { num: Math.round(fps), den: 1 }
  return { num: Math.round(fps * 1000), den: 1000 }
}

/** rateOf, never null: the fallback rate when nothing is known. */
export function rateOr(fps: number | Rate | null | undefined, fallback: number = FALLBACK_FPS): Rate {
  return rateOf(fps) ?? (rateOf(fallback) as Rate)
}

/** Frames per second as a number (24000/1001 → 23.976023976…). */
export function fpsValue(fps: number | Rate | null | undefined): number {
  const r = rateOr(fps)
  return r.num / r.den
}

/** The same rate? 24 and 23.976 are not; 23.976 and 23.98 are. */
export function sameRate(a: number | Rate | null | undefined, b: number | Rate | null | undefined): boolean {
  const x = rateOf(a)
  const y = rateOf(b)
  return !!x && !!y && x.num * y.den === y.num * x.den
}

/** The whole number timecode counts in: 24 for 23.976 and 24, 30 for 29.97. */
export function timebase(fps: number | Rate | null | undefined): number {
  const r = rateOr(fps)
  return Math.max(1, Math.round(r.num / r.den))
}

/** Drop-frame timecode exists only for 29.97 and 59.94 (SMPTE 12M). */
export function canDropFrame(fps: number | Rate | null | undefined): boolean {
  const r = rateOf(fps)
  return !!r && r.den === 1001 && (r.num === 30000 || r.num === 60000)
}

/** The rate as people say it: "23.976", "24", "29.97 DF". */
export function rateLabel(fps: number | Rate | null | undefined, dropFrame = false): string {
  const r = rateOf(fps)
  if (!r) return '—'
  const known = RATES.find((k) => k.num * r.den === r.num * k.den && !!k.dropFrame === (dropFrame && canDropFrame(r)))
  if (known) return known.label
  const v = r.num / r.den
  return String(Math.round(v * 1000) / 1000)
}

/** The frame a time is in, counting from 0 at 0 s (a hair under a frame's
 *  start, from float rounding, counts as that frame). */
export function frameAt(seconds: number, fps: number | Rate | null | undefined, tolerance = 1e-6): number {
  const r = rateOr(fps)
  return Math.max(0, Math.floor((seconds * r.num) / r.den + tolerance))
}

/** When a frame starts, in seconds. */
export function frameStart(frame: number, fps: number | Rate | null | undefined): number {
  const r = rateOr(fps)
  return (frame * r.den) / r.num
}

/** The middle of a frame, in seconds: where to seek to show it (a seek to a
 *  frame's very edge can show the one before). */
export function frameMiddle(frame: number, fps: number | Rate | null | undefined): number {
  const r = rateOr(fps)
  return ((frame + 0.5) * r.den) / r.num
}

/** One frame's length in seconds. */
export function frameDuration(fps: number | Rate | null | undefined): number {
  const r = rateOr(fps)
  return r.den / r.num
}

/**
 * Where `n` frames from the frame at `seconds` is (n = ±1 for a frame step),
 * at that frame's middle. Counted from the frame number, not by adding
 * 1/fps to a time, so a thousand steps are a thousand frames exactly. Never
 * before the first frame, nor after the last when the duration is known.
 */
export function stepFrames(seconds: number, n: number, fps: number | Rate | null | undefined, duration?: number | null): number {
  let target = Math.max(0, frameAt(seconds, fps) + n)
  if (duration && duration > 0) {
    const r = rateOr(fps)
    // A stated duration is often rounded up a little (HLS writes six
    // decimals): a thousandth of a frame over isn't another frame.
    const last = Math.max(0, Math.ceil((duration * r.num) / r.den - 1e-3) - 1)
    target = Math.min(target, last)
  }
  return frameMiddle(target, fps)
}

const two = (v: number) => String(v).padStart(2, '0')

/**
 * A frame count (in the timecode base) as HH:MM:SS:FF, or HH:MM:SS;FF in
 * drop-frame, which skips frame numbers 00–01 (00–03 at 59.94) at the start
 * of every minute except each tenth. Wraps at 24 hours, as timecode does.
 * Rates of 100 and over count frames to three digits (HH:MM:SS:FFF).
 */
export function framesToTimecode(frames: number, fps: number | Rate | null | undefined, dropFrame = false): string {
  const tb = timebase(fps)
  const df = dropFrame && canDropFrame(fps)
  const day = df ? (tb === 60 ? 5178816 : 2589408) : tb * 86400
  let n = Math.round(frames) % day
  if (n < 0) n += day
  if (df) {
    const drop = tb === 60 ? 4 : 2
    const per10 = tb * 600 - drop * 9
    const per1 = tb * 60 - drop
    const d = Math.floor(n / per10)
    const m = n % per10
    n += drop * 9 * d + (m > drop ? drop * Math.floor((m - drop) / per1) : 0)
  }
  const ff = n % tb
  const s = Math.floor(n / tb)
  const fDigits = tb > 99 ? 3 : 2
  return `${two(Math.floor(s / 3600) % 24)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}${df ? ';' : ':'}${String(ff).padStart(fDigits, '0')}`
}

/**
 * HH:MM:SS:FF (or ;FF, or .FF / ,FF as some tools write drop-frame) as a
 * frame count in the timecode base. Drop-frame is taken
 * from the separator, and only where the rate has it. Null for anything
 * that isn't timecode at this rate (frames past the base, minutes past 59).
 */
export function timecodeToFrames(tc: string, fps: number | Rate | null | undefined): { frames: number; dropFrame: boolean } | null {
  const m = /^(\d{1,2})[:;.](\d{2})[:;.](\d{2})([:;.,])(\d{2,3})$/.exec(tc.trim())
  if (!m) return null
  const tb = timebase(fps)
  const [hh, mm, ss, ff] = [m[1], m[2], m[3], m[5]].map(Number)
  if (mm > 59 || ss > 59 || ff >= tb) return null
  const dropFrame = m[4] !== ':' && canDropFrame(fps)
  // Drop-frame labels 00–01 (00–03 at 59.94) don't exist at the start of a
  // minute, except every tenth: 00:01:00;00 isn't a frame.
  if (dropFrame && ss === 0 && ff < (tb === 60 ? 4 : 2) && mm % 10 !== 0) return null
  let frames = ((hh * 60 + mm) * 60 + ss) * tb + ff
  if (dropFrame) {
    const drop = tb === 60 ? 4 : 2
    const totalMinutes = hh * 60 + mm
    frames -= drop * (totalMinutes - Math.floor(totalMinutes / 10))
  }
  return { frames, dropFrame }
}

/**
 * The rate an AAF's frame numbers advance at, for turning them into time in
 * this version's picture. The server keeps an AAF's rate as its whole-number
 * timecode base (24 for a 23.976 sequence too), so where the version's own
 * media rate has that same base, the media rate is the exact one: a 23.976
 * picture plays 24000/1001 of the AAF's frames a second, a true 24 picture
 * 24. A media rate with another base (a 25 fps proxy of a 24 cut) isn't the
 * AAF's: its rate stands. Either alone is used as it is.
 */
export function editRate(aafFps: number | null | undefined, mediaFps: number | null | undefined): number {
  const media = rateOf(mediaFps)
  const aaf = rateOf(aafFps)
  if (media && (!aaf || Math.round(media.num / media.den) === Math.round(aaf.num / aaf.den))) return media.num / media.den
  if (aaf) return aaf.num / aaf.den
  return FALLBACK_FPS
}
