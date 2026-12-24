import { describe, expect, it } from 'vitest'
import { recordFrame } from '../gang'

describe('recordFrame', () => {
  for (const fps of [24, 24000 / 1001, 25, 30000 / 1001, 60000 / 1001]) {
    it(`names the frame a time is in, anywhere in it, at ${fps.toFixed(3)}`, () => {
      const cut = { startFrame: 86400, frameOffset: 8, fps }
      for (const n of [0, 1, 47, 48, 1199, 143855, 172000]) {
        // Its very start as the browser rounds it (to the microsecond), its middle, and just before the next.
        for (const t of [Math.ceil((n / fps) * 1e6) / 1e6, (n + 0.5) / fps, (n + 0.98) / fps]) {
          expect(recordFrame(cut, t)).toBe(86392 + n)
        }
      }
    })
  }
})
