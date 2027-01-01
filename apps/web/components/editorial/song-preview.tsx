'use client'

import * as React from 'react'
import { api } from '@/lib/api'
import { useCuePlay } from './music-strip'
import { loadMusic, musicKey, watchPeaks, matchCheck, type LoadedMusic, type CuePlay } from '@/lib/music-solo'
import type { MusicSlot } from './music-files'

// The file has its own timeline. Never seek the picture or use the cue's
// record in/out, fades or offsets when the editor asks for the whole song.
export class SongPreview extends EventTarget {
  readonly audio = new Audio()
  private request = 0
  // Chrome can advance currentTime while the output buffer drains after
  // pause. The slider and the other version must use the same freeze point.
  private frozen?: number
  get position() { return this.frozen ?? this.audio.currentTime }
  pending = false
  error = ''
  constructor(readonly asset: string, readonly source: string, readonly slot: MusicSlot, readonly file: string, readonly revision?: string | null) {
    super()
    for (const event of ['play', 'pause', 'ended']) this.audio.addEventListener(event, this.notify)
    this.audio.onerror = () => this.fail()
  }
  private notify = () => { this.dispatchEvent(new Event('change')) }
  private fail() {
    this.request++
    this.pending = false
    this.error = 'Could not play this file. Try again or download it.'
    this.notify()
  }
  get playing() { return this.pending || !this.audio.paused }
  seek(at: number) {
    if (this.audio.paused) this.frozen = at
    this.audio.currentTime = at
  }
  pause() {
    this.request++
    this.pending = false
    this.audio.onloadedmetadata = null
    this.frozen = this.position
    this.audio.pause()
    this.notify()
  }
  async toggle(offset = 0, resume = true) {
    if (this.playing) return this.pause()
    const token = ++this.request
    this.pending = true
    this.notify()
    try {
      if (!this.audio.src || this.error) {
        this.error = ''
        const params = new URLSearchParams({ source_name: this.source, slot: this.slot })
        const result = await api.get<{url:string;link:boolean}>(`/assets/${this.asset}/cue-sheet/music-file?${params}`)
        if (this.request !== token) return
        if (result.link) return this.fail()
        this.frozen = undefined
        this.audio.preload = 'auto'
        this.audio.src = result.url
        this.notify()
      }
      if (offset > 0) {
        if (this.audio.readyState < 1) {
          this.audio.onloadedmetadata = () => {
            if (this.request !== token) return
            this.pending = false
            void this.toggle(offset, resume)
          }
          return
        }
        if (!(offset < this.audio.duration)) {
          this.pending = false
          this.error = 'This version ends earlier. Press Play to start at the beginning.'
          this.notify()
          return
        }
        this.seek(offset)
      }
      if (resume) {
        this.frozen = undefined
        await this.audio.play()
      }
      if (this.request !== token) return
      this.pending = false
      this.notify()
    } catch {
      if (this.request === token) this.fail()
    }
  }
}

export function useSongPlaying(song?: SongPreview) {
  return React.useSyncExternalStore(cb => {
    song?.addEventListener('change', cb)
    return () => song?.removeEventListener('change', cb)
  }, () => !!song?.playing, () => false)
}

const stamp = (time: number) => Math.floor(time / 60) + ':' + String(Math.floor(time % 60)).padStart(2, '0')

export function cueOffset(play: CuePlay, music: LoadedMusic, song: SongPreview, id: string) {
  if (!play.placed || play.cue_id !== id || play.source_name !== song.source ||
      play.files?.[song.slot]?.name !== song.file || !matchCheck(play, music).ok) return null
  const starts = play.pieces.filter(piece => piece.in === play.record_in)
  const sec = starts[0]?.sec
  return sec != null && Number.isFinite(sec) && sec >= 0 && sec < music.buffer.duration &&
    starts.every(piece => piece.sec === sec && piece.out > piece.in) ? sec : null
}

export function SongStrip({song, close, compare, cueId}: {
  song: SongPreview; close: () => void; compare?: () => void; cueId: string | null
}) {
  const {data: cue} = useCuePlay(song.asset, cueId)
  const [music, setMusic] = React.useState<LoadedMusic>()
  const offset = React.useMemo(() => cueId && cue && music ? cueOffset(cue, music, song, cueId) : null,
    [cueId, cue, music, song])
  const {audio, asset, source, slot} = song
  const playing = useSongPlaying(song)
  const status = React.useSyncExternalStore(cb => {
    song.addEventListener('change', cb)
    return () => song.removeEventListener('change', cb)
  }, () => song.error || audio.src, () => '')
  const [wave, setWave] = React.useState<string | null>(null)
  const [time, setTime] = React.useState(0)
  const [length, setLength] = React.useState(0)
  React.useEffect(() => {
    const update = () => {
      setLength(Number.isFinite(audio.duration) ? audio.duration : 0)
      setTime(song.position)
    }
    update()
    const events = ['durationchange', 'timeupdate', 'seeked', 'ended', 'pause']
    events.forEach(event => audio.addEventListener(event, update))
    return () => events.forEach(event => audio.removeEventListener(event, update))
  }, [audio, playing, song])
  React.useEffect(() => {
    if (!status || song.error) return
    let active = true
    // Playback streams immediately. Waveform decoding can finish later or
    // fail independently on a file the native player can still play.
    const key = musicKey(asset, source, slot, song.file, song.revision)
    const draw = (peaks: Float32Array) => {
      const bars = []
      for (let i=0; i<800; i++) {
        let peak = 0
        for (let j=Math.floor(i*peaks.length/800); j<(i+1)*peaks.length/800; j++) peak=Math.max(peak,peaks[j])
        const h = Math.max(0.5,Math.round(peak*23))
        bars.push('M'+i+' '+(24-h)+'v'+(2*h))
      }
      setWave(bars.join(''))
    }
    const unsubscribe = watchPeaks(key, draw)
    void loadMusic(key, status).then(decoded => {
      if (!active) return
      setMusic(decoded)
      draw(decoded.peaks)
    }).catch(() => { if (active) setWave('') })
    return () => { active = false; unsubscribe() }
  }, [asset,source,slot,status,song])
  return <div className="space-y-1 text-xs">
    <div className="flex flex-wrap items-center gap-3">
      <strong>{slot==='temp'?'Temp':'Master'} · Full song</strong>
      <span className="min-w-0 flex-1 truncate">{song.file}</span>
      {compare && <button type="button" className="text-accent" title="Switch at the same elapsed time" onClick={compare}>
        Switch to {slot==='temp'?'Master':'Temp'}
      </button>}
      {offset !== null && !song.error ?
        <button type="button" className="text-accent" onClick={()=>{song.seek(offset);if(!playing)void song.toggle()}}>Play from cue · {stamp(offset)}</button>
        : <span className="text-text-muted">Cue start unavailable</span>}
      <span className="tabular-nums">{stamp(time)} / {stamp(length)}</span>
      <button type="button" onClick={()=>void song.toggle()}>{playing?'Pause':'Play'}</button>
      <button type="button" onClick={close}>Close</button>
    </div>
    <div className="relative h-12 overflow-hidden rounded bg-white/5 focus-within:ring-2 focus-within:ring-accent">
      {wave && !song.error && <svg aria-hidden="true" viewBox="0 0 800 48" preserveAspectRatio="none" className="h-full w-full">
        <path d={wave} stroke={slot==='temp'?'#7dd3fc':'#6ee7b7'} />
      </svg>}
      {(!wave||song.error)&&<span role="status" className="absolute inset-0 grid place-items-center">{song.error||(wave===null?'Loading waveform…':'Waveform unavailable')}</span>}
      <div className="absolute inset-y-0 w-px bg-white" style={{left:(length?time/length*100:0)+'%'}}/>
      <input aria-label="Seek in full song" aria-valuetext={stamp(time)} type="range" min={0} max={length} step="any" disabled={!length}
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0" value={time}
        onChange={e=>{song.seek(Number(e.target.value));setTime(song.position)}}/>
    </div>
  </div>
}
