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
  const [cfg, setCfg] = React.useState<{ clip: string; engine: string; start: number; hole: number | null } | null>(null)
  React.useEffect(() => {
    const t = setTimeout(() => {
      const q = new URLSearchParams(window.location.search)
      setCfg({ clip: q.get('clip') ?? 'rate-clips/r25', engine: q.get('engine') ?? 'hlsjs', start: Number(q.get('start') ?? '0'),
        hole: q.get('hole') === null ? null : Number(q.get('hole')) })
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
