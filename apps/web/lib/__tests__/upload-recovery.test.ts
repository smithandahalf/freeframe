/**
 * Recovery coordination (fork): wake, network, focus and visibility events
 * arriving together make one recovery, never two at once; parts waiting out
 * a retry wake early, once.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { autoResumeDelayMs, createRecoveryCoordinator, onBackoffWake, wakeBackoffs } from '@/lib/upload-recovery'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('one recovery for events that arrive together', () => {
  it('folds a burst into one run, with every reason', async () => {
    const run = vi.fn()
    const c = createRecoveryCoordinator(run, 750)
    c.request('wake')
    c.request('online')
    c.request('visible')
    c.request('focus')
    await vi.advanceTimersByTimeAsync(800)
    expect(run).toHaveBeenCalledTimes(1)
    expect([...run.mock.calls[0][0]].sort()).toEqual(['focus', 'online', 'visible', 'wake'])
  })

  it('never runs twice at once: events during a run make exactly one more run after it', async () => {
    let finish = () => {}
    const run = vi.fn((_reasons: ReadonlySet<string>) => new Promise<void>((r) => (finish = r)))
    const c = createRecoveryCoordinator(run, 100)
    c.request('wake')
    await vi.advanceTimersByTimeAsync(150)
    expect(run).toHaveBeenCalledTimes(1)
    expect(c.running).toBe(true)
    c.request('online')
    c.request('focus')
    await vi.advanceTimersByTimeAsync(1000)
    expect(run).toHaveBeenCalledTimes(1) // still the first
    finish()
    await vi.advanceTimersByTimeAsync(150)
    expect(run).toHaveBeenCalledTimes(2)
    expect([...run.mock.calls[1][0]].sort()).toEqual(['focus', 'online'])
  })

  it('a failed run is not an upload error, and the next event tries again', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const run = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue(undefined)
    const c = createRecoveryCoordinator(run, 10)
    c.request('wake')
    await vi.advanceTimersByTimeAsync(20)
    c.request('online')
    await vi.advanceTimersByTimeAsync(20)
    expect(run).toHaveBeenCalledTimes(2)
    err.mockRestore()
  })
})

describe('parts waiting out a retry', () => {
  it('wake early, each once', () => {
    const a = vi.fn()
    const b = vi.fn()
    onBackoffWake(a)
    const offB = onBackoffWake(b)
    offB()
    expect(wakeBackoffs()).toBe(1)
    expect(a).toHaveBeenCalledTimes(1)
    expect(b).not.toHaveBeenCalled()
    expect(wakeBackoffs()).toBe(0)
  })
})

describe('trying again with nothing to prompt it', () => {
  it('backs off to every five minutes', () => {
    expect([0, 1, 2, 3, 4, 9].map(autoResumeDelayMs)).toEqual([15_000, 30_000, 60_000, 120_000, 300_000, 300_000])
  })
})
