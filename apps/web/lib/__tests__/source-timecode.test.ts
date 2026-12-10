import { describe, expect, it } from 'vitest'
import { formatSourceTimecode, parseTimecode } from '@/lib/utils'

describe('source timecode', () => {
  it('starts from the master timecode', () => {
    const base = { fps: 24, startFrames: parseTimecode('01:00:00:00', 24)!.frames, dropFrame: false }
    expect(formatSourceTimecode(0, base)).toBe('01:00:00:00')
    expect(formatSourceTimecode(61.5, base)).toBe('01:01:01:12')
  })

  it('counts 23.976 on a 24-frame timebase', () => {
    const base = { fps: 23.976, startFrames: 0, dropFrame: false }
    // 24 real frames take 1.001 s at 23.976.
    expect(formatSourceTimecode(24 / 23.976, base)).toBe('00:00:01:00')
  })

  it('writes 29.97 drop-frame like an NLE', () => {
    const base = { fps: 29.97, startFrames: 0, dropFrame: true }
    expect(formatSourceTimecode(1800 / 29.97, base)).toBe('00:01:00;02')
    expect(formatSourceTimecode(17982 / 29.97, base)).toBe('00:10:00;00')
  })

  it('reads drop-frame starts', () => {
    const p = parseTimecode('00:01:00;02', 29.97)!
    expect(p.dropFrame).toBe(true)
    expect(p.frames).toBe(1800)
    expect(parseTimecode('nonsense', 24)).toBeNull()
  })

  it('falls back to zero-based timecode without a base', () => {
    expect(formatSourceTimecode(1, null)).toMatch(/^00:00:01[:;]00$/)
  })
})
