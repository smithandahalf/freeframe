import { describe, expect, it } from 'vitest'
import { pictureShots, sceneResolver, slate, type SheetEvidence } from '../scene-identity'

const range = { start: 0, end: 10 }
const lines = [{ start: 1, end: 4 }, { start: 6, end: 9 }]
const shots = [{ a: 0, b: 5, clip: '032B-1' }, { a: 5, b: 10, clip: 'Sc32B-T2' }]
const sheet: SheetEvidence = { version_id: 'v1', rows: [], script_scenes: [{ number: '32' }] }

describe('AAF scene evidence', () => {
  it.each([
    ['Sc23A-T4', '23A'], ['A001_S23A_T4', '23A'], ['scene 0047', '47'], ['23A_4', '23A'],
    ['23A4', '23A'], ['48-03', '48'], ['S006_T3', '6'], ['12.4', '12'],
    ['A001_C032_1213', null], ['2025-04-07', null], ['01:12:33:04', null],
    ['Music_45_2', null], ['216', null], ['B002C017', null],
  ])('parses %s conservatively', (clip, expected) => expect(slate(clip)).toBe(expected))

  it('distinguishes a possible setup from a known suffixed scene', () => {
    expect(sceneResolver(shots, lines)(range)).toMatchObject({ number: '32B', confidence: 'review' })
    expect(sceneResolver(shots, lines, sheet)(range)).toMatchObject({ number: '32', confidence: 'review' })
    const both = { ...sheet, script_scenes: [{ number: '32' }, { number: '32B' }] }
    expect(sceneResolver(shots, lines, both)(range)).toMatchObject({ number: '32B', confidence: 'strong' })
  })

  it('does not let repeated cutaways outvote the main scene or double count overlapping speech', () => {
    const clips = [{ a: 0, b: 4, clip: '11-1' }, { a: 4, b: 8, clip: '11-2' },
      ...[8, 8.5, 9, 9.5].map(a => ({ a, b: a + 0.5, clip: '12-1' }))]
    const match = sceneResolver(clips, [range, ...lines])(range)
    expect(match).toMatchObject({ number: '11', confidence: 'strong' })
    expect(match?.detail).toContain('80% of dialogue time')
    expect(sceneResolver(clips, [{ start: 8, end: 10 }])(range)).toMatchObject({ confidence: 'conflict', number: '' })
  })

  it('leaves split decisions, silent footage and sparse coverage for review', () => {
    expect(sceneResolver([shots[0], { ...shots[1], clip: '9-3' }], lines)(range)?.number).toBe('')
    expect(sceneResolver(shots, [])(range)?.confidence).toBe('review')
    expect(sceneResolver([shots[0]], lines)(range)).toBeNull()
    expect(sceneResolver(shots, lines)({ start: 10, end: 11 })).toBeNull()
  })

  it('respects a manual number, including an intentional blank', () => {
    const resolve = (number: string) => sceneResolver(shots, lines, {
      ...sheet, rows: [{ ...range, number, by: { number: 'you' } }],
    })(range)
    expect(resolve('12X')).toMatchObject({ number: '12X', source: 'Continuity' })
    expect(resolve('')).toBeNull()
  })

  it('applies record origin, media rate and sync only to the matching version', () => {
    const cut = { version_id: 'v1', fps: 24, start_frame: 86400, frame_offset: 12,
      cut_points: [86400, 86424], cut_clips: ['10-1', '10-2'] }
    const base = { fps: 24000 / 1001, startFrames: 86388, duration: 8 }
    const result = pictureShots('v1', cut, base)
    expect(result[0].a).toBeCloseTo(1.001)
    expect(result[0].b).toBeCloseTo(2.002)
    expect(result[1].b).toBe(8)
    expect(pictureShots('v2', cut, base)).toEqual([])
    expect(pictureShots('v1', { ...cut, version_id: undefined }, base)).toEqual([])
  })

  it('does not extend a truncated clip list into the unseen remainder', () => {
    const cut = { version_id: 'v1', fps: 24, start_frame: 0,
      cut_points: Array.from({ length: 2000 }, (_, i) => i * 24), cut_clips: Array(2000).fill('10-1') }
    expect(pictureShots('v1', cut, null, { ...sheet, duration: 7200 })).toHaveLength(1999)
  })
})
