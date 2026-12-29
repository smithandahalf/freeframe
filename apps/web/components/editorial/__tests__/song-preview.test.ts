import {afterEach, expect, it, vi} from 'vitest'
import {SongPreview, cueOffset} from '../song-preview'

const get = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', () => ({api: {get}}))
class AudioStub extends EventTarget {
  src = ''
  paused = true
  currentTime = 0
  play = vi.fn(async () => { this.paused = false })
  pause() { this.paused = true }
}
afterEach(() => {
  get.mockReset()
  vi.unstubAllGlobals()
})

it('never starts an old Temp request after switching to Master', async () => {
  vi.stubGlobal('Audio', AudioStub)
  const pending = Promise.withResolvers<{url: string; link: boolean}>()
  get.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({url: 'master.wav', link: false})
  const temp = new SongPreview('a','song','temp','temp.wav')
  const master = new SongPreview('a','song','master','master.wav')
  const first = temp.toggle()
  temp.pause()
  await master.toggle()
  pending.resolve({url: 'temp.wav', link: false})
  await first
  expect(temp.audio.play).not.toHaveBeenCalled()
  expect(master.playing).toBe(true)
  master.seek(4)
  await master.toggle()
  expect(master.playing).toBe(false)
  await master.toggle()
  expect(master.audio.currentTime).toBe(4)
  expect(get).toHaveBeenCalledTimes(2)
})

it('keeps paused comparisons silent and stops when the new file is too short',async()=>{
  vi.stubGlobal('Audio',class extends AudioStub { readyState=1; duration=8 })
  get.mockResolvedValue({url:'song.wav',link:false})
  const song=new SongPreview('a','song','master','song.wav')
  await song.toggle(4,false)
  expect(song.audio.currentTime).toBe(4)
  expect(song.playing).toBe(false)
  await song.toggle(8,true)
  expect(song.error).toContain('ends earlier')
  expect(song.audio.play).not.toHaveBeenCalled()
})

it('uses only an unambiguous AAF in point for the same file and cue',()=>{
  vi.stubGlobal('Audio',AudioStub)
  const song=new SongPreview('a','song','temp','temp.wav')
  const music={buffer:{duration:20} as AudioBuffer,peaks:new Float32Array(),bwfStart:null}
  const piece={in:86400,out:86424,sec:4,fade_in:6,fade_out:0,curve:[],gain:1}
  const cue={cue_id:'id',source_name:'song',files:{temp:{name:'temp.wav'}},record_in:86400,record_out:86424,
    placed:true,source:{length:20,tc:null},fps:23.976,pieces:[piece]}
  expect(cueOffset(cue,music,song,'id')).toBe(4)
  expect(cueOffset(cue,music,song,'other')).toBeNull()
  expect(cueOffset({...cue,placed:false},music,song,'id')).toBeNull()
  expect(cueOffset({...cue,pieces:[{...piece,sec:null}]},music,song,'id')).toBeNull()
  expect(cueOffset({...cue,pieces:[piece,{...piece,sec:5}]},music,song,'id')).toBeNull()
})

it('holds the comparison point while the paused audio device drains',async()=>{
  vi.stubGlobal('Audio',AudioStub)
  get.mockResolvedValue({url:'track.wav',link:false})
  const song=new SongPreview('a','song','temp','track.wav')
  await song.toggle()
  song.audio.currentTime=3
  song.pause()
  song.audio.currentTime=3.115
  expect(song.position).toBe(3)
  song.seek(5)
  expect(song.position).toBe(5)
})
