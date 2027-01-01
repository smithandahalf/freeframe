import { describe, expect, it } from 'vitest'
import { firstFrame } from '../first-frame'

const f = 1 / 24
const target = 4 + f / 2 // the middle of the frame at 4 s
type V = { seeking: boolean; readyState: number; currentTime: number; src: string; ranges: [number, number][] }
function player(over: Partial<V> = {}) {
  const v: V = { seeking: false, readyState: 4, currentTime: target, src: 'blob:x', ranges: [[2, 6]], ...over }
  return {
    ...v,
    currentSrc: v.src,
    buffered: { length: v.ranges.length, start: (i: number) => v.ranges[i][0], end: (i: number) => v.ranges[i][1] },
  } as unknown as HTMLVideoElement
}
const ask = (v: HTMLVideoElement, reported: number | null, asked = 0) => firstFrame(v, { target, f, reported, asked })

describe('the first frame of a quick look', () => {
  it('waits for a settled, buffered picture after repeated zero timestamps on the WebKit mini-player', () => {
    const check = (v: HTMLVideoElement, reported = 0, asked = 1) =>
      firstFrame(v, { target, f, reported, asked, retriedZero: true })
    expect(ask(player(), 0, 1)).toBe('wrong')
    expect(check(player(), 0, 0)).toBe('wrong')
    expect(check(player())).toBe('perhaps')
    expect(check(player({ ranges: [] }))).toBe('no')
    expect(check(player({ seeking: true }))).toBe('no')
    expect(check(player({ currentTime: target + f }))).toBe('no')
    expect(check(player({ readyState: 1 }))).toBe('no')
    expect(check(player(), target + f)).toBe('wrong')
    expect(check(player(), 2)).toBe('wrong')
    expect(check(player(), 4)).toBe('yes')
  })

  it('is there when it was reported', () => {
    expect(ask(player(), 4)).toBe('yes')
    // Chrome rounds to the microsecond; 23.976 on a 24 fps cut sits off the grid.
    expect(ask(player(), 4 - 1e-6)).toBe('yes')
    expect(ask(player(), target - (1001 / 24000) * 0.99)).toBe('yes')
  })

  it('is not there while it is seeking, has no picture, or is somewhere else', () => {
    expect(ask(player({ seeking: true }), 4)).toBe('no')
    expect(ask(player({ readyState: 1 }), 4)).toBe('no')
    expect(ask(player({ currentTime: 0 }), null)).toBe('no')
    expect(ask(player({ currentTime: 0 }), 4)).toBe('no')
  })

  it("is not taken for granted while its part of the film hasn't arrived", () => {
    // hls.js: the next segment is here, this one isn't, and the seek says it's done.
    expect(ask(player({ ranges: [[6, 8]] }), 6)).toBe('no')
    expect(ask(player({ ranges: [[6, 8]] }), null)).toBe('no')
    expect(ask(player({ ranges: [] }), null)).toBe('no')
  })

  it('is wrong when another frame is on screen with its data here', () => {
    expect(ask(player(), 6)).toBe('wrong')
    expect(ask(player(), 4 + f)).toBe('wrong')
    expect(ask(player(), 4 - f)).toBe('wrong')
  })

  it('never accepts a later frame, and an earlier one only once asked again', () => {
    expect(ask(player(), 6, 3)).toBe('wrong')
    expect(ask(player(), 4 - f, 1)).toBe('yes')
    expect(ask(player(), 2, 3)).toBe('wrong')
  })

  it("waits a few refreshes when nothing was reported, or on Safari's own clock", () => {
    expect(ask(player(), null)).toBe('perhaps')
    expect(ask(player({ src: 'https://x/a.m3u8', ranges: [] }), 90)).toBe('perhaps')
    expect(ask(player({ src: 'https://x/a.m3u8', readyState: 1 }), 90)).toBe('no')
  })
})
