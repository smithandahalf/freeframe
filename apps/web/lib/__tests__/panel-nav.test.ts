import { describe, expect, it } from 'vitest'
import { landAt, navOrder, navStep, selectedKey, type NavItem, type NavMark } from '../panel-nav'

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
    // Rapid presses: a few milliseconds apart, the playhead where each landed.
    const i = navStep(ordered, p, dir, last, F, n * 5)
    if (i === null) break
    p = landAt(ordered[i])
    last = { key: ordered[i].key, time: p, at: n * 5 }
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
    expect(o[navStep(o, landAt(o[i]), 1, { key: 'a', time: landAt(o[i]), at: 0 }, F, 0)!].key).toBe('b')
  })

  it('a click, a scrub or playing moves the reference: a stale mark is ignored', () => {
    const o = navOrder(cues)
    // Marked on 'a', then the playhead moved into 'c' (scrubbed).
    expect(o[navStep(o, at(350), -1, { key: 'a', time: landAt(o[0]), at: 0 }, F, 1000)!].key).toBe('b')
  })

  it('while playing, the item it landed on still counts a moment later', () => {
    const same = navOrder([item('x1', 100, 150), item('x2', 100, 180)])
    const landed = landAt(same[0])
    // 0.2 s on (playing), the next press goes to x2, not past it.
    expect(same[navStep(same, landed + 0.2, 1, { key: 'x1', time: landed, at: 0 }, F, 200, 1)!].key).toBe('x2')
  })

  describe('short shots, four frames each, and a playhead moved by hand', () => {
    const shots = navOrder([item('A', 100, 104), item('B', 104, 108), item('C', 108, 112)])
    const onA: NavMark = { key: 'A', time: landAt(shots[0]), at: 0 }
    const midB = at(105) + F / 2

    it('scrubbed from A into B, paused: up is A, down is C', () => {
      expect(shots[navStep(shots, midB, -1, onA, F, 1500)!].key).toBe('A')
      expect(shots[navStep(shots, midB, 1, onA, F, 1500)!].key).toBe('C')
      // The same at once, and with the rate known to be paused.
      expect(shots[navStep(shots, midB, -1, onA, F, 50, 0)!].key).toBe('A')
      expect(shots[navStep(shots, midB, 1, onA, F, 50, 0)!].key).toBe('C')
    })

    it('scrubbed back before A: up is nothing earlier, down is A', () => {
      const before = at(98)
      expect(navStep(shots, before, -1, onA, F, 800)).toBeNull()
      expect(shots[navStep(shots, before, 1, onA, F, 800)!].key).toBe('A')
    })

    it('played on from A into B: steps go from B', () => {
      // 6 frames on at 1×, a quarter of a second later.
      const t = landAt(shots[0]) + 6 * F
      expect(shots[navStep(shots, t, 1, onA, F, 250, 1)!].key).toBe('C')
      expect(shots[navStep(shots, t, -1, onA, F, 250, 1)!].key).toBe('A')
    })

    it('rapid presses visit every shot, and scrubbing between presses takes over', () => {
      expect(walk(shots, at(90), 1, 10)).toEqual(['A', 'B', 'C'])
      expect(walk(shots, at(120), -1, 10)).toEqual(['C', 'B', 'A'])
      // Down to A, scrub into C, down: nothing after C (not B again).
      const a = navStep(shots, at(90), 1, null, F, 0)!
      const mark: NavMark = { key: shots[a].key, time: landAt(shots[a]), at: 0 }
      expect(navStep(shots, at(109), 1, mark, F, 300, 0)).toBeNull()
      expect(shots[navStep(shots, at(109), -1, mark, F, 300, 0)!].key).toBe('B')
    })

    it('identical starts still step one by one, whatever the wait while paused', () => {
      const same = navOrder([item('x1', 100, 104), item('x2', 100, 104), item('x3', 100, 106)])
      const p = landAt(same[1])
      expect(same[navStep(same, p, 1, { key: 'x2', time: p, at: 0 }, F, 60_000, 0)!].key).toBe('x3')
      expect(same[navStep(same, p, -1, { key: 'x2', time: p, at: 0 }, F, 60_000, 0)!].key).toBe('x1')
    })

    it('scrubbed from a long item into a shorter one inside it, paused: steps go from the shorter one', () => {
      const o = navOrder([item('long', 100, 200), item('short', 150, 154), item('after', 220, 230), item('before', 40, 50)])
      const onLong: NavMark = { key: 'long', time: landAt(o[1]), at: 0 }
      const inShort = at(151) + F / 2
      // Paused (rate 0): the playhead didn't play there, it was moved.
      expect(o[navStep(o, inShort, 1, onLong, F, 2000, 0)!].key).toBe('after')
      expect(o[navStep(o, inShort, -1, onLong, F, 2000, 0)!].key).toBe('long')
      // Played there at 1× (2.1 s later): the same, it's in the shorter one.
      expect(o[navStep(o, inShort, 1, onLong, F, 2100, 1)!].key).toBe('after')
    })

    it('a frame stepped back by hand is a move: it goes from where it is', () => {
      // On B (landed), one frame back is A's last frame.
      const landedB = landAt(shots[1])
      const back = landedB - F
      expect(shots[navStep(shots, back, 1, { key: 'B', time: landedB, at: 0 }, F, 400, 0)!].key).toBe('B')
    })
  })

  it('thousands of items stay quick', () => {
    const many = Array.from({ length: 5000 }, (_, i) => item(String(i), i * 30, i * 30 + 25))
    const o = navOrder(many)
    const t0 = performance.now()
    for (let k = 0; k < 200; k++) navStep(o, at(k * 700), 1, null, F)
    expect(performance.now() - t0).toBeLessThan(500)
  })
})

describe('the one row shown selected', () => {
  const F2 = 1001 / 24000
  const it2 = (key: string, a: number, b: number): NavItem => ({ key, start: a * F2, end: b * F2 })
  const o = navOrder([it2('long', 0, 100), it2('short', 40, 50), it2('x1', 200, 210), it2('x2', 200, 220), it2('later', 300, 310)])
  const at2 = (f: number) => (f + 0.5) * F2

  it('follows playback when nothing was picked: the latest-started item there, one only', () => {
    expect(selectedKey(o, at2(10), null, F2)).toBe('long')
    expect(selectedKey(o, at2(45), null, F2)).toBe('short') // never long and short together
    expect(selectedKey(o, at2(205), null, F2)).toBe('x1') // identical starts: the first
    expect(selectedKey(o, at2(150), null, F2)).toBeNull()
  })

  it('keeps a deliberate pick while the playhead is on it (identical starts too)', () => {
    expect(selectedKey(o, at2(200), 'x2', F2)).toBe('x2')
    expect(selectedKey(o, at2(0), 'long', F2)).toBe('long')
  })

  it('a pick stays lit between items, and gives way once playback reaches another item', () => {
    expect(selectedKey(o, at2(260), 'x2', F2)).toBe('x2')
    expect(selectedKey(o, at2(301), 'x2', F2)).toBe('later')
    // Played from long into short inside it: short, the more specific.
    expect(selectedKey(o, at2(41), 'long', F2)).toBe('short')
  })

  it('a pick that no longer exists (filtered out) falls back to playback', () => {
    expect(selectedKey(o, at2(10), 'gone', F2)).toBe('long')
  })
})
