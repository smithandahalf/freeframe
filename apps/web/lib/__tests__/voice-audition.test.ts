import { expect, it, vi } from 'vitest'
import { playSection } from '../play-section'

it('plays a voice sample at the requested audio time without waiting for a new picture',()=>{
  const video=document.createElement('video')
  video.requestVideoFrameCallback=vi.fn(()=>1)
  video.play=vi.fn(async()=>{})
  video.pause=vi.fn()
  const controller=new AbortController()
  const done=vi.fn()
  try{
    playSection(video,t=>{video.currentTime=t},1,2,24,{signal:controller.signal,done})
    video.dispatchEvent(new Event('seeked'))
    expect(video.currentTime).toBe(1)
    expect(video.play).toHaveBeenCalledTimes(1)
    expect(video.requestVideoFrameCallback).not.toHaveBeenCalled()
  }finally{controller.abort()}
  expect(done).toHaveBeenCalledWith(false)
})

const fence = vi.hoisted(() => vi.fn(() => null))
vi.mock('../shot-fence', () => ({sealShot: fence}))

it.each(['single', 'queue', 'last'])('keeps the stream intact and plays through the last audio frame for a %s audition', kind => {
  vi.useFakeTimers()
  const video = document.createElement('video')
  let paused = true
  Object.defineProperty(video, 'paused', { get: () => paused })
  video.play = vi.fn(async () => { paused = false })
  video.pause = vi.fn(() => { paused = true; video.dispatchEvent(new Event('pause')) })
  const controller = new AbortController()
  const done = vi.fn()
  fence.mockClear()
  try {
    playSection(video, t => { video.currentTime = t }, 1, 2, 24,
      kind === 'single' ? 'audition' : {signal: controller.signal, done, last: kind === 'last'})
    video.dispatchEvent(new Event('seeked'))
    expect(video.play).toHaveBeenCalledOnce()
    expect(fence).not.toHaveBeenCalled()
    video.currentTime = 1.96
    vi.advanceTimersByTime(50)
    expect(video.paused).toBe(false)
    video.currentTime = 2
    vi.advanceTimersByTime(30)
    expect(video.paused).toBe(true)
    if (kind !== 'single') expect(done).toHaveBeenCalledWith(true)
    if (kind === 'queue') expect(video.currentTime).toBe(2)
    else expect(video.currentTime).toBeCloseTo(2 - 1/48, 6)
  } finally {
    controller.abort()
    vi.useRealTimers()
  }
})

it.each(['end of film', 'decoder reset', 'manual pause', 'double speed'])('settles a voice queue once on %s', async reason => {
  vi.useFakeTimers()
  const video = document.createElement('video')
  const done = vi.fn()
  const controller = new AbortController()
  let paused = true
  Object.defineProperties(video, {
    paused: { get: () => paused },
    ended: { get: () => paused && reason === 'end of film' },
    duration: { value: reason === 'end of film' ? 1.9 : 10 },
  })
  video.play = vi.fn(async () => { paused = false })
  video.pause = vi.fn(() => { paused = true; video.dispatchEvent(new Event('pause')) })
  try {
    playSection(video, t => { video.currentTime = t }, 1, 2, 24, {signal: controller.signal, done})
    video.dispatchEvent(new Event('seeked'))
    if (reason === 'decoder reset') {
      paused = true
      video.dispatchEvent(new Event('emptied'))
    } else if (reason === 'double speed') {
      video.playbackRate = 2
      video.currentTime = 1.98
      vi.advanceTimersByTime(21)
      video.currentTime = 2
      vi.advanceTimersByTime(11)
    } else {
      video.currentTime = reason === 'end of film' ? 1.9 : 1.25
      video.pause()
    }
    await Promise.resolve() // already paused at natural end, completion is queued
    expect(done).toHaveBeenCalledWith(reason === 'end of film' || reason === 'double speed')
    controller.abort()
    vi.advanceTimersByTime(200)
    expect(done).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    controller.abort()
    vi.useRealTimers()
  }
})
