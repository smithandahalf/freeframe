'use client'

/**
 * Hearing a cue's music on its own (fork): its temp or master file, played
 * piece by piece where the cut plays it, with the cut's fades and volume
 * (Avid's clip gain and keyframed volume) or without, in step with the
 * picture. Also its waveform, and a check that the file is the music the
 * AAF used.
 */
import * as React from 'react'
import { musicBytes } from './music-wave'

export type PlayPiece = {
  in: number
  out: number
  /** Seconds into the music file at the piece's first frame. */
  sec: number | null
  fade_in: number
  fade_out: number
  gain: number
  /** Avid's keyframed volume: [frames into the piece, ratio]. */
  curve: [number, number][]
  track?: string
}

export type CuePlay = {
  cue_id: string
  source_name: string
  record_in: number
  record_out: number
  fps: number
  pieces: PlayPiece[]
  /** Whether the import knew where in the music each piece starts. */
  placed: boolean
  /** What the AAF says about the music: length in seconds, start timecode. */
  source: { length: number | null; tc: [number, number] | null }
  files: { temp?: { name: string; at?: string | null }; master?: { name: string; at?: string | null } }
}

/** What you hear: the cut's own sound, the music on its own as cut, or the
 *  music with no fades or volume changes. */
export type Hear = 'cut' | 'music' | 'raw'
export const HEAR_LABEL: Record<Hear, string> = { cut: 'Cut sound', music: 'Music', raw: 'Music, no fades' }
const HEARS: Hear[] = ['cut', 'music', 'raw']
export const nextHear = (h: Hear): Hear => HEARS[(HEARS.indexOf(h) + 1) % HEARS.length]

const HEAR_KEY = 'ff:cue-hear'
const HEAR_EVENT = 'ff:cue-hear'
function readHear(): Hear {
  try {
    const v = localStorage.getItem(HEAR_KEY)
    return v === 'music' || v === 'raw' ? v : 'cut'
  } catch {
    return 'cut'
  }
}

/** What you hear, remembered in this browser from cue to cue. */
export function useHear(): [Hear, (h: Hear) => void] {
  const hear = React.useSyncExternalStore(
    (cb) => {
      window.addEventListener(HEAR_EVENT, cb)
      return () => window.removeEventListener(HEAR_EVENT, cb)
    },
    readHear,
    () => 'cut' as Hear,
  )
  const set = React.useCallback((h: Hear) => {
    try {
      localStorage.setItem(HEAR_KEY, h)
    } catch {
      // not remembered
    }
    window.dispatchEvent(new Event(HEAR_EVENT))
  }, [])
  return [hear, set]
}

/** Avid's keyframed volume at `f` frames into a piece: straight lines
 *  between points, held before the first and after the last. */
export function curveAt(curve: [number, number][], f: number): number {
  if (!curve.length) return 1
  if (f <= curve[0][0]) return curve[0][1]
  for (let i = 1; i < curve.length; i++) {
    const [t1, v1] = curve[i]
    if (f <= t1) {
      const [t0, v0] = curve[i - 1]
      return t1 === t0 ? v1 : v0 + ((v1 - v0) * (f - t0)) / (t1 - t0)
    }
  }
  return curve[curve.length - 1][1]
}

/** The level `f` frames into a piece, as heard: the cut's gain, volume
 *  and fades, or 1 with none. */
export function levelAt(p: PlayPiece, f: number, hear: Hear): number {
  if (hear === 'raw') return 1
  let g = (p.gain || 1) * curveAt(p.curve ?? [], f)
  const len = p.out - p.in
  if (p.fade_in > 0 && f < p.fade_in) g *= Math.max(0, f / p.fade_in)
  if (p.fade_out > 0 && f > len - p.fade_out) g *= Math.max(0, (len - f) / p.fade_out)
  return Math.max(0, g)
}

// ── the file ────────────────────────────────────────────────────────────────

export type LoadedMusic = {
  buffer: AudioBuffer
  /** The loudest sample in each 1/PEAKS_PER_SEC of a second, 0–1. */
  peaks: Float32Array
  /** A broadcast WAV's start timecode, in seconds since midnight. */
  bwfStart: number | null
}
export const PEAKS_PER_SEC = 200

let ctx: AudioContext | null = null
export function audioContext(): AudioContext {
  if (!ctx) ctx = new AudioContext()
  if (ctx.state === 'suspended') void ctx.resume().catch(() => {})
  return ctx
}

/** A broadcast WAV's start time (bext TimeReference over the sample rate). */
export function bwfStartOf(ab: ArrayBuffer): number | null {
  try {
    const v = new DataView(ab)
    const tag = (o: number) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3))
    if (ab.byteLength < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null
    let rate = 0
    let ref: number | null = null
    let o = 12
    while (o + 8 <= ab.byteLength) {
      const id = tag(o)
      const size = v.getUint32(o + 4, true)
      if (id === 'fmt ') rate = v.getUint32(o + 12, true)
      if (id === 'bext' && size >= 346) ref = v.getUint32(o + 8 + 338, true) + v.getUint32(o + 8 + 342, true) * 2 ** 32
      if (id === 'data') break
      o += 8 + size + (size % 2)
    }
    return ref !== null && rate > 0 ? ref / rate : null
  } catch {
    return null
  }
}

function peaksOf(buffer: AudioBuffer): Float32Array {
  const per = Math.max(1, Math.floor(buffer.sampleRate / PEAKS_PER_SEC))
  const n = Math.ceil(buffer.length / per)
  const out = new Float32Array(n)
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const d = buffer.getChannelData(c)
    for (let i = 0; i < n; i++) {
      let m = out[i]
      const end = Math.min(d.length, (i + 1) * per)
      for (let j = i * per; j < end; j += 4) {
        const a = Math.abs(d[j])
        if (a > m) m = a
      }
      out[i] = m
    }
  }
  return out
}

export function musicKey(asset: string, source: string, slot: string, file: string, revision?: string | null) {
  return JSON.stringify([asset, source, slot, file, revision])
}

const previews = new Map<string, Set<(peaks: Float32Array) => void>>()
export function watchPeaks(key: string, listener: (peaks: Float32Array) => void) {
  const listeners = previews.get(key) ?? new Set()
  previews.set(key, listeners)
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (!listeners.size) previews.delete(key)
  }
}

const loaded = new Map<string, Promise<LoadedMusic>>()

/** The file, decoded once per key (a source's temp or master). */
export function loadMusic(key: string, url: string): Promise<LoadedMusic> {
  let p = loaded.get(key)
  if (!p) {
    p = (async () => {
      const res = await fetch(url)
      if (!res.ok) throw new Error(`Couldn't fetch the file (${res.status})`)
      const ab = await musicBytes(res, PEAKS_PER_SEC, peaks => {
        if (loaded.get(key) === p) previews.get(key)?.forEach(listener => listener(peaks))
      })
      const bwfStart = bwfStartOf(ab)
      const buffer = await audioContext().decodeAudioData(ab)
      return { buffer, peaks: peaksOf(buffer), bwfStart }
    })()
    // Tracker selections also use this cache. Bound retained decoded audio.
    p.catch(() => { if (loaded.get(key) === p) loaded.delete(key) })
    if (loaded.size >= 3) {
      const oldest = loaded.keys().next()
      if (!oldest.done) loaded.delete(oldest.value)
    }
    loaded.set(key, p)
  }
  return p
}

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`
function tcOf(sec: number, fps: number): string {
  const f = Math.round(sec * fps)
  const r = Math.max(1, Math.round(fps))
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(Math.floor(f / (3600 * r)) % 24)}:${p(Math.floor(f / (60 * r)) % 60)}:${p(Math.floor(f / r) % 60)}:${p(f % r)}`
}

/** Is this file the music the AAF used? Its length, its start timecode (a
 *  broadcast WAV's), and whether every piece the cut plays is in it. */
export function matchCheck(play: CuePlay, music: LoadedMusic): { ok: boolean; lines: string[] } {
  const lines: string[] = []
  const dur = music.buffer.duration
  const fps = play.fps || 24
  const len = play.source.length
  if (len && Math.abs(dur - len) > 0.5) {
    lines.push(`This file is ${mmss(dur)}, the AAF's source is ${mmss(len)}: it may be a different mix or edit, so the music may play at the wrong place.`)
  }
  const tc = play.source.tc
  if (music.bwfStart !== null && tc && tc[0] > 0) {
    const aaf = tc[0] / (tc[1] || fps)
    if (Math.abs(music.bwfStart - aaf) > 0.5) {
      lines.push(`Its start timecode (${tcOf(music.bwfStart, tc[1] || fps)}) isn't the AAF's (${tcOf(aaf, tc[1] || fps)}).`)
    }
  }
  const last = Math.max(0, ...play.pieces.filter((p) => p.sec !== null).map((p) => p.sec! + (p.out - p.in) / fps))
  if (last > dur + 0.1) lines.push(`The cut plays up to ${mmss(last)} into the music, past the end of this file (${mmss(dur)}).`)
  if (lines.length) return { ok: false, lines }
  const checked = [len ? 'length' : '', music.bwfStart !== null && tc && tc[0] > 0 ? 'timecode' : ''].filter(Boolean)
  return { ok: true, lines: [`Matches the AAF's source${checked.length ? ` (${checked.join(' and ')})` : ''}.`] }
}

// ── playing it in step ──────────────────────────────────────────────────────

/** What drives the music: the quick look's video, or a clock of its own
 *  for the cue sheet's row preview. */
export interface Clock extends EventTarget {
  currentTime: number
  paused: boolean
  playbackRate: number
}

/**
 * Plays the cue's pieces from `clock`'s time, each where the cut plays it
 * (`secOf`: a record frame's time on the clock), at its level as heard.
 * Stopped and started again on any jump; checked for drift as it plays.
 */
export function useCueAudio({
  clock,
  music,
  play,
  hear,
  muted,
  secOf,
}: {
  clock: Clock | null
  music: LoadedMusic | null
  play: CuePlay | null
  hear: Hear
  muted: boolean
  secOf: (rec: number) => number
}) {
  const secOfRef = React.useRef(secOf)
  React.useEffect(() => {
    secOfRef.current = secOf
  })
  const master = React.useRef<GainNode | null>(null)
  React.useEffect(() => {
    if (master.current) master.current.gain.value = muted ? 0 : 1
  }, [muted])
  React.useEffect(() => {
    if (!clock || !music || !play || hear === 'cut') return
    const ac = audioContext()
    const out = ac.createGain()
    out.gain.value = muted ? 0 : 1
    out.connect(ac.destination)
    master.current = out
    const fps = play.fps || 24
    let nodes: AudioBufferSourceNode[] = []
    let t0 = 0 // the clock's time when started
    let a0 = 0 // the audio context's time then
    let rate = 1
    const stop = () => {
      for (const n of nodes) {
        try {
          n.stop()
        } catch {
          // not started yet
        }
        n.disconnect()
      }
      nodes = []
    }
    const start = () => {
      stop()
      const at = clock.currentTime
      rate = clock.playbackRate || 1
      if (rate <= 0) return
      const now = ac.currentTime + 0.02
      t0 = at
      a0 = now
      for (const p of play.pieces) {
        if (p.sec === null) continue
        const pa = secOfRef.current(p.in)
        const pb = secOfRef.current(p.out)
        if (pb <= at) continue
        const from = Math.max(at, pa)
        const file = p.sec + (from - pa)
        const dur = pb - from
        if (file >= music.buffer.duration || dur <= 0) continue
        const src = ac.createBufferSource()
        src.buffer = music.buffer
        src.playbackRate.value = rate
        const g = ac.createGain()
        // The level frame by frame from here to the piece's end.
        const f0 = (from - pa) * fps
        const n = Math.max(2, Math.ceil(dur * fps) + 1)
        const curve = new Float32Array(n)
        for (let i = 0; i < n; i++) curve[i] = levelAt(p, Math.min(p.out - p.in, f0 + (i * dur * fps) / (n - 1)), hear)
        const when = now + (from - at) / rate
        g.gain.setValueAtTime(curve[0], when)
        g.gain.setValueCurveAtTime(curve, when, dur / rate)
        src.connect(g).connect(out)
        src.start(when, file, dur)
        nodes.push(src)
      }
    }
    const onPlay = () => start()
    const onStop = () => stop()
    const onSeeked = () => {
      if (!clock.paused) start()
    }
    const onRate = () => {
      if (!clock.paused) start()
    }
    clock.addEventListener('playing', onPlay)
    clock.addEventListener('play', onPlay)
    clock.addEventListener('pause', onStop)
    clock.addEventListener('seeking', onStop)
    clock.addEventListener('waiting', onStop)
    clock.addEventListener('seeked', onSeeked)
    clock.addEventListener('ratechange', onRate)
    if (!clock.paused) start()
    // Drift: the picture and the music apart by more than about two frames.
    const drift = window.setInterval(() => {
      if (clock.paused || !nodes.length) return
      const heard = t0 + (ac.currentTime - a0) * rate
      if (Math.abs(heard - clock.currentTime) > 0.08) start()
    }, 500)
    return () => {
      window.clearInterval(drift)
      clock.removeEventListener('playing', onPlay)
      clock.removeEventListener('play', onPlay)
      clock.removeEventListener('pause', onStop)
      clock.removeEventListener('seeking', onStop)
      clock.removeEventListener('waiting', onStop)
      clock.removeEventListener('seeked', onSeeked)
      clock.removeEventListener('ratechange', onRate)
      stop()
      out.disconnect()
      master.current = null
    }
    // `muted` is applied by its own effect, without starting again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clock, music, play, hear])
}

/** A clock of its own (fork), for hearing a cue without its picture: the
 *  cue sheet's row preview. Runs from 0 to `length` seconds. */
export class AudioClock extends EventTarget implements Clock {
  playbackRate = 1
  private at = 0
  private since: number | null = null
  private endTimer: number | null = null
  constructor(public length: number) {
    super()
  }
  get paused() {
    return this.since === null
  }
  get currentTime() {
    if (this.since === null) return this.at
    return Math.min(this.length, this.at + (performance.now() - this.since) / 1000)
  }
  set currentTime(t: number) {
    const was = !this.paused
    this.dispatchEvent(new Event('seeking'))
    this.at = Math.max(0, Math.min(this.length, t))
    if (was) this.since = performance.now()
    this.schedule()
    this.dispatchEvent(new Event('seeked'))
  }
  play() {
    if (!this.paused) return
    if (this.at >= this.length - 0.01) this.at = 0
    audioContext()
    this.since = performance.now()
    this.schedule()
    this.dispatchEvent(new Event('play'))
  }
  pause() {
    if (this.paused) return
    this.at = this.currentTime
    this.since = null
    if (this.endTimer !== null) window.clearTimeout(this.endTimer)
    this.dispatchEvent(new Event('pause'))
  }
  private schedule() {
    if (this.endTimer !== null) window.clearTimeout(this.endTimer)
    if (this.paused) return
    this.endTimer = window.setTimeout(() => this.pause(), Math.max(0, (this.length - this.currentTime) * 1000))
  }
}
