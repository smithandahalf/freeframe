import { describe, expect, it } from 'vitest'
import { clockNote, frameMiddleSeconds, mappingFromLengths, recordClock } from '@/lib/record-clock'
import { frameToSeconds, recordFrameAt } from '@/lib/cue-sheet'
import { shotSeconds } from '@/lib/vfx'
import { timecodeToFrames } from '@/lib/frame-rate'

// A 24 fps cut from 01:00:00:00; record frame 86640 is ten seconds in.
const imp = { fps: 24, start_frame: 86400 }
const TEN = 86400 + 240

const both = (frame: number, base: Parameters<typeof frameToSeconds>[2]) => {
  const t = frameToSeconds(frame, imp, base)
  return { t, back: recordFrameAt(shotSeconds(frame, imp, base), imp, base), mid: frameMiddleSeconds(frame, imp, base) }
}

describe('a 25 fps copy of a 24 fps cut (Codex finding 1)', () => {
  it('its own 01:00:00:00 start: ten seconds in, by running time', () => {
    const base = { fps: 25, startFrames: 90000, hasStart: true }
    const r = both(TEN, base)
    expect(r.t).toBeCloseTo(10, 9)
    expect(r.back).toBe(TEN)
    expect(r.mid).toBeCloseTo(10 + 0.5 / 24, 9)
    // Nothing confirms running time over speed-conformed: said so.
    expect(recordClock(imp, base)).toMatchObject({ mapping: 'elapsed', assumed: true, origin: 'file' })
    expect(clockNote(recordClock(imp, base), base)).toMatch(/25 fps and the cut 24: placed by running time, assumed/)
  })

  it('no timecode of its own: ten seconds in, from its first frame', () => {
    const base = { fps: 25, startFrames: 0, hasStart: false }
    expect(both(TEN, base).t).toBeCloseTo(10, 9)
    expect(both(TEN, base).back).toBe(TEN)
  })

  it('as long as the cut proves nothing (a tail, credits, a slate could make up 4%): assumed, and said', () => {
    const cut = { ...imp, cut_points: [86400, 90000, 86400 + 24 * 3600] }
    const base = { fps: 25, startFrames: 90000, hasStart: true, duration: 3600 + 20 }
    expect(mappingFromLengths(cut, base, 24, 25)).toBeNull()
    expect(recordClock(cut, base)).toMatchObject({ mapping: 'elapsed', assumed: true })
    expect(frameToSeconds(TEN, cut, base)).toBeCloseTo(10, 9)
    expect(clockNote(recordClock(cut, base), base)).toMatch(/assumed/)
  })

  it('too short for running time: speed-conformed is established (ten seconds of cut is 9.6 s)', () => {
    const cut = { ...imp, cut_points: [86400, 86400 + 24 * 3600] }
    const base = { fps: 25, startFrames: 90000, hasStart: true, duration: 3456 + 5 }
    expect(mappingFromLengths(cut, base, 24, 25)).toBe('frames')
    expect(recordClock(cut, base)).toMatchObject({ mapping: 'frames', assumed: false })
    expect(frameToSeconds(TEN, cut, base)).toBeCloseTo(9.6, 9)
    expect(recordFrameAt(shotSeconds(TEN, cut, base), cut, base)).toBe(TEN)
  })

  it('too short for frame for frame: running time is established (a 24 copy of a 25 cut)', () => {
    const cut25 = { fps: 25, start_frame: 90000, cut_points: [90000, 90000 + 25 * 3600] }
    const base = { fps: 24, startFrames: 86400, hasStart: true, duration: 3600 + 5 }
    expect(recordClock(cut25, base)).toMatchObject({ mapping: 'elapsed', assumed: false })
    expect(clockNote(recordClock(cut25, base), base)).toMatch(/by running time\.$/)
  })

  it('counts a leader before the cut: a long leader on a running-time copy doesn\'t look speed-conformed', () => {
    const cut = { ...imp, cut_points: [86400, 86400 + 24 * 3600] }
    // Ten minutes before 01:00:00:00, then the cut at running time.
    const leader = { fps: 25, startFrames: 90000 - 600 * 25, hasStart: true, duration: 600 + 3600 + 2 }
    expect(mappingFromLengths(cut, leader, 24, 25)).toBeNull()
    // Two minutes of leader, then speed-conformed: too short for running time.
    const conformed = { fps: 25, startFrames: 90000 - 120 * 25, hasStart: true, duration: 120 + 3456 + 2 }
    expect(mappingFromLengths(cut, conformed, 24, 25)).toBe('frames')
    expect(frameToSeconds(86400, cut, conformed)).toBeCloseTo(120, 9)
  })

  it('counts the picture sync too', () => {
    const cut = { ...imp, cut_points: [86400, 86400 + 24 * 3600] }
    // Exactly long enough for speed-conformed with 48 frames of sync.
    const base = { fps: 25, startFrames: 90000, hasStart: true, sync: 48, duration: 3456 + 48 / 25 }
    expect(mappingFromLengths(cut, base, 24, 25)).toBe('frames')
  })

  it('set by hand where the evidence can\'t decide', () => {
    const base = { fps: 25, startFrames: 90000, hasStart: true, mapping: 'frames' as const }
    expect(frameToSeconds(TEN, imp, base)).toBeCloseTo(9.6, 9)
  })

  it('a leader before the cut, speed-conformed: the gap is the picture\'s own frames', () => {
    // Starts 00:59:50:00 at 25: 250 picture frames (10 s) before the cut.
    const base = { fps: 25, startFrames: 89750, hasStart: true, mapping: 'frames' as const }
    expect(frameToSeconds(86400, imp, base)).toBeCloseTo(10, 9)
  })
})

describe('origins (Codex finding 2): Review and the standalone tools, one rule', () => {
  it('a review copy reset to 00:00:00:00 starts with the cut, not an hour before it', () => {
    const base = { fps: 24, startFrames: 0, hasStart: true }
    expect(frameToSeconds(TEN, imp, base)).toBeCloseTo(10, 9)
    expect(recordFrameAt(shotSeconds(TEN, imp, base), imp, base)).toBe(TEN)
    expect(recordClock(imp, base).origin).toBe('cut')
    expect(clockNote(recordClock(imp, base), base)).toMatch(/own timecode doesn't match the cut's/)
  })

  it('no embedded timecode: from its first frame', () => {
    const base = { fps: 24, startFrames: 0, hasStart: false }
    expect(frameToSeconds(TEN, imp, base)).toBeCloseTo(10, 9)
    expect(clockNote(recordClock(imp, base), base)).toBeNull()
  })

  it('a matching 01:00:00:00 start: ten seconds, no note', () => {
    const base = { fps: 24, startFrames: 86400, hasStart: true }
    expect(frameToSeconds(TEN, imp, base)).toBe(10)
    expect(clockNote(recordClock(imp, base), base)).toBeNull()
  })

  it('a deliberate leader is kept: from 00:59:50:00 the cut starts ten seconds in', () => {
    const base = { fps: 24, startFrames: 86160, hasStart: true }
    expect(frameToSeconds(86400, imp, base)).toBe(10)
    expect(frameToSeconds(TEN, imp, base)).toBe(20)
    expect(recordFrameAt(shotSeconds(TEN, imp, base), imp, base)).toBe(TEN)
    // A two-minute countdown and slate too.
    expect(frameToSeconds(86400, imp, { fps: 24, startFrames: 86400 - 120 * 24, hasStart: true })).toBe(120)
  })

  it('picture sync and a tool\'s nudge apply on top, unchanged', () => {
    const base = { fps: 24, startFrames: 86400, hasStart: true, sync: 2 }
    expect(frameToSeconds(TEN, imp, base)).toBeCloseTo(10 + 2 / 24, 9)
    expect(recordFrameAt(shotSeconds(TEN, imp, base), imp, base)).toBe(TEN)
    // A tracker's nudge: added to the frame going in, taken off coming back.
    expect(frameToSeconds(TEN + 3, imp, { fps: 24, startFrames: 86400, hasStart: true })).toBeCloseTo(10 + 3 / 24, 9)
    expect(recordFrameAt(10 + 3.5 / 24, imp, { fps: 24, startFrames: 86400, hasStart: true }, 3)).toBe(TEN)
    // With a reset copy too: sync is the cut's, whatever the file's timecode.
    expect(frameToSeconds(TEN, imp, { fps: 24, startFrames: 0, hasStart: true, sync: 2 })).toBeCloseTo(10 + 2 / 24, 9)
  })
})

describe('true 24 and 23.976 stay exact', () => {
  it('true 24: an hour in is 3600 s exactly; two hours too', () => {
    const base = { fps: 24, startFrames: 86400, hasStart: true }
    expect(frameToSeconds(86400 * 2, imp, base)).toBe(3600)
    expect(frameToSeconds(86400 * 3, imp, base)).toBe(7200)
    expect(recordFrameAt(shotSeconds(86400 * 3, imp, base), imp, base)).toBe(86400 * 3)
    expect(recordClock(imp, base)).toMatchObject({ mapping: 'same', rate: 24, assumed: false })
  })
  it('a 23.976 picture of a "24" AAF: one frame each, at 24000/1001', () => {
    const base = { fps: 24000 / 1001, startFrames: 86400, hasStart: true }
    expect(frameToSeconds(86400 * 2, imp, base)).toBeCloseTo(3603.6, 9)
    expect(recordFrameAt(shotSeconds(86400 * 2, imp, base), imp, base)).toBe(86400 * 2)
    expect(clockNote(recordClock(imp, base), base)).toBeNull()
  })
  it('29.97 drop-frame picture of a "30" AAF from 01:00:00;00', () => {
    const cut = { fps: 30, start_frame: timecodeToFrames('01:00:00;00', 29.97)!.frames }
    const base = { fps: 30000 / 1001, startFrames: cut.start_frame, hasStart: true }
    expect(frameToSeconds(cut.start_frame + 1800, cut, base)).toBeCloseTo(1800 * 1001 / 30000, 9)
  })
  it('no picture rate known: the cut\'s own rate from its start (as before)', () => {
    expect(frameToSeconds(TEN, imp, null)).toBe(10)
    expect(recordFrameAt(10.01, imp, null)).toBe(TEN)
  })
})

describe('drop-frame labels that don\'t exist (Codex finding 3)', () => {
  it('rejects ;00 and ;01 at the start of a minute at 29.97, but not each tenth', () => {
    expect(timecodeToFrames('00:01:00;00', 29.97)).toBeNull()
    expect(timecodeToFrames('00:01:00;01', 29.97)).toBeNull()
    expect(timecodeToFrames('00:01:00;02', 29.97)).toEqual({ frames: 1800, dropFrame: true })
    expect(timecodeToFrames('00:10:00;00', 29.97)).toEqual({ frames: 17982, dropFrame: true })
    expect(timecodeToFrames('01:00:00;00', 29.97)).toEqual({ frames: 107892, dropFrame: true })
    expect(timecodeToFrames('00:00:00;00', 29.97)).toEqual({ frames: 0, dropFrame: true })
  })
  it('rejects ;00–;03 at 59.94', () => {
    for (const ff of ['00', '01', '02', '03']) expect(timecodeToFrames(`00:01:00;${ff}`, 59.94)).toBeNull()
    expect(timecodeToFrames('00:01:00;04', 59.94)).toEqual({ frames: 3600, dropFrame: true })
    expect(timecodeToFrames('00:20:00;00', 59.94)).not.toBeNull()
  })
  it('the non-drop-frame labels are all valid', () => {
    expect(timecodeToFrames('00:01:00:00', 29.97)).toEqual({ frames: 1800, dropFrame: false })
    expect(timecodeToFrames('00:01:00:01', 59.94)).toEqual({ frames: 3601, dropFrame: false })
    expect(timecodeToFrames('00:01:00:00', 30)).toEqual({ frames: 1800, dropFrame: false })
  })
})
