import { describe, expect, it } from 'vitest'
import { failureFor, LiveError, OffAirError, retryDelay, setupDeadline, steadyStreams, type LiveStream } from '../live'

const s = (path: string): LiveStream => ({ path, kind: 'cam', user_id: null, name: path })

describe('live room reliability (fork)', () => {
  it('keeps the streams when the server could not list them', () => {
    const misses = new Map<string, number>()
    expect(steadyStreams([s('a'), s('b')], [], false, misses).map((x) => x.path)).toEqual(['a', 'b'])
  })

  it('drops a stream only after two good polls without it', () => {
    const misses = new Map<string, number>()
    let cur = [s('prog'), s('cam')]
    cur = steadyStreams(cur, [s('prog')], true, misses)
    expect(cur.map((x) => x.path)).toEqual(['prog', 'cam'])
    cur = steadyStreams(cur, [s('prog')], true, misses)
    expect(cur.map((x) => x.path)).toEqual(['prog'])
  })

  it('forgets a miss when the stream comes back', () => {
    const misses = new Map<string, number>()
    let cur = [s('cam')]
    cur = steadyStreams(cur, [], true, misses)
    cur = steadyStreams(cur, [s('cam')], true, misses)
    cur = steadyStreams(cur, [], true, misses)
    expect(cur.map((x) => x.path)).toEqual(['cam'])
  })

  it('waits longer each time, up to a cap, spread at random', () => {
    const mid = () => 0.5
    expect(retryDelay(0, { random: mid })).toBe(1000)
    expect(retryDelay(3, { random: mid })).toBe(8000)
    expect(retryDelay(20, { random: mid })).toBe(30000)
    expect(retryDelay(0, { random: () => 0 })).toBe(700)
    expect(retryDelay(0, { random: () => 1 })).toBe(1300)
  })

  it('gives an on-demand copy of the program time to start its encoder', () => {
    expect(setupDeadline('/live-media/p/x/program-lite')).toBeGreaterThan(15000)
    expect(setupDeadline('/live-media/p/x/program')).toBeLessThan(15000)
  })

  it('tells apart off air, refused, blocked and a server that is down', () => {
    expect(failureFor(404, null)).toBeInstanceOf(OffAirError)
    expect((failureFor(401, null) as LiveError).kind).toBe('auth')
    expect((failureFor(403, 'challenge') as LiveError).kind).toBe('auth')
    expect((failureFor(429, 'block') as LiveError).kind).toBe('blocked')
    expect((failureFor(502, null) as LiveError).kind).toBe('server')
  })
})
