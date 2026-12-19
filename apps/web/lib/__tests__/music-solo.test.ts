import { describe, it, expect } from 'vitest'
import { bwfStartOf, curveAt, levelAt, matchCheck, nextHear, type CuePlay, type LoadedMusic, type PlayPiece } from '../music-solo'

const piece = (p: Partial<PlayPiece>): PlayPiece => ({ in: 0, out: 100, sec: 0, fade_in: 0, fade_out: 0, gain: 1, curve: [], ...p })

describe('levels as cut (fork)', () => {
  it('follows Avid keyframed volume, held outside its points', () => {
    const c: [number, number][] = [[10, 1], [20, 0.5]]
    expect(curveAt(c, 0)).toBe(1)
    expect(curveAt(c, 15)).toBeCloseTo(0.75)
    expect(curveAt(c, 50)).toBe(0.5)
    expect(curveAt([], 5)).toBe(1)
  })

  it('takes the clip gain, the volume and the fades together', () => {
    const p = piece({ gain: 0.5, fade_in: 10, fade_out: 20, curve: [[0, 1], [100, 1]] })
    expect(levelAt(p, 5, 'music')).toBeCloseTo(0.25)
    expect(levelAt(p, 50, 'music')).toBeCloseTo(0.5)
    expect(levelAt(p, 90, 'music')).toBeCloseTo(0.25)
    expect(levelAt(p, 5, 'raw')).toBe(1)
  })

  it('steps through what you hear', () => {
    expect([nextHear('cut'), nextHear('music'), nextHear('raw')]).toEqual(['music', 'raw', 'cut'])
  })
})

describe('is this the music the AAF used (fork)', () => {
  const play = (p: Partial<CuePlay>): CuePlay => ({
    cue_id: 'c', source_name: 's', record_in: 0, record_out: 240, fps: 24, placed: true, files: {},
    pieces: [piece({ in: 0, out: 240, sec: 10 })], source: { length: 120, tc: null }, ...p,
  })
  const music = (duration: number, bwfStart: number | null = null) =>
    ({ buffer: { duration } as AudioBuffer, peaks: new Float32Array(0), bwfStart }) as LoadedMusic

  it('matches on length', () => {
    expect(matchCheck(play({}), music(120.2))).toEqual({ ok: true, lines: ["Matches the AAF's source (length)."] })
  })

  it('says when the length is off', () => {
    const r = matchCheck(play({}), music(220))
    expect(r.ok).toBe(false)
    expect(r.lines[0]).toContain("the AAF's source is 2:00")
  })

  it('says when the start timecode is off', () => {
    const r = matchCheck(play({ source: { length: 120, tc: [434842, 24] } }), music(120, 3600))
    expect(r.ok).toBe(false)
    expect(r.lines.join(' ')).toContain('start timecode')
  })

  it('says when the cut plays past the end of the file', () => {
    const r = matchCheck(play({ source: { length: null, tc: null } }), music(15))
    expect(r.lines.join(' ')).toContain('past the end of this file')
  })
})

describe('a broadcast WAV start time (fork)', () => {
  it('reads bext TimeReference over the sample rate', () => {
    const fmt = 16
    const bext = 346
    const ab = new ArrayBuffer(12 + 8 + fmt + 8 + bext + 8)
    const v = new DataView(ab)
    const put = (o: number, s: string) => [...s].forEach((ch, i) => v.setUint8(o + i, ch.charCodeAt(0)))
    put(0, 'RIFF'); put(8, 'WAVE')
    put(12, 'fmt '); v.setUint32(16, fmt, true); v.setUint32(20 + 4, 48000, true)
    const b = 20 + fmt
    put(b, 'bext'); v.setUint32(b + 4, bext, true); v.setUint32(b + 8 + 338, 48000 * 3600, true)
    put(b + 8 + bext, 'data')
    expect(bwfStartOf(ab)).toBe(3600)
    expect(bwfStartOf(new ArrayBuffer(4))).toBeNull()
  })
})
