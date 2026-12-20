import { describe, expect, it } from 'vitest'
import { autoStep, PROGRAM_AUTO as cfg, startAuto, type AutoState } from '../live-auto'

const half = () => 0.5 // the random part: half of the jitter
const run = (s: AutoState, from: number, seconds: number, strained: boolean, random = half) => {
  let st = s
  for (let i = 1; i <= seconds; i++) st = autoStep(st, { strained }, from + i * 1000, cfg, random)
  return st
}

describe('Auto, both ways', () => {
  it('steps down after four strained seconds, not one', () => {
    let s = startAuto(0, 2, 0, cfg, half)
    s = run(s, 10_000, 1, true)
    expect(s.level).toBe(0)
    s = run(s, 11_000, 3, true)
    expect(s.level).toBe(1)
  })

  it('ignores strain while a new feed settles', () => {
    let s = startAuto(0, 2, 0, cfg, half)
    s = run(s, 0, 7, true) // within the first 8 s
    expect(s.level).toBe(0)
  })

  it('steps back up after a long calm spell, but never above where it started', () => {
    let s = startAuto(0, 2, 0, cfg, half)
    s = run(s, 10_000, 4, true)
    expect(s.level).toBe(1)
    const downAt = s.changedAt
    // 8 s settling, then 45 s + half of 30 s = 60 s of calm.
    s = run(s, downAt, 67, false)
    expect(s.level).toBe(1)
    s = run(s, downAt + 67_000, 2, false)
    expect(s.level).toBe(0)
    s = run(s, s.changedAt, 600, false)
    expect(s.level).toBe(0) // the ceiling
  })

  it('a guest who started at Data saver never goes to HD on its own', () => {
    const s = run(startAuto(1, 2, 0, cfg, half), 0, 600, false)
    expect(s.level).toBe(1)
  })

  it('a step up that brings trouble is undone, and the next try waits longer', () => {
    let s = startAuto(0, 2, 0, cfg, half)
    s = run(s, 10_000, 4, true) // down to 1
    s = run(s, s.changedAt, 70, false) // up to 0, on probation
    expect(s.level).toBe(0)
    const upAt = s.changedAt
    s = run(s, upAt + 8_000, 1, true) // trouble right after settling
    expect(s.level).toBe(1)
    expect(s.backoff[0]).toBe(90_000)
    const backAt = s.changedAt
    s = run(s, backAt, 110, false)
    expect(s.level).toBe(1) // 8 s + 90 s + 15 s now
    s = run(s, backAt + 110_000, 10, false)
    expect(s.level).toBe(0)
  })

  it('does not go below the lightest level', () => {
    const s = run(startAuto(2, 2, 0, cfg, half), 10_000, 30, true)
    expect(s.level).toBe(2)
  })

  it('waits for room before stepping up', () => {
    let s = startAuto(0, 2, 0, cfg, half)
    s = run(s, 10_000, 4, true)
    const t0 = s.changedAt
    for (let i = 1; i <= 120; i++) s = autoStep(s, { strained: false, roomForUp: false }, t0 + i * 1000, cfg, half)
    expect(s.level).toBe(1)
    s = autoStep(s, { strained: false, roomForUp: true }, t0 + 121_000, cfg, half)
    expect(s.level).toBe(0)
  })

  it('viewers who stepped down together step up at different times', () => {
    const times = [0.05, 0.5, 0.95].map((r) => {
      let s = startAuto(0, 2, 0, cfg, () => r)
      s = run(s, 10_000, 4, true, () => r)
      const at = s.changedAt
      let t = 0
      while (s.level === 1 && t < 200) {
        t++
        s = autoStep(s, { strained: false }, at + t * 1000, cfg, () => r)
      }
      return t
    })
    expect(new Set(times).size).toBe(3)
    expect(Math.max(...times) - Math.min(...times)).toBeGreaterThanOrEqual(25)
  })
})
