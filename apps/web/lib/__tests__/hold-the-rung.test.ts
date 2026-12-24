import type Hls from 'hls.js'
import type { Events } from 'hls.js'
import { describe, expect, it } from 'vitest'
import { holdTheRung, keepsRung } from '../hold-the-rung'

describe('keepsRung', () => {
  it('keeps 1080p with 0.19 s left where it loads in 62 ms (seen on a feature)', () => {
    expect(keepsRung(0.19, 2, [59, 33, 27, 62])).toBe(true)
  })
  it("leaves it to hls.js where the slowest wouldn't make it, nothing is known, or there's plenty ahead", () => {
    expect(keepsRung(0.19, 2, [40, 40, 140])).toBe(false)
    expect(keepsRung(0.05, 2, [62])).toBe(false)
    expect(keepsRung(0.19, 2, [])).toBe(false)
    expect(keepsRung(4.5, 2, [62])).toBe(false)
    expect(keepsRung(0, 2, [62])).toBe(false)
  })
})

function setup({ time, auto = true }: { time: number; auto?: boolean }) {
  let on: ((e: string, d: unknown) => void) | null = null
  const hls = { nextAutoLevel: -1, on: (_e: string, f: typeof on) => { on = f } }
  const video = { currentTime: time }
  holdTheRung(video as HTMLVideoElement, hls as unknown as Hls, { FRAG_LOADED: 'l' } as unknown as typeof Events, () => auto)
  const load = (sn: number | string, level: number, ms: number, extra: object = {}) =>
    on!('l', { frag: { type: 'main', sn, level, start: Number(sn) * 2, end: Number(sn) * 2 + 2, duration: 2, stats: { aborted: false, loading: { start: 1000, end: 1000 + ms } }, ...extra } })
  return { hls, video, load }
}

describe('holdTheRung', () => {
  it('holds the rung for the next segment when a shot starts just before this one ends', () => {
    const { hls, load } = setup({ time: 49.81 })
    load(24, 0, 62)
    expect(hls.nextAutoLevel).toBe(0)
  })
  it('not on a slow connection, nor for a segment the video is not in, nor with a rung picked by hand', () => {
    const slow = setup({ time: 49.81 })
    slow.load(24, 0, 900)
    expect(slow.hls.nextAutoLevel).toBe(-1)
    const ahead = setup({ time: 45 })
    ahead.load(24, 0, 62)
    expect(ahead.hls.nextAutoLevel).toBe(-1)
    const picked = setup({ time: 49.81, auto: false })
    picked.load(24, 0, 62)
    expect(picked.hls.nextAutoLevel).toBe(-1)
  })
  it('judges a rung by its own loads', () => {
    const { hls, load } = setup({ time: 49.81 })
    load(20, 1, 10)
    load(21, 1, 10)
    load(24, 0, 400) // the sharper one's first: slow
    expect(hls.nextAutoLevel).toBe(-1)
  })
  it('counts neither audio, init segments nor aborted loads', () => {
    const { hls, load } = setup({ time: 49.81 })
    load(24, 0, 62, { type: 'audio' })
    load('initSegment', 0, 62)
    load(24, 0, 62, { stats: { aborted: true, loading: { start: 0, end: 62 } } })
    expect(hls.nextAutoLevel).toBe(-1)
  })
})
