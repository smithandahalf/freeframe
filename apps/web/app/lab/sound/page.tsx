'use client'

/**
 * Preview only: sound against picture (fork, docs/stream-sound.md), in the
 * browser it's opened in. Test clips with a click on a numbered frame every
 * half second or so, as our streams are now and with the corrected header:
 * played, sought, looped, switched in quality over and over, and to the end.
 */
import * as React from 'react'
import Hls from 'hls.js'
import { notFound } from 'next/navigation'
import { withBasePath } from '@/lib/base-path'

const RATE: Record<string, number> = { 24: 24, 23976: 24000 / 1001, 25: 25, 2997: 30000 / 1001, 5994: 60000 / 1001 }
interface How { mode?: 'next' | 'current' | 'load' | 'seek' | 'loop'; n?: number; gap?: number; until?: number; at?: number; file?: string; own?: boolean }
interface Take { clicks: number[]; clock: [number, number][]; length: number; errors: string[] }

const PLAN: [string, string, How][] = []
for (const r of ['24', '23976', '25', '2997', '5994'])
  for (const w of ['now', 'edit']) {
    PLAN.push([`${r}-${w}`, 'played', { until: 7 }])
    PLAN.push([`${r}-${w}`, '40 switches, next', { mode: 'next', n: 40, gap: 700, until: 34 }])
  }
for (const w of ['now', 'edit']) {
  PLAN.push([`24-${w}`, 'to the end', { at: 55 }])
  PLAN.push([`24-${w}`, '40 switches, at once', { mode: 'current', n: 40, gap: 700, until: 34 }])
  PLAN.push([`24-${w}`, '30 switches, adaptive', { mode: 'load', n: 30, gap: 700, until: 26 }])
  PLAN.push([`24-${w}`, 'sought 14 times', { mode: 'seek', n: 14, gap: 1500, until: 1 }])
  PLAN.push([`24-${w}`, 'looped 5 times', { mode: 'loop', n: 5, gap: 10, until: 1 }])
  PLAN.push([`24-${w}`, "Safari's own player", { own: true, until: 7 }])
}
for (const w of ['now', 'fixed']) {
  PLAN.push(['24', `download ${w}`, { file: `dl-${w}.mp4`, until: 7 }])
  PLAN.push(['24', `download ${w}, to the end`, { file: `dl-${w}.mp4`, at: 55 }])
}

const TAP = `registerProcessor('tap',class extends AudioWorkletProcessor{constructor(){super();this.last=-9}process(i){const c=i[0][0];if(c)for(let n=0;n<c.length;n++)if(Math.abs(c[n])>.2){const t=currentTime+n/sampleRate;if(t-this.last>.06)this.port.postMessage(t);this.last=t}return true}})`
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const once = (v: HTMLVideoElement, e: string) =>
  Promise.race([new Promise((r) => v.addEventListener(e, r, { once: true })), sleep(15000).then(() => Promise.reject(new Error(`no ${e}`)))])
const mid = (a: number[]) => [...a].sort((x, y) => x - y)[a.length >> 1]

async function take(ctx: AudioContext, place: HTMLElement, clip: string, how: How): Promise<Take> {
  const v = document.createElement('video')
  v.playsInline = true
  v.className = 'h-16'
  place.replaceChildren(v)
  const src = ctx.createMediaElementSource(v)
  const tap = new AudioWorkletNode(ctx, 'tap')
  // Through the tap, as WebKit doesn't run one that leads nowhere; its own
  // output is silence, so the sound itself goes beside it.
  src.connect(tap)
  tap.connect(ctx.destination)
  src.connect(ctx.destination)
  const out: Take = { clicks: [], clock: [], length: 0, errors: [] }
  tap.port.onmessage = (e: MessageEvent<number>) => out.clicks.push(e.data)
  const beat = setInterval(() => {
    if (!v.paused && !v.seeking) out.clock.push([ctx.currentTime, v.currentTime])
  }, 10)
  const base = withBasePath('/lab/sound')
  let hls: Hls | null = null
  try {
    const url = `${base}/${how.file ?? `${clip}/master.m3u8`}`
    const ready = once(v, 'canplay')
    if (how.file || how.own) v.src = url
    else {
      hls = new Hls({ enableWorker: false, startLevel: 0 })
      hls.on(Hls.Events.ERROR, (_e, d) => out.errors.push(d.details))
      hls.loadSource(url)
      hls.attachMedia(v)
    }
    await ready
    if (hls) hls.loadLevel = 0
    await sleep(400)
    if (how.at != null) {
      const there = once(v, 'seeked')
      v.currentTime = how.at
      await there
      await sleep(300)
    }
    await v.play()
    const until = async (t: number) => {
      const end = performance.now() + 60000
      while (!v.ended && v.currentTime < t && performance.now() < end) await sleep(5)
    }
    for (let k = 0; k < (how.n ?? 0) && !v.ended; k++) {
      await sleep(how.gap ?? 0)
      const level = (k + 1) % 2
      if (how.mode === 'next' && hls) hls.nextLevel = level
      else if (how.mode === 'current' && hls) hls.currentLevel = level
      else if (how.mode === 'load' && hls) hls.loadLevel = level
      else if (how.mode === 'seek') v.currentTime = 2 + ((k * 7.313) % 50)
      else if (how.mode === 'loop') {
        await until(8)
        v.currentTime = 4
      }
    }
    await until(how.until ?? Infinity)
    await sleep(700)
    out.length = v.duration
  } catch (e) {
    out.errors.push(String(e))
  } finally {
    clearInterval(beat)
    v.pause()
    hls?.destroy()
    v.removeAttribute('src')
    v.load()
    src.disconnect()
    tap.disconnect()
  }
  return out
}

function said(rate: number, t: Take): string {
  const step = Math.floor(Math.round(rate) / 2) / rate
  const at = t.clicks
    .map((x) => {
      const near = t.clock.filter((k) => Math.abs(k[0] - x) < 0.12).map((k) => k[1] - k[0])
      return near.length > 3 ? x + mid(near) : NaN
    })
    .filter(Number.isFinite)
  const off = at.filter((x) => x > 0.1 && x < t.length - 0.1).map((x) => (x - Math.round(x / step) * step) * 1000)
  if (!off.length) return `nothing heard (${t.clicks.length} clicks, ${t.clock.length} clock readings, length ${t.length}) ${t.errors.slice(0, 2).join(' ')}`
  let steps = 0
  let c = off[0]
  off.forEach((x, i) => {
    if (i + 2 < off.length && Math.abs(x - c) > 9 && Math.abs(off[i + 1] - c) > 9) {
      steps++
      c = x
    }
  })
  const f = (x: number) => x.toFixed(1)
  const last = at.filter((x) => x > t.length - 0.1).map((x) => f((x - t.length) * 1000))
  return `sound ${f(mid(off.slice(0, 4)))} ms after its frame at first, ${f(mid(off.slice(-6)))} at the end; ${f(Math.min(...off))} to ${f(Math.max(...off))}; ${steps} jumps; ${off.length} clicks; first 5 ms ${at[0] < 0.1 ? `heard at ${f(at[0] * 1000)}` : 'not heard'}; last 5 ms ${last.length ? `heard at ${last.join()}` : 'not heard'}${t.errors.length ? `; ${t.errors.slice(0, 2).join(' ')}` : ''}`
}

export default function SoundLab() {
  if (process.env.NEXT_PUBLIC_PLAYBACK_DIAGNOSTICS !== '1') notFound()
  return <Lab />
}

function Lab() {
  const place = React.useRef<HTMLDivElement>(null)
  const [log, setLog] = React.useState<string[]>([])
  const [busy, setBusy] = React.useState(false)
  const run = async () => {
    setBusy(true)
    setLog([navigator.userAgent])
    const ctx = new AudioContext({ sampleRate: 48000 })
    await ctx.resume()
    await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([TAP], { type: 'text/javascript' })))
    setLog((l) => [...l, `sound ${ctx.state}, ${ctx.sampleRate} Hz`])
    const only = new URLSearchParams(window.location.search).get('only')
    for (const [clip, name, how] of PLAN.filter((p) => !only || `${p[0]}, ${p[1]}`.includes(only))) {
      const t = await take(ctx, place.current!, clip, how)
      setLog((l) => [...l, `${clip}, ${name}: ${said(RATE[clip.split('-')[0]], t)}`])
      // Nothing from the very first: the test itself isn't hearing. Not a quarter of an hour of that.
      if (clip === PLAN[0][0] && name === PLAN[0][1] && !t.clicks.length) {
        setLog((l) => [...l, 'STOPPED: the test can\'t hear the sound here'])
        break
      }
    }
    await ctx.close()
    setLog((l) => [...l, 'DONE'])
    setBusy(false)
  }
  return (
    <div className="mx-auto max-w-5xl p-6 text-sm">
      <h1 className="text-lg font-semibold">Sound against picture</h1>
      <p className="mt-1 text-text-secondary">Test clips only. About a quarter of an hour, with quiet clicks. “now” is as streams are today; “edit” and “fixed” are with the corrected header.</p>
      <button type="button" disabled={busy} onClick={run} className="mt-4 rounded-md border border-border px-3 py-1.5 disabled:opacity-50">
        {busy ? `Running ${log.length} of ${PLAN.length}` : 'Run'}
      </button>
      <div ref={place} className="mt-4 h-16" />
      <pre data-log="" className="mt-4 select-text whitespace-pre-wrap text-xs">{log.join('\n')}</pre>
    </div>
  )
}
