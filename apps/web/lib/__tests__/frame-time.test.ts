import { describe, expect, it } from 'vitest'
import { frameClock } from '../frame-time'

describe('frameClock', () => {
  it('keeps Chrome’s frame times, which are on the element’s clock', () => {
    const clock = frameClock({ currentTime: 10, currentSrc: 'blob:https://x/1' } as HTMLVideoElement)
    expect(clock(10.02)).toBeCloseTo(10.02)
    expect(clock(10.06)).toBeCloseTo(10.06)
  })
  it('takes the stream’s start off Safari’s frame times', () => {
    const v = { currentTime: 10, currentSrc: 'https://x/stream/hls/master.m3u8?token=t' } as HTMLVideoElement
    const clock = frameClock(v)
    expect(clock(11.46)).toBeCloseTo(10)
    expect(clock(11.5)).toBeCloseTo(10.04)
  })
  it('leaves a clip or hls.js stream alone even when the clocks look apart', () => {
    const clock = frameClock({ currentTime: 0, currentSrc: 'https://x/clip.mp4' } as HTMLVideoElement)
    expect(clock(2)).toBe(2)
  })
})
