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
    expect(video.play).toHaveBeenCalledTimes(1)
    expect(video.requestVideoFrameCallback).not.toHaveBeenCalled()
  }finally{controller.abort()}
  expect(done).toHaveBeenCalledWith(false)
})

const fence = vi.hoisted(() => vi.fn(() => null))
vi.mock('../shot-fence', () => ({sealShot: fence}))

it.each(['single', 'queue'])('keeps the stream intact and plays through the last audio frame for a %s audition', kind => {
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
      kind === 'single' ? 'audition' : {signal: controller.signal, done})
    video.dispatchEvent(new Event('seeked'))
    expect(video.play).toHaveBeenCalledOnce()
    expect(fence).not.toHaveBeenCalled()
    video.currentTime = 1.96
    vi.advanceTimersByTime(50)
    expect(video.paused).toBe(false)
    video.currentTime = 2
    vi.advanceTimersByTime(30)
    expect(video.paused).toBe(true)
    if (kind === 'queue') expect(done).toHaveBeenCalledWith(true)
    else expect(video.currentTime).toBeCloseTo(2 - 1/48, 6)
  } finally {
    controller.abort()
    vi.useRealTimers()
  }
})
