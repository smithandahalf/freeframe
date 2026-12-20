import { describe, expect, it } from 'vitest'
import { bufferCounters, intervalBufferMs } from '../live-stats'

describe('buffer over the last interval', () => {
  it('uses the change since the last reading, not the lifetime average', () => {
    // A long calm start (10 ms average) and then a bad second (500 ms).
    const before = { delay: 0.01 * 10_000, count: 10_000 }
    const now = { delay: before.delay + 0.5 * 50, count: before.count + 50 }
    expect(intervalBufferMs(now, before)).toBeCloseTo(500, 6)
    expect((now.delay / now.count) * 1000).toBeLessThan(15) // what the lifetime figure would say
  })

  it('first reading: the lifetime average', () => {
    expect(intervalBufferMs({ delay: 2, count: 100 }, null)).toBeCloseTo(20, 6)
  })

  it('counters that went back (a new connection): the new lifetime average', () => {
    expect(intervalBufferMs({ delay: 0.3, count: 10 }, { delay: 50, count: 5000 })).toBeCloseTo(30, 6)
  })

  it('nothing emitted in the interval, or no counters: no figure', () => {
    expect(intervalBufferMs({ delay: 5, count: 100 }, { delay: 5, count: 100 })).toBeNull()
    expect(intervalBufferMs(null, { delay: 5, count: 100 })).toBeNull()
    expect(bufferCounters({ jitterBufferDelay: 1 })).toBeNull()
    expect(bufferCounters({ jitterBufferDelay: 1, jitterBufferEmittedCount: 4 })).toEqual({ delay: 1, count: 4 })
  })
})
