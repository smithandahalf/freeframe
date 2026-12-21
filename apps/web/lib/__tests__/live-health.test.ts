import { describe, expect, it } from 'vitest'
import { describePerson, explainEstimate, extraForUp, nextSteadySince, programHealth, sampleProgram, STATS_FRESH_MS, kbps, roomAllowsUp, roomChecks, routeOf, type RoomChecks } from '../live-health'
import { autoStep, PROGRAM_AUTO, startAuto } from '../live-auto'
import type { PollExtras } from '../live'

const report = (entries: Record<string, unknown>[]) => new Map(entries.map((e) => [String(e.id), e])) as unknown as RTCStatsReport

describe('Room Health', () => {
  it('a direct route to a private address is the home network', () => {
    const r = routeOf(
      report([
        { id: 'T', type: 'transport', selectedCandidatePairId: 'P' },
        { id: 'P', type: 'candidate-pair', localCandidateId: 'L', remoteCandidateId: 'R', currentRoundTripTime: 0.004 },
        { id: 'L', type: 'local-candidate', candidateType: 'host', address: '192.168.1.20' },
        { id: 'R', type: 'remote-candidate', candidateType: 'host', address: '192.168.1.10' },
      ]),
    )
    expect(r).toEqual({ lan: true, relay: false, rtt: 4 })
  })

  it('a relay is not the home network, whatever its address', () => {
    const r = routeOf(
      report([
        { id: 'P', type: 'candidate-pair', nominated: true, state: 'succeeded', localCandidateId: 'L', remoteCandidateId: 'R' },
        { id: 'L', type: 'local-candidate', candidateType: 'relay', address: '10.0.0.2' },
        { id: 'R', type: 'remote-candidate', candidateType: 'host', address: '10.0.0.9' },
      ]),
    )
    expect(r.relay).toBe(true)
    expect(r.lan).toBe(false)
  })

  it('a public address is the internet; no pair says nothing', () => {
    const r = routeOf(
      report([
        { id: 'P', type: 'candidate-pair', nominated: true, state: 'succeeded', localCandidateId: 'L', remoteCandidateId: 'R' },
        { id: 'L', type: 'local-candidate', candidateType: 'srflx', address: '8.8.8.8' },
        { id: 'R', type: 'remote-candidate', candidateType: 'srflx', address: '1.1.1.1' },
      ]),
    )
    expect(r.lan).toBe(false)
    expect(routeOf(report([]))).toEqual({ lan: null, relay: null, rtt: null })
  })

  it('rates from counters, with nothing for a first reading or a reset', () => {
    expect(kbps(250_000, 0, 2)).toBe(1000)
    expect(kbps(10, undefined, 1)).toBeNull()
    expect(kbps(10, 50, 1)).toBeNull()
  })

  it('what a step up costs', () => {
    expect(extraForUp(1)).toBe(4400)
    expect(extraForUp(2)).toBe(900)
    expect(extraForUp(0)).toBe(0)
  })

  it('describes a person', () => {
    const base = { id: 'x', name: 'X', guest: false, cam: 'off' as const, watch: 'live' as const }
    expect(describePerson({ ...base, health: { level: 1, down: 1600, loss: 2, lan: false } })).toBe('Data saver · 1.6 Mbps in · 2.0% lost · internet')
    expect(describePerson(base)).toBe('no numbers yet')
  })
})

describe('the room check before stepping up (Room Health)', () => {
  const answered = { room: { upload_kbps: 0, budget_kbps: 20_000, reserved_kbps: 0, remote: 0, reporting: 0 } } as unknown as PollExtras
  const older = { publisher: undefined } as PollExtras

  it('no answer yet, a late answer and a failed poll are not an older server', () => {
    expect(roomChecks('unknown', undefined)).toBe('unknown')
    expect(roomChecks('unknown', null)).toBe('unknown')
    expect(roomAllowsUp('unknown', false)).toBe(false)
    // Even a stale go-ahead can't apply before the server's known.
    expect(roomAllowsUp('unknown', true)).toBe(false)
  })

  it('an answer without the room is an older server; with it, the room decides', () => {
    expect(roomChecks('unknown', older)).toBe('legacy')
    expect(roomAllowsUp('legacy', false)).toBe(true)
    expect(roomChecks('unknown', answered)).toBe('yes')
    expect(roomAllowsUp('yes', false)).toBe(false)
    expect(roomAllowsUp('yes', true)).toBe(true)
  })

  it('once the room has answered, a failed or odd poll later never opens the gate', () => {
    expect(roomChecks('yes', undefined)).toBe('yes')
    expect(roomChecks('yes', older)).toBe('yes')
  })

  it('two people joining together, their first polls late then failing: both hold the starting quality', () => {
    const t0 = 1_000_000
    const people = [startAuto(1, 2, t0, PROGRAM_AUTO, () => 0, 0), startAuto(1, 2, t0, PROGRAM_AUTO, () => 0.99, 0)]
    let checks: RoomChecks[] = ['unknown', 'unknown']
    const polls: (PollExtras | undefined)[] = [undefined, undefined]
    let s = people
    // Five minutes of calm, every second; nobody's poll ever answers.
    for (let t = t0; t <= t0 + 300_000; t += 1000) {
      checks = checks.map((c, i) => roomChecks(c, polls[i]))
      s = s.map((p, i) => autoStep(p, { strained: false, roomForUp: roomAllowsUp(checks[i], false) }, t, PROGRAM_AUTO))
    }
    expect(s.map((p) => p.level)).toEqual([1, 1])
    // The polls answer: the room says yes to one, wait to the other.
    checks = checks.map((c) => roomChecks(c, answered))
    const t1 = t0 + 301_000
    s = s.map((p, i) => autoStep(p, { strained: false, roomForUp: roomAllowsUp(checks[i], i === 0) }, t1, PROGRAM_AUTO))
    expect(s.map((p) => p.level)).toEqual([0, 1])
  })

  it('on a server known to be older, Auto comes up on its own as before', () => {
    const t0 = 1_000_000
    let p = startAuto(1, 2, t0, PROGRAM_AUTO, () => 0, 0)
    const checks = roomChecks('unknown', older)
    for (let t = t0; t <= t0 + 10_000; t += 1000) p = autoStep(p, { strained: false, roomForUp: roomAllowsUp(checks, false) }, t, PROGRAM_AUTO)
    expect(p.level).toBe(0)
  })
})

describe('why the room plans with the upload it does', () => {
  const base = { upload_kbps: 0, budget_kbps: 20_000, remote: 0, reporting: 0 }
  const est = (why: string, manual = false) => ({ why, start_kbps: 20_000, max_kbps: 35_000, manual }) as never
  it('says it plainly for each case', () => {
    expect(explainEstimate({ ...base, estimate: est('start') })).toMatch(/Starting at 20 Mbps.*up to 35 Mbps/)
    expect(explainEstimate({ ...base, budget_kbps: 22_000, estimate: est('probing') })).toMatch(/Allowing up to 22 Mbps.*kept only if/)
    expect(explainEstimate({ ...base, budget_kbps: 24_500, estimate: est('learned') })).toMatch(/24.5 Mbps/)
    expect(explainEstimate({ ...base, budget_kbps: 15_000, estimate: est('congested') })).toMatch(/Lowered to 15 Mbps/)
    expect(explainEstimate({ ...base, budget_kbps: 28_000, estimate: est('manual', true) })).toMatch(/Fixed by a host at 28 Mbps/)
    // Two live rooms on one home upload: said so.
    expect(explainEstimate({ ...base, rooms: 2, estimate: est('start') })).toMatch(/Shared by 2 live rooms\./)
    // An older server: just the figure.
    expect(explainEstimate(base)).toBe('Planning with 20 Mbps of upload.')
  })
})

describe("the program's health is measured whatever the quality", () => {
  const st = (o: Partial<{ lossPct: number; videoBufferMs: number; freezes: number; fps: number }> = {}) => ({
    lossPct: 0,
    videoBufferMs: 200,
    freezes: 0,
    fps: 24,
    ...o,
  })

  it('reports loss, strain and steady time from fresh stats (HD picked by hand, or Auto alike)', () => {
    const s = sampleProgram(st({ lossPct: 4.26 }), 0, 10_000)
    expect(s.strained).toBe(true)
    expect(programHealth(s, 1_000, 12_000)).toEqual({ loss: 4.3, strained: true, steady_s: 11 })
  })

  it('new freezes strain it; a count from another feed does not', () => {
    expect(sampleProgram(st({ freezes: 3 }), 1, 0).strained).toBe(true)
    expect(sampleProgram(st({ freezes: 0 }), 5, 0).strained).toBe(false)
    expect(sampleProgram(st({ freezes: 2 }), null, 0).clean).toBe(true)
  })

  it('stats gone quiet, or none since a switch, report nothing but unsteady', () => {
    const s = sampleProgram(st({ lossPct: 6 }), 0, 0)
    expect(programHealth(s, 0, STATS_FRESH_MS + 1)).toEqual({ steady_s: 0 })
    expect(programHealth(null, null, 5)).toEqual({ steady_s: 0 })
  })
})

describe('steady playback time is continuous playback only', () => {
  const ok = (at: number, freezes = 0) => ({ at, loss: 0, strained: false, clean: true, freezes })

  it("two healthy samples 31 s apart aren't 31 s of steady playback", () => {
    const first = ok(1_000)
    const since = nextSteadySince(null, null, first)
    const later = ok(32_000)
    const after = nextSteadySince(first, since, later)
    expect(after).toBe(32_000)
    expect(programHealth(later, after, 32_000).steady_s).toBe(0)
  })

  it('carries on through consecutive samples, and stops at a bad one', () => {
    let prev = ok(0)
    let since = nextSteadySince(null, null, prev)
    for (let t = 1_000; t <= 20_000; t += 1_000) {
      const s = ok(t)
      since = nextSteadySince(prev, since, s)
      prev = s
    }
    expect(programHealth(prev, since, 20_000).steady_s).toBe(20)
    expect(nextSteadySince(prev, since, { ...ok(21_000), clean: false })).toBeNull()
  })

  it('a reconnect at the same quality (counters start over) starts the run again', () => {
    const before = ok(10_000, 4)
    expect(nextSteadySince(before, 0, ok(11_000, 0))).toBe(11_000)
  })
})
