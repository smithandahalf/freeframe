import { describe, expect, it } from 'vitest'
import { landAt, navOrder, navStep, type NavItem, type NavMark } from '../panel-nav'

const F = 1001 / 24000 // one frame at 23.976
const at = (frame: number) => frame * F
const item = (key: string, inF: number, outF: number): NavItem => ({ key, start: at(inF), end: at(outF), seek: at(inF) + F / 2 })

/** Presses `dir` repeatedly from `playhead`, landing each time, as the keys do. */
function walk(items: NavItem[], playhead: number, dir: 1 | -1, presses: number) {
  const ordered = navOrder(items)
  let p = playhead
  let last: NavMark | null = null
  const seen: string[] = []
  for (let n = 0; n < presses; n++) {
    const i = navStep(ordered, p, dir, last, F)
    if (i === null) break
    p = landAt(ordered[i])
    last = { key: ordered[i].key, time: p }
    seen.push(ordered[i].key)
  }
  return seen
}

describe('stepping through a panel', () => {
  const cues = [item('b', 100, 200), item('a', 10, 50), item('c', 300, 400)]

  it('goes in timeline order whatever the panel order', () => {
    expect(walk(cues, 0, 1, 10)).toEqual(['a', 'b', 'c'])
    expect(walk(cues, at(500), -1, 10)).toEqual(['c', 'b', 'a'])
  })

  it('between items: down is the next to start, up the last that started', () => {
    expect(navOrder(cues)[navStep(navOrder(cues), at(70), 1, null, F)!].key).toBe('b')
    expect(navOrder(cues)[navStep(navOrder(cues), at(70), -1, null, F)!].key).toBe('a')
  })

  it('inside an item: up and down go to the items before and after it', () => {
    const o = navOrder(cues)
    expect(o[navStep(o, at(150), 1, null, F)!].key).toBe('c')
    expect(o[navStep(o, at(150), -1, null, F)!].key).toBe('a')
  })

  it('stops at either end, never wrapping', () => {
    const o = navOrder(cues)
    expect(navStep(o, at(350), 1, null, F)).toBeNull()
    expect(navStep(o, at(20), -1, null, F)).toBeNull()
    expect(navStep(o, at(5), -1, null, F)).toBeNull()
    expect(navStep(o, at(450), 1, null, F)).toBeNull()
  })

  it('an empty panel does nothing', () => {
    expect(navStep([], 10, 1, null, F)).toBeNull()
  })

  it('identical starts: every item is visited, both ways, none skipped or stuck', () => {
    const same = [item('x1', 100, 150), item('x2', 100, 180), item('x3', 100, 120), item('y', 200, 300), item('w', 10, 20)]
    expect(walk(same, 0, 1, 10)).toEqual(['w', 'x1', 'x2', 'x3', 'y'])
    expect(walk(same, at(400), -1, 10)).toEqual(['y', 'x3', 'x2', 'x1', 'w'])
  })

  it('overlaps: the item the playhead is in is the one that started latest', () => {
    // A long cue with a short one inside it.
    const o = navOrder([item('long', 0, 1000), item('short', 300, 400), item('after', 1200, 1300)])
    // At 350 the playhead is in both; "the item" is the short one.
    expect(o[navStep(o, at(350), 1, null, F)!].key).toBe('after')
    expect(o[navStep(o, at(350), -1, null, F)!].key).toBe('long')
    expect(walk(o, 0, 1, 10)).toEqual(['short', 'after'])
  })

  it('lands on the middle of the first frame at 23.976', () => {
    const o = navOrder(cues)
    const i = navStep(o, 0, 1, null, F)!
    expect(landAt(o[i])).toBeCloseTo((10 + 0.5) * F, 12)
    // And from there, the item it landed on counts as "this one".
    expect(o[navStep(o, landAt(o[i]), 1, { key: 'a', time: landAt(o[i]) }, F)!].key).toBe('b')
  })

  it('a click, a scrub or playing moves the reference: a stale mark is ignored', () => {
    const o = navOrder(cues)
    // Marked on 'a', then the playhead moved into 'c' (scrubbed).
    expect(o[navStep(o, at(350), -1, { key: 'a', time: landAt(o[0]) }, F)!].key).toBe('b')
  })

  it('while playing, the item it landed on still counts a moment later', () => {
    const same = navOrder([item('x1', 100, 150), item('x2', 100, 180)])
    const landed = landAt(same[0])
    // 0.2 s on (playing), the next press goes to x2, not past it.
    expect(same[navStep(same, landed + 0.2, 1, { key: 'x1', time: landed }, F)!].key).toBe('x2')
  })

  it('thousands of items stay quick', () => {
    const many = Array.from({ length: 5000 }, (_, i) => item(String(i), i * 30, i * 30 + 25))
    const o = navOrder(many)
    const t0 = performance.now()
    for (let k = 0; k < 200; k++) navStep(o, at(k * 700), 1, null, F)
    expect(performance.now() - t0).toBeLessThan(500)
  })
})
