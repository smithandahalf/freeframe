import { describe, expect, it } from 'vitest'
import { steadyNow } from '../live-steady'

const run = (from: number, to: number, every: number) => {
  const out: number[] = []
  for (let t = from; t <= to; t += every) out.push(t)
  return out
}

describe('a new feed takes over only while it plays', () => {
  it('settled: 1.5 s in with frames coming', () => {
    expect(steadyNow(1000, 2600, run(1000, 2600, 40))).toBe(true)
    expect(steadyNow(1000, 2000, run(1000, 2000, 40))).toBe(false) // too soon
  })

  it('a feed that started and then froze never takes over', () => {
    const frames = run(1000, 2000, 40) // a second of frames, then nothing
    for (const now of [3000, 7000, 10_000, 60_000]) expect(steadyNow(1000, now, frames)).toBe(false)
  })

  it('slow but playing takes over after 6 s', () => {
    const slow = run(1000, 8000, 250) // 4 fps
    expect(steadyNow(1000, 6500, slow)).toBe(false)
    expect(steadyNow(1000, 7100, slow)).toBe(true)
  })

  it('nothing played yet: never', () => {
    expect(steadyNow(0, 99_999, [])).toBe(false)
  })
})
