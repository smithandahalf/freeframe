import { describe, expect, it } from 'vitest'
import {
  canDropFrame, editRate, frameAt, frameMiddle, frameStart, framesToTimecode, rateLabel, rateOf, RATES,
  sameRate, stepFrames, timebase, timecodeToFrames,
} from '@/lib/frame-rate'
import { formatSourceTimecode, formatTimecode, parseTimecode } from '@/lib/utils'
import { frameToSeconds, recordFrameAt } from '@/lib/cue-sheet'
import { shotSeconds } from '@/lib/vfx'

const ALL = RATES.map((r) => ({ ...r, fps: r.num / r.den }))
const HOUR = (fps: number) => Math.round(fps * 3600)

describe('rates are exact fractions (fork)', () => {
  it('knows every supported rate, however it is written', () => {
    expect(rateOf(23.976)).toEqual({ num: 24000, den: 1001 })
    expect(rateOf(23.98)).toEqual({ num: 24000, den: 1001 })
    expect(rateOf(24000 / 1001)).toEqual({ num: 24000, den: 1001 })
    expect(rateOf({ num: 24000, den: 1001 })).toEqual({ num: 24000, den: 1001 })
    expect(rateOf(24)).toEqual({ num: 24, den: 1 })
    expect(rateOf(29.97)).toEqual({ num: 30000, den: 1001 })
    expect(rateOf(47.952)).toEqual({ num: 48000, den: 1001 })
    expect(rateOf(59.94)).toEqual({ num: 60000, den: 1001 })
    expect(rateOf(119.88)).toEqual({ num: 120000, den: 1001 })
    for (const r of [25, 30, 48, 50, 60, 100, 120]) expect(rateOf(r)).toEqual({ num: r, den: 1 })
    expect(rateOf(12.5)).toEqual({ num: 12500, den: 1000 })
    expect(rateOf(0)).toBeNull()
    expect(rateOf(null)).toBeNull()
    expect(rateOf(NaN)).toBeNull()
  })

  it('never takes 24 for 23.976, or 30 for 29.97, or 60 for 59.94', () => {
    expect(sameRate(24, 23.976)).toBe(false)
    expect(sameRate(30, 29.97)).toBe(false)
    expect(sameRate(60, 59.94)).toBe(false)
    expect(sameRate(120, 119.88)).toBe(false)
    expect(sameRate(23.976, 24000 / 1001)).toBe(true)
    expect(sameRate(24, 24.0)).toBe(true)
  })

  it('counts timecode in the whole-number base; drop-frame only at 29.97 and 59.94', () => {
    const tb = ALL.map((r) => timebase(r.fps))
    expect(tb).toEqual([24, 24, 25, 30, 30, 30, 48, 48, 50, 60, 60, 60, 100, 120, 120])
    expect(ALL.filter((r) => canDropFrame(r.fps)).map((r) => r.label)).toEqual(['29.97 NDF', '29.97 DF', '59.94 NDF', '59.94 DF'])
    expect(canDropFrame(30)).toBe(false)
    expect(canDropFrame(23.976)).toBe(false)
  })

  it('names rates as people say them', () => {
    expect(rateLabel(24000 / 1001)).toBe('23.976')
    expect(rateLabel(24)).toBe('24')
    expect(rateLabel(29.97, true)).toBe('29.97 DF')
    expect(rateLabel(29.97)).toBe('29.97 NDF')
    expect(rateLabel(119.88)).toBe('119.88')
  })
})

describe('frames and seconds, at every rate', () => {
  for (const r of ALL) {
    it(`${r.label}: every frame round-trips, to two hours in`, () => {
      for (const n of [0, 1, 2, 1000, HOUR(r.fps) - 1, HOUR(r.fps), HOUR(r.fps) + 1, 2 * HOUR(r.fps) + 17]) {
        expect(frameAt(frameMiddle(n, r.fps), r.fps)).toBe(n)
        expect(frameAt(frameStart(n, r.fps), r.fps)).toBe(n)
        // A hair before a frame's start is still the frame before.
        if (n > 0) expect(frameAt(frameStart(n, r.fps) - 1e-4 / r.fps, r.fps)).toBe(n - 1)
      }
    })

    it(`${r.label}: ten thousand frame steps are ten thousand frames, with no drift`, () => {
      const from = HOUR(r.fps) + 7
      let t = frameMiddle(from, r.fps)
      for (let i = 0; i < 10_000; i++) t = stepFrames(t, 1, r.fps)
      expect(frameAt(t, r.fps)).toBe(from + 10_000)
      expect(t).toBeCloseTo(frameMiddle(from + 10_000, r.fps), 9)
      for (let i = 0; i < 10_000; i++) t = stepFrames(t, -1, r.fps)
      expect(frameAt(t, r.fps)).toBe(from)
    })
  }

  it('steps stop at the first and the last frame', () => {
    expect(frameAt(stepFrames(0, -1, 24), 24)).toBe(0)
    // 10 s at 23.976 has 240 frames (0–239): the last is 239.
    const dur = 240 * (1001 / 24000)
    expect(frameAt(stepFrames(frameMiddle(239, 23.976), 1, 23.976, dur), 23.976)).toBe(239)
    expect(frameAt(stepFrames(frameMiddle(238, 23.976), 1, 23.976, dur), 23.976)).toBe(239)
    // A duration rounded up a little (HLS's six decimals) is no extra frame:
    // 95 frames at 23.976 are 3.9622916… s, written 2.002 + 1.960292.
    expect(frameAt(stepFrames(frameMiddle(94, 23.976), 1, 23.976, 2.002 + 1.960292), 23.976)).toBe(94)
    expect(frameAt(stepFrames(frameMiddle(238, 59.94), 1, 59.94, 2.002 + 1.985317), 59.94)).toBe(238)
    // Step 0 is the middle of the frame a time is in (where the timeline lands).
    expect(stepFrames(2.52, 0, 25)).toBeCloseTo(63.5 / 25, 12)
  })

  it('a step at 23.976 is 1001/24000 s; at true 24 exactly 1/24 s', () => {
    expect(stepFrames(frameMiddle(100, 24), 1, 24) - frameMiddle(100, 24)).toBeCloseTo(1 / 24, 12)
    expect(stepFrames(frameMiddle(100, 23.976), 1, 23.976) - frameMiddle(100, 23.976)).toBeCloseTo(1001 / 24000, 12)
  })
})

describe('timecode at every rate', () => {
  for (const r of ALL) {
    it(`${r.label}: frame counts and timecode round-trip across two hours`, () => {
      const df = !!r.dropFrame
      const step = Math.max(1, Math.floor((2 * HOUR(r.fps)) / 997))
      for (let n = 0; n < 2 * HOUR(r.fps) + 3; n += step) {
        const tc = framesToTimecode(n, r.fps, df)
        const back = timecodeToFrames(tc, r.fps)!
        expect(back.frames, tc).toBe(n)
        expect(back.dropFrame).toBe(df)
      }
    })
  }

  it('29.97 drop-frame skips ;00 and ;01 each minute but every tenth', () => {
    expect(framesToTimecode(1799, 29.97, true)).toBe('00:00:59;29')
    expect(framesToTimecode(1800, 29.97, true)).toBe('00:01:00;02')
    expect(framesToTimecode(17981, 29.97, true)).toBe('00:09:59;29')
    expect(framesToTimecode(17982, 29.97, true)).toBe('00:10:00;00')
    expect(framesToTimecode(107892, 29.97, true)).toBe('01:00:00;00')
    expect(timecodeToFrames('00:01:00;02', 29.97)!.frames).toBe(1800)
    expect(timecodeToFrames('01:00:00;00', 29.97)!.frames).toBe(107892)
  })

  it('59.94 drop-frame skips ;00 to ;03', () => {
    expect(framesToTimecode(3599, 59.94, true)).toBe('00:00:59;59')
    expect(framesToTimecode(3600, 59.94, true)).toBe('00:01:00;04')
    expect(framesToTimecode(35964, 59.94, true)).toBe('00:10:00;00')
    expect(framesToTimecode(215784, 59.94, true)).toBe('01:00:00;00')
  })

  it('29.97 non-drop counts every frame number (and an hour of it is not an hour)', () => {
    expect(framesToTimecode(1800, 29.97, false)).toBe('00:01:00:00')
    expect(framesToTimecode(108000, 29.97, false)).toBe('01:00:00:00')
    expect(timecodeToFrames('00:01:00:00', 29.97)).toEqual({ frames: 1800, dropFrame: false })
  })

  it('drop-frame is only where the rate has it', () => {
    expect(timecodeToFrames('00:01:00;02', 30)).toEqual({ frames: 1802, dropFrame: false })
    expect(timecodeToFrames('00:01:00;02', 25)).toEqual({ frames: 1502, dropFrame: false })
    expect(framesToTimecode(1800, 30, true)).toBe('00:01:00:00')
  })

  it('rejects what is not timecode at the rate', () => {
    expect(timecodeToFrames('00:00:00:24', 24)).toBeNull()
    expect(timecodeToFrames('00:00:00:24', 25)).toEqual({ frames: 24, dropFrame: false })
    expect(timecodeToFrames('00:60:00:00', 24)).toBeNull()
    expect(timecodeToFrames('nonsense', 24)).toBeNull()
  })

  it('counts frames to three digits from 100 fps', () => {
    expect(framesToTimecode(119, 120)).toBe('00:00:00:119')
    expect(framesToTimecode(120, 119.88)).toBe('00:00:01:000')
    expect(timecodeToFrames('00:00:01:099', 100)!.frames).toBe(199)
  })

  it('wraps at 24 hours, as timecode does', () => {
    expect(framesToTimecode(24 * 86400 + 5, 24)).toBe('00:00:00:05')
    expect(framesToTimecode(-1, 24)).toBe('23:59:59:23')
  })
})

describe('a true 24.000 feature with a 01:00:00:00 start (the film)', () => {
  const start = parseTimecode('01:00:00:00', 24)!.frames
  const base24 = { fps: 24, startFrames: start, dropFrame: false, hasStart: true }
  const base23 = { fps: 24000 / 1001, startFrames: start, dropFrame: false, hasStart: true }
  const imp = { fps: 24, start_frame: start }

  it('an hour into the file is 02:00:00:00 at 24; 01:59:56:09 at 23.976', () => {
    expect(formatSourceTimecode(3600, base24)).toBe('02:00:00:00')
    expect(formatSourceTimecode(frameMiddle(86400, 24), base24)).toBe('02:00:00:00')
    expect(formatSourceTimecode(3600, base23)).toBe('01:59:56:09')
    expect(formatSourceTimecode(frameMiddle(86400, 23.976), base23)).toBe('02:00:00:00')
  })

  it('the AAF frame for 02:00:00:00 is exactly 3600 s in at 24, 3603.6 s at 23.976', () => {
    expect(frameToSeconds(start + 86400, imp, base24)).toBe(3600)
    expect(frameToSeconds(start + 86400, imp, base23)).toBeCloseTo(3603.6, 9)
    expect(recordFrameAt(frameMiddle(86400, 24), imp, base24)).toBe(start + 86400)
    expect(recordFrameAt(frameMiddle(86400, 23.976), imp, base23)).toBe(start + 86400)
    // Two hours in, still the same frame at both rates.
    expect(recordFrameAt(shotSeconds(start + 172800, imp, base24), imp, base24)).toBe(start + 172800)
    expect(recordFrameAt(shotSeconds(start + 172800, imp, base23), imp, base23)).toBe(start + 172800)
  })

  it('a file with no start timecode counts AAF frames from the AAF start, at its own rate', () => {
    const noTc = { fps: 24000 / 1001, startFrames: 0, dropFrame: false, hasStart: false }
    expect(frameToSeconds(start, imp, noTc)).toBe(0)
    expect(frameToSeconds(start + 86400, imp, noTc)).toBeCloseTo(3603.6, 9)
  })
})

describe('the AAF rate against the picture rate', () => {
  it('uses the picture rate when it shares the AAF timecode base', () => {
    expect(editRate(24, 24000 / 1001)).toBeCloseTo(24000 / 1001, 12)
    expect(editRate(24, 24)).toBe(24)
    expect(editRate(30, 29.97)).toBeCloseTo(30000 / 1001, 12)
    expect(editRate(60, 59.94)).toBeCloseTo(60000 / 1001, 12)
  })
  it('keeps the AAF rate when the picture is another base, and falls back to 24', () => {
    expect(editRate(24, 25)).toBe(24)
    expect(editRate(null, 25)).toBe(25)
    expect(editRate(25, null)).toBe(25)
    expect(editRate(null, null)).toBe(24)
  })
})

describe('zero-based timecode at the real rate', () => {
  it('numbers frames 00–23 at 23.976 (no fractions), and to 59 at 59.94', () => {
    expect(formatTimecode(1.5, 23.976)).toBe('00:00:01:11')
    expect(formatTimecode(frameMiddle(23, 23.976), 23.976)).toBe('00:00:00:23')
    expect(formatTimecode(frameMiddle(59, 59.94), 59.94)).toBe('00:00:00:59')
    expect(formatTimecode(83.5, 24)).toBe('00:01:23:12')
  })
  it('keeps counting hours past a day for a running time', () => {
    expect(formatTimecode(25 * 3600, 24)).toBe('25:00:00:00')
  })
})
