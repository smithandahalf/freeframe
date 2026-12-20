import { describe, expect, it } from 'vitest'
import {
  autoActivated,
  autoExpire,
  autoInterrupted,
  autoShed,
  autoStep,
  autoWantsUp,
  CAMERA_AUTO,
  PROGRAM_AUTO as cfg,
  startAuto,
  type AutoConfig,
  type AutoState,
} from '../live-auto'

const half = () => 0.5 // the random part: half of the jitter
/** One sample a second from `from` (exclusive) for `seconds`. */
const run = (s: AutoState, from: number, seconds: number, strained: boolean, c: AutoConfig = cfg, random = half, roomForUp?: boolean) => {
  let st = s
  for (let i = 1; i <= seconds; i++) st = autoStep(st, { strained, roomForUp }, from + i * 1000, c, random)
  return st
}
/** Steps down to Data saver and lets that feed show. */
const downOnce = (random = half) => {
  let s = startAuto(0, 2, 0, cfg, random)
  s = run(s, 10_000, 4, true, cfg, random)
  expect(s.pending).toMatchObject({ to: 1, up: false })
  return autoActivated(s, 1, 15_000, cfg)
}
/** First sample time at which the level becomes `level`, or null. */
const whenLevel = (s: AutoState, from: number, seconds: number, level: number, random = half) => {
  let st = s
  for (let i = 1; i <= seconds; i++) {
    st = autoStep(st, { strained: false }, from + i * 1000, cfg, random)
    if (st.level === level) return { at: from + i * 1000, s: st }
  }
  return null
}

describe('Auto, both ways', () => {
  it('uses the conservative 60 to 90 s for the program', () => {
    expect(cfg.upBaseMs).toBe(60_000)
    expect(cfg.upBaseMs + cfg.upJitterMs).toBe(90_000)
  })

  it('steps down after four strained seconds, not one', () => {
    let s = startAuto(0, 2, 0, cfg, half)
    s = run(s, 10_000, 1, true)
    expect(s.level).toBe(0)
    s = run(s, 11_000, 3, true)
    expect(s.level).toBe(1)
  })

  it('ignores strain while a feed settles', () => {
    const s = run(downOnce(), 15_000, 7, true)
    expect(s.level).toBe(1)
  })

  it('steps back up only after 60 to 90 s of observed calm, and never above where it started', () => {
    const s = downOnce()
    // Settles 8 s after showing (23 s), then 75 s of calm (half the jitter).
    const up = whenLevel(s, 15_000, 200, 0)
    expect(up?.at).toBe(23_000 + 75_000)
    const st = run(autoActivated(up!.s, 0, up!.at + 2000, cfg), up!.at + 2000, 600, false)
    expect(st.level).toBe(0)
  })

  it('a guest who started at Data saver never goes to HD on its own', () => {
    expect(run(startAuto(1, 2, 0, cfg, half), 0, 600, false).level).toBe(1)
  })

  it('a gap in sampling is not calm time: one sample after a long silence does not step up', () => {
    let s = downOnce()
    s = run(s, 15_000, 20, false) // some calm
    // Then nothing for ten minutes (asleep), then one healthy sample.
    s = autoStep(s, { strained: false }, 15_000 + 20_000 + 600_000, cfg, half)
    expect(s.level).toBe(1)
    expect(s.calmSamples).toBe(1)
  })

  it('a reconnect or waking starts the calm over', () => {
    let s = downOnce()
    s = run(s, 15_000, 70, false)
    s = autoInterrupted(s)
    const up = whenLevel(s, 85_000, 200, 0)
    expect(up!.at).toBeGreaterThanOrEqual(85_000 + 75_000)
  })

  it('samples while the new feed connects are the old feed and count for nothing', () => {
    const s = downOnce()
    const up = whenLevel(s, 15_000, 200, 0)!.s
    expect(up.pending).toMatchObject({ to: 0, up: true })
    // The old (lighter) feed is strained meanwhile: no effect.
    const still = run(up, 100_000, 10, true)
    expect(still.level).toBe(0)
    expect(still.pending).not.toBeNull()
    expect(still.probation).toBeNull()
  })

  it('an upgrade whose feed is not ready within 25 s is abandoned, keeping the working feed, with a longer wait', () => {
    const s = downOnce()
    const found = whenLevel(s, 15_000, 200, 0)!
    const gaveUp = run(found.s, found.at, 26, false)
    expect(gaveUp.level).toBe(1)
    expect(gaveUp.pending).toBeNull()
    expect(gaveUp.backoff[0]).toBe(120_000)
  })

  it('probation starts when the new feed shows, and trouble on it undoes the step', () => {
    const s = downOnce()
    const found = whenLevel(s, 15_000, 200, 0)!
    // Shows 12 s later: probation runs from then, not from the decision.
    let st = autoActivated(found.s, 0, found.at + 12_000, cfg)
    expect(st.probation).toEqual({ from: 1, until: found.at + 12_000 + 30_000 })
    st = run(st, found.at + 12_000 + 8_000, 1, true) // trouble just after settling
    expect(st.level).toBe(1)
    expect(st.backoff[0]).toBe(120_000)
  })

  it('does not go below the lightest level', () => {
    let s = startAuto(2, 2, 0, cfg, half)
    s = run(s, 10_000, 30, true)
    expect(s.level).toBe(2)
    expect(s.pending).toBeNull()
  })

  it('waits for room before stepping up', () => {
    let s = startAuto(0, 1, 0, CAMERA_AUTO, half)
    s = run(s, 10_000, 4, true, CAMERA_AUTO)
    expect(s.level).toBe(1) // a webcam's change takes effect at once
    s = run(s, 14_000, 300, false, CAMERA_AUTO, half, false)
    expect(s.level).toBe(1)
    s = run(s, 314_000, 1, false, CAMERA_AUTO, half, true)
    expect(s.level).toBe(0)
  })

  it('viewers who stepped down together step up at different times', () => {
    const times = [0.05, 0.5, 0.95].map((r) => whenLevel(downOnce(() => r), 15_000, 300, 0, () => r)!.at)
    expect(new Set(times).size).toBe(3)
    expect(Math.max(...times) - Math.min(...times)).toBeGreaterThanOrEqual(25_000)
  })

  it('a pending upgrade is abandoned on time even with no statistics at all', () => {
    const s = downOnce()
    const found = whenLevel(s, 15_000, 200, 0)!
    // The working feed stopped reporting: only the timer runs.
    expect(autoExpire(found.s, found.at + 24_000, cfg)).toBe(found.s)
    const gaveUp = autoExpire(found.s, found.at + 25_000, cfg, half)
    expect(gaveUp.level).toBe(1)
    expect(gaveUp.pending).toBeNull()
    expect(gaveUp.backoff[0]).toBe(120_000)
  })

  it('joining below the ceiling steps up as soon as the room says yes, without a calm spell', () => {
    let s = startAuto(1, 2, 0, cfg, half, 0)
    expect(s).toMatchObject({ level: 1, ceiling: 0, admitting: true })
    // The room says wait: it stays, and keeps asking.
    s = run(s, 0, 20, false, cfg, half, false)
    expect(s.level).toBe(1)
    expect(autoWantsUp(s, 20_000, cfg)).toBe(true)
    s = autoStep(s, { strained: false, roomForUp: true }, 21_000, cfg, half)
    expect(s.level).toBe(0)
    expect(s.pending).toMatchObject({ to: 0, up: true })
    expect(s.admitting).toBe(false)
  })

  it('trouble while joining ends the quick admission', () => {
    let s = startAuto(1, 2, 0, cfg, half, 0)
    s = autoStep(s, { strained: true }, 9000, cfg, half)
    expect(s.admitting).toBe(false)
    s = autoStep(s, { strained: false, roomForUp: true }, 10_000, cfg, half)
    expect(s.level).toBe(1) // now only after a calm spell
  })

  it('a guest at Data saver can still graduate to HD after a calm spell, with the room\'s yes', () => {
    let s = startAuto(1, 2, 0, cfg, half, 0)
    s = { ...s, admitting: false } // guests don't take the quick path
    s = run(s, 0, 100, false, cfg, half, true)
    expect(s.level).toBe(0)
  })
})

describe('shedding one step when the room asks', () => {
  it('goes one level down at once, never below the floor or mid-switch', () => {
    const s = startAuto(0, 2, 0, cfg, () => 0)
    const shed = autoShed(s, 1000, cfg, () => 0)
    expect(shed.level).toBe(1)
    // Mid-switch (the lighter feed still connecting): nothing more.
    expect(autoShed(shed, 1500, cfg, () => 0)).toBe(shed)
    const floor = startAuto(2, 2, 0, cfg, () => 0)
    expect(autoShed(floor, 1000, cfg, () => 0)).toBe(floor)
  })
})
