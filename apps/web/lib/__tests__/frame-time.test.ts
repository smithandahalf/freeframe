import { describe, expect, it } from 'vitest'
import { frameClock } from '../frame-time'

describe('frameClock', () => {
  it('keeps Chrome’s frame times, which are on the element’s clock', () => {
    const clock = frameClock({ currentTime: 10 } as HTMLVideoElement)
    expect(clock(10.02)).toBeCloseTo(10.02)
    expect(clock(10.06)).toBeCloseTo(10.06)
  })
  it('takes the stream’s start off Safari’s frame times', () => {
    const v = { currentTime: 10 } as HTMLVideoElement
    const clock = frameClock(v)
    expect(clock(11.46)).toBeCloseTo(10)
    expect(clock(11.5)).toBeCloseTo(10.04)
  })
})
