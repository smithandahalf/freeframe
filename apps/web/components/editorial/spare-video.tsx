'use client'

/**
 * A further player of a cut (fork): the same
 * stream, silent and under the pane's own picture until lib/twin-relay has it
 * shown. At the quality the pane's own player has, so nothing changes when they
 * swap, and with only a few seconds loaded ahead, so the leader's film comes
 * first on a slow line.
 */
import * as React from 'react'
import Hls from 'hls.js'
import { sharing } from '@/lib/film-loader'
import type { FilmPieces } from '@/lib/film-pieces'
import { hlsStartConfig } from '@/lib/hls-bandwidth'

export const SpareVideo = React.forwardRef<HTMLVideoElement, { src: string; level: number; silent?: boolean; pieces: FilmPieces; onReady: () => void; onClick: () => void }>(function SpareVideo(
  { src, level, silent = false, pieces, onReady, onClick },
  ref,
) {
  const own = React.useRef<HTMLVideoElement | null>(null)
  const hls = React.useRef<Hls | null>(null)
  const latest = React.useRef({ level, onReady })
  React.useEffect(() => {
    latest.current = { level, onReady }
    const h = hls.current
    if (h && level >= 0 && h.levels?.length > level && h.loadLevel !== level) h.loadLevel = level
  })
  React.useImperativeHandle(ref, () => own.current!, [])
  // Not before the pane's own has its film: that comes first, and is shared (`pieces`).
  const begun = level >= 0
  React.useEffect(() => {
    const v = own.current
    if (!v || !begun || !Hls.isSupported()) return
    const h = new Hls({ enableWorker: true, lowLatencyMode: false, ...hlsStartConfig(), fLoader: sharing(pieces, silent ? () => (v.dataset.silent = '1') : null), maxBufferLength: 6, maxMaxBufferLength: 8, backBufferLength: 6 })
    hls.current = h
    h.on(Hls.Events.MANIFEST_PARSED, () => {
      const l = latest.current.level
      h.loadLevel = Math.min(l >= 0 ? l : h.levels.length - 1, h.levels.length - 1)
    })
    const ready = () => latest.current.onReady()
    v.muted = true
    v.addEventListener('loadeddata', ready)
    h.on(Hls.Events.MANIFEST_LOADING, () => delete v.dataset.silent)
    h.loadSource(src)
    h.attachMedia(v)
    return () => {
      v.removeEventListener('loadeddata', ready)
      delete v.dataset.silent
      hls.current = null
      h.destroy()
    }
  }, [src, silent, begun, pieces])
  // Under the pane's own until it's its turn; in the page all the same, as a
  // hidden player isn't drawn.
  return <video ref={own} muted playsInline onClick={onClick} data-spare="" className="absolute inset-0 h-full w-full cursor-pointer object-contain" style={{ zIndex: -1 }} />
})
