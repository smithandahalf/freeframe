import { describe, expect, it } from 'vitest'
import { failureFor, LiveError, nextStreams, OffAirError, retryDelay, setupDeadline, type LiveStream, type StreamsState } from '../live'

const s = (path: string): LiveStream => ({ path, kind: 'cam', user_id: null, name: path })

describe('live room reliability (fork)', () => {
  const st = (...paths: string[]): StreamsState => ({ streams: paths.map(s), misses: {} })
  const paths = (x: StreamsState) => x.streams.map((y) => y.path)

  it('keeps the streams when the server could not list them', () => {
    const a = st('a', 'b')
    expect(nextStreams(a, [], false)).toBe(a)
  })

  it('drops a stream only after two good polls without it', () => {
    let cur = st('prog', 'cam')
    cur = nextStreams(cur, [s('prog')], true)
    expect(paths(cur)).toEqual(['prog', 'cam'])
    cur = nextStreams(cur, [s('prog')], true)
    expect(paths(cur)).toEqual(['prog'])
  })

  it('forgets a miss when the stream comes back', () => {
    let cur = st('cam')
    cur = nextStreams(cur, [], true)
    cur = nextStreams(cur, [s('cam')], true)
    cur = nextStreams(cur, [], true)
    expect(paths(cur)).toEqual(['cam'])
  })

  it('counts a poll once however often React runs the update (Strict Mode)', () => {
    const before = st('prog', 'cam')
    const once = nextStreams(before, [s('prog')], true)
    const again = nextStreams(before, [s('prog')], true)
    expect(paths(once)).toEqual(['prog', 'cam'])
    expect(again).toEqual(once)
    expect(before.misses).toEqual({})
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
