'use client'

/**
 * A bare video element, for finding out where a wrong picture after a seek
 * comes from (fork, #386 investigation): no player of ours, just hls.js (or
 * Safari's own HLS) on a frame-numbered clip, started at a chosen position.
 * Harness builds only.
 */
import * as React from 'react'
import { notFound } from 'next/navigation'
import Hls from 'hls.js'

export default function SeeksHarness() {
  if (process.env.NEXT_PUBLIC_PLAYER_HARNESS !== '1') notFound()
  return <Harness />
}

function Harness() {
  const ref = React.useRef<HTMLVideoElement>(null)
  const [cfg, setCfg] = React.useState<{ clip: string; engine: string; start: number; hole: number | null; fix: boolean } | null>(null)
  React.useEffect(() => {
    const t = setTimeout(() => {
      const q = new URLSearchParams(window.location.search)
      setCfg({ clip: q.get('clip') ?? 'rate-clips/r25', engine: q.get('engine') ?? 'hlsjs', start: Number(q.get('start') ?? '0'),
        hole: q.get('hole') === null ? null : Number(q.get('hole')), fix: q.get('fix') === '1' })
    }, 0)
    return () => clearTimeout(t)
  }, [])
  React.useEffect(() => {
    const v = ref.current
    if (!v || !cfg) return
    const src = `${window.location.origin}/harness/${cfg.clip}/frames.m3u8`.replace('/harness/frames/frames.m3u8', '/harness/frames.m3u8')
    const w = window as unknown as { __engine?: string; __ready?: boolean }
    let hls: Hls | null = null
    if (cfg.engine === 'native' && v.canPlayType('application/vnd.apple.mpegurl')) {
      w.__engine = 'native'
      v.src = src
      if (cfg.start > 0) v.addEventListener('loadedmetadata', () => { v.currentTime = cfg.start }, { once: true })
    } else {
      w.__engine = 'hlsjs'
      hls = new Hls({ enableWorker: true, ...(cfg.hole !== null ? { maxBufferHole: cfg.hole } : {}), ...(cfg.start > 0 ? { startPosition: cfg.start } : {}) })
      hls.loadSource(src)
      hls.attachMedia(v)
      if (cfg.fix) guardPresentedFrame(v, hls)
    }
    v.addEventListener('loadeddata', () => { w.__ready = true }, { once: true })
    return () => hls?.destroy()
  }, [cfg])
  return (
    <div className="p-6">
      <video ref={ref} data-testid="bare" muted playsInline style={{ width: 384, height: 64, background: '#000' }} />
    </div>
  )
}

/**
 * The candidate fix (fork, #386): after a seek, if the frame presented starts
 * after the element's own time (the browser settled the seek on the next
 * keyframe because the segment holding the time wasn't buffered yet), wait
 * until hls.js has buffered that time, then present it once.
 */
function guardPresentedFrame(v: HTMLVideoElement, hls: Hls) {
  type VF = HTMLVideoElement & { requestVideoFrameCallback?: (cb: (n: number, m: { mediaTime: number }) => void) => number }
  const vf = v as VF
  let pending: number | null = null
  const covered = (t: number) => {
    for (let i = 0; i < v.buffered.length; i++) if (v.buffered.start(i) <= t - 0.001 && t < v.buffered.end(i)) return true
    return false
  }
  const present = () => {
    if (pending === null || !covered(pending)) return
    const t = pending
    pending = null
    ;(window as unknown as { __fixes?: number }).__fixes = ((window as unknown as { __fixes?: number }).__fixes ?? 0) + 1
    // The same frame, 0.1 ms on: WebKit ignores a seek to the time it is at.
    v.currentTime = t + 0.0001
  }
  v.addEventListener('seeked', () => {
    if (!vf.requestVideoFrameCallback) return
    const target = v.currentTime
    vf.requestVideoFrameCallback((_n, meta) => {
      if (meta.mediaTime > target + 0.001 && Math.abs(v.currentTime - target) < 1e-6) {
        pending = target
        present()
      }
    })
  })
  hls.on(Hls.Events.FRAG_BUFFERED, present)
}
