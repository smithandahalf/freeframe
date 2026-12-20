import { describe, expect, it } from 'vitest'
import { describePerson, extraForUp, kbps, routeOf } from '../live-health'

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
