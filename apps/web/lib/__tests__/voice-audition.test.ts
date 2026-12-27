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
