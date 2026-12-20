import { describe, expect, it, vi } from 'vitest'
import { GUEST_RENEW, Renewer, type RenewResult } from '../live-renew'

function rig(answers: (RenewResult | 'network' | 'timeout')[]) {
  let t = 0
  const timers: { at: number; ms: number; fn: () => void; live: boolean }[] = []
  const applied: unknown[] = []
  const revoked = vi.fn()
  const requests: string[] = []
  const r = new Renewer({
    request: async (token) => {
      requests.push(token)
      const a = answers.shift() ?? { status: 500 }
      if (a === 'network') throw new TypeError('Failed to fetch')
      if (a === 'timeout') throw new DOMException('timeout', 'AbortError')
      return a
    },
    token: () => 'tok',
    apply: (f) => applied.push(f),
    revoked,
    schedule: (fn, ms) => {
      const timer = { at: t + ms, ms, fn, live: true }
      timers.push(timer)
      return () => (timer.live = false)
    },
    now: () => t,
    random: () => 0.5,
  })
  const flush = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve()
  }
  /** Moves the clock on, running timers that come due. */
  const advance = async (ms: number) => {
    const end = t + ms
    for (;;) {
      const next = timers.filter((x) => x.live && x.at <= end).sort((a, b) => a.at - b.at)[0]
      if (!next) break
      t = next.at
      next.live = false
      next.fn()
      await flush()
    }
    t = end
  }
  return { r, applied, revoked, requests, flush, advance, timers }
}

describe('guest renewal', () => {
  it('a failed scheduled renewal is retried with growing waits until it works', async () => {
    const g = rig(['network', 'timeout', { status: 502 }, { status: 200, fresh: { token: 'new' } }])
    g.r.renew('scheduled')
    await g.flush()
    expect(g.requests).toHaveLength(1)
    expect(g.r.owed).toBe(true)
    await g.advance(5_000) // 5 s (x1 random 0.5 = 1.0)
    expect(g.requests).toHaveLength(2)
    await g.advance(10_000) // then 10 s
    expect(g.requests).toHaveLength(3)
    await g.advance(20_000) // then 20 s
    expect(g.requests).toHaveLength(4)
    expect(g.applied).toEqual([{ token: 'new' }])
    expect(g.r.owed).toBe(false)
    expect(g.revoked).not.toHaveBeenCalled()
  })

  it('the wait stops growing at a minute', async () => {
    const g = rig(Array(12).fill('network'))
    g.r.renew()
    await g.flush()
    for (let i = 0; i < 8; i++) await g.advance(120_000)
    const waits = g.timers.map((x) => x.ms)
    expect(waits.slice(0, 4)).toEqual([5_000, 10_000, 20_000, 40_000])
    expect(Math.max(...waits)).toBe(GUEST_RENEW.cap) // random 0.5: exactly the cap
    expect(g.requests.length).toBeGreaterThanOrEqual(8)
  })

  it('waking or coming back online tries an owed renewal at once', async () => {
    const g = rig(['network', { status: 200, fresh: { token: 'n' } }])
    g.r.renew()
    await g.flush()
    g.r.renew('wake')
    await g.flush()
    expect(g.requests).toHaveLength(2)
    expect(g.applied).toHaveLength(1)
    // Nothing owed: waking does nothing.
    g.r.renew('wake')
    await g.flush()
    expect(g.requests).toHaveLength(2)
  })

  it('links turned off end the visit at once, with no retry', async () => {
    const g = rig([{ status: 403 }])
    g.r.renew()
    await g.flush()
    expect(g.revoked).toHaveBeenCalledTimes(1)
    expect(g.r.owed).toBe(false)
  })

  it('a refused connection asks at most every 30 s, unless a retry is owed', async () => {
    const g = rig([{ status: 200, fresh: {} }, { status: 200, fresh: {} }])
    g.r.renew('refused')
    await g.flush()
    g.r.renew('refused')
    await g.flush()
    expect(g.requests).toHaveLength(1)
    await g.advance(30_000)
    g.r.renew('refused')
    await g.flush()
    expect(g.requests).toHaveLength(2)
  })

  it('stops when the page goes', async () => {
    const g = rig(['network', { status: 200, fresh: {} }])
    g.r.renew()
    await g.flush()
    g.r.stop()
    await g.advance(120_000)
    expect(g.requests).toHaveLength(1)
  })
})
