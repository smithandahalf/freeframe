import { describe, expect, it } from 'vitest'
import { withoutSound } from '../without-sound'

const u32 = (...n: number[]) => n.flatMap((x) => [(x >>> 24) & 255, (x >>> 16) & 255, (x >>> 8) & 255, x & 255])
const str = (s: string) => [...s].map((c) => c.charCodeAt(0))
const box = (type: string, ...body: number[][]): number[] => {
  const b = body.flat()
  return [...u32(b.length + 8), ...str(type), ...b]
}
const trak = (id: number, kind: string) => box('trak', box('tkhd', u32(0, 0, 0, id, 0)), box('mdia', box('hdlr', u32(0, 0), str(kind), u32(0, 0, 0))))
const traf = (id: number) => box('traf', box('tfhd', u32(0x20000, id)), box('trun', u32(1, 1, 99)))
const buf = (b: number[]) => new Uint8Array(b).buffer
const names = (d: ArrayBuffer) => [...new TextDecoder('latin1').decode(d).matchAll(/moov|trak|trex|moof|traf|sidx|mdat|free/g)].map((m) => m[0])

describe('a film without its sound', () => {
  it('takes the sound out of the first segment and of those after, moving nothing', () => {
    const sound = new Set<number>()
    const init = buf([...box('ftyp', u32(0)), ...box('moov', trak(1, 'vide'), trak(2, 'soun'), box('mvex', box('trex', u32(0, 1)), box('trex', u32(0, 2))))])
    const long = init.byteLength
    expect(withoutSound(init, sound)).toBe(true)
    expect([...sound]).toEqual([2])
    expect(names(init)).toEqual(['moov', 'trak', 'free', 'trex', 'free'])
    const seg = buf([...box('sidx', u32(0, 1)), ...box('sidx', u32(0, 2)), ...box('moof', traf(1), traf(2)), ...box('mdat', u32(1, 2, 3))])
    const before = new Uint8Array(seg.slice(0))
    expect(withoutSound(seg, sound)).toBe(true)
    expect(names(seg)).toEqual(['sidx', 'free', 'moof', 'traf', 'free', 'mdat'])
    // Only names changed: eight letters.
    expect(new Uint8Array(seg).filter((x, i) => x !== before[i]).length <= 8).toBe(true)
    expect(init.byteLength).toBe(long)
  })

  it('leaves a silent film, and anything that is no MP4, as it is', () => {
    const only = buf([...box('moov', trak(1, 'vide'))])
    const ts = new Uint8Array(376).fill(0x47).buffer
    for (const d of [only, ts, new ArrayBuffer(3)]) {
      const was = new Uint8Array(d.slice(0))
      expect(withoutSound(d, new Set())).toBe(false)
      expect([...new Uint8Array(d)]).toEqual([...was])
    }
  })
})
