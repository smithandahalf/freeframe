import { describe, it, expect } from 'vitest'
import { reelTimecode } from '../cue-sheet'

// A 24 fps cut starting at 01:00:00:00, reel 2 at 01:18:22:05 (fork).
const H = 3600 * 24
const imp = { fps: 24, start_frame: H, reels: [{ reel: 2, frame: H + (18 * 60 + 22) * 24 + 5 }, { reel: 1, frame: H }] }

describe('reelTimecode (fork): each reel from its own hour', () => {
  it('numbers reel 1 from 01:00:00:00', () => {
    expect(reelTimecode(H + 24 * 60, imp)).toBe('01:01:00:00')
  })

  it('numbers reel 2 from 02:00:00:00 at its locator', () => {
    expect(reelTimecode(imp.reels[0].frame, imp)).toBe('02:00:00:00')
    expect(reelTimecode(imp.reels[0].frame + 3 * 60 * 24, imp)).toBe('02:03:00:00')
  })

  it('starts reel 1 with the sequence when there are no locators', () => {
    expect(reelTimecode(H + 10, { fps: 24, start_frame: H, reels: [] })).toBe('01:00:00:10')
  })
})
