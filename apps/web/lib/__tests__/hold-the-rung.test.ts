import type Hls from 'hls.js'
import type { Events } from 'hls.js'
import { describe, expect, it } from 'vitest'
import { holdTheRung, keepsRung } from '../hold-the-rung'

describe('keepsRung', () => {
  const at = (ahead: number, took: number[], more: object = {}) => keepsRung({ ahead, segment: 2, took, ...more })

  it('keeps 1080p where it loads in time (seen on a feature)', () => {
    expect(at(0.19, [62])).toBe(true)
    // 128 ms after a pause, with 187 ms left: half as much again was 192.
    expect(at(0.1875, [43, 26, 22, 128])).toBe(true)
  })
  it('asks for more room where the connection is not proven fast', () => {
    expect(at(0.1875, [128])).toBe(false) // one load
    expect(at(0.6, [300, 550, 420, 410])).toBe(false) // not fast
    expect(at(0.9, [300, 550, 420, 410])).toBe(true)
  })
  it('takes the next a moment late on a proven fast one, not more', () => {
    expect(at(0.06, [40, 40, 45, 60])).toBe(true)
    expect(at(0.06, [40, 40, 45, 400])).toBe(false)
  })
  it("doesn't step down where that takes as long, its playlist first", () => {
    expect(at(0.05, [300], { before: 290, answer: 25 })).toBe(true)
    expect(at(0.05, [900], { before: 290, answer: 25 })).toBe(false)
    expect(at(0.05, [300], { before: 0, answer: 25 })).toBe(false)
  })
  it("leaves it to hls.js where nothing is known, or there's plenty ahead", () => {
    expect(at(0.19, [])).toBe(false)
    expect(at(4.5, [62])).toBe(false)
    expect(at(0, [62])).toBe(false)
  })
})

function setup({ time, auto = true, ready = [true, true, true] }: { time: number; auto?: boolean; ready?: boolean[] }) {
  const on: Record<string, (e: string, d: unknown) => void> = {}
  const hls = {
    nextAutoLevel: -1,
    levels: ready.map((r) => ({ details: r ? {} : undefined })),
    on: (e: string, f: (e: string, d: unknown) => void) => { on[e] = f },
  }
  const video = { currentTime: time }
  holdTheRung(video as HTMLVideoElement, hls as unknown as Hls, { FRAG_LOADED: 'l', LEVEL_LOADED: 'p' } as unknown as typeof Events, () => auto)
  const load = (sn: number | string, level: number, ms: number, extra: object = {}) =>
    on.l('l', { frag: { type: 'main', sn, level, start: Number(sn) * 2, end: Number(sn) * 2 + 2, duration: 2, stats: { aborted: false, loading: { start: 1000, first: 1020, end: 1000 + ms } }, ...extra } })
  const playlist = (ms: number) => on.p('p', { stats: { loading: { start: 500, first: 510, end: 500 + ms } } })
  return { hls, video, load, playlist }
}

describe('holdTheRung', () => {
  it('holds the rung for the next segment when a shot starts just before this one ends', () => {
    const { hls, load } = setup({ time: 49.81 })
    load(24, 2, 62)
    expect(hls.nextAutoLevel).toBe(2)
  })
  it('not on a slow connection, nor for a segment the video is not in, nor with a rung picked by hand', () => {
    const slow = setup({ time: 49.81 })
    slow.load(24, 2, 900)
    expect(slow.hls.nextAutoLevel).toBe(-1)
    const ahead = setup({ time: 45 })
    ahead.load(24, 2, 62)
    expect(ahead.hls.nextAutoLevel).toBe(-1)
    const picked = setup({ time: 49.81, auto: false })
    picked.load(24, 2, 62)
    expect(picked.hls.nextAutoLevel).toBe(-1)
  })
  it("counts a softer rung's playlist only while none has it", () => {
    const none = setup({ time: 49.9, ready: [false, false, true] })
    none.playlist(320)
    none.load(24, 2, 300)
    expect(none.hls.nextAutoLevel).toBe(2)
    const one = setup({ time: 49.9, ready: [true, false, true] })
    one.playlist(320)
    one.load(24, 2, 300)
    expect(one.hls.nextAutoLevel).toBe(-1)
  })
  it('judges a rung by its own loads', () => {
    const { hls, load } = setup({ time: 49.81 })
    load(20, 1, 10)
    load(21, 1, 10)
    load(24, 2, 400) // the sharper one's first: slow
    expect(hls.nextAutoLevel).toBe(-1)
  })
  it('counts neither audio, init segments nor aborted loads', () => {
    const { hls, load } = setup({ time: 49.81 })
    load(24, 2, 62, { type: 'audio' })
    load('initSegment', 2, 62)
    load(24, 2, 62, { stats: { aborted: true, loading: { start: 0, first: 5, end: 62 } } })
    expect(hls.nextAutoLevel).toBe(-1)
  })
})
