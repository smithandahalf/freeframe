import { describe, expect, it } from 'vitest'
import { blockLoudness, integratedLoudness, meanLoudness, toDb, truePeak } from '@/lib/loudness'

describe('loudness', () => {
  it('reads a full-scale 997 Hz-ish sine near -3 LUFS per channel', () => {
    // A sine of amplitude 1 has mean square 0.5; K-weighting is ~0 dB there.
    expect(blockLoudness([0.5])).toBeCloseTo(-3.70, 1)
    expect(blockLoudness([0.5, 0.5])).toBeCloseTo(-0.69, 1)
  })

  it('averages by energy', () => {
    expect(meanLoudness([-20, -20])).toBeCloseTo(-20, 5)
    expect(meanLoudness([-20, -30])).toBeCloseTo(-22.6, 1)
  })

  it('gates silence and quiet passages out of the integrated figure', () => {
    const blocks = [...Array(50).fill(-23), ...Array(50).fill(-80), ...Array(10).fill(-40)]
    expect(integratedLoudness(blocks)).toBeCloseTo(-23, 5)
    expect(integratedLoudness([-80, -90])).toBe(-Infinity)
  })

  it('finds inter-sample peaks above the sample peak', () => {
    // A sine at fs/4 sampled 45 degrees off its crests: samples sit at 0.707.
    const buf = new Float32Array(256)
    for (let i = 0; i < buf.length; i++) buf[i] = Math.sin((Math.PI / 2) * i + Math.PI / 4)
    const sample = Math.max(...Array.from(buf, Math.abs))
    expect(sample).toBeCloseTo(0.707, 2)
    expect(truePeak(buf)).toBeGreaterThan(0.95)
    expect(toDb(truePeak(buf))).toBeGreaterThan(-0.5)
  })
})
