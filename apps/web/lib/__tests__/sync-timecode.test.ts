import { describe, expect, it } from 'vitest'
import { formatSourceTimecode } from '../utils'
import { frameToSeconds } from '../cue-sheet'

// A cut whose picture runs 2 frames late against its AAF (fork).
const base = { fps: 24, startFrames: 86400, dropFrame: false, sync: 2 }
const imp = { fps: 24, start_frame: 86400 }

describe('the viewer shows the Avid sequence timecode', () => {
  it('takes the picture sync off the file timecode', () => {
    expect(formatSourceTimecode(2 / 24 + 0.01, base)).toBe('01:00:00:00')
    expect(formatSourceTimecode(2 / 24 + 0.01, { ...base, sync: 0 })).toBe('01:00:00:02')
  })
  it('puts an AAF frame where the picture shows it', () => {
    expect(frameToSeconds(86400, imp, base)).toBeCloseTo(2 / 24)
    // A tracker's own base has no sync: it adds the offset itself.
    expect(frameToSeconds(86400, imp, { fps: 24, startFrames: 86400 })).toBe(0)
  })
})
