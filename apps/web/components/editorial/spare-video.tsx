'use client'

/**
 * A further player of a cut (fork, being tried in the preview): the same
 * stream, silent and under the pane's own picture until lib/twin-relay has it
 * shown. At the quality the pane's own player has, so nothing changes when they
 * swap, and with only a few seconds loaded ahead, so the leader's film comes
 * first on a slow line.
 */
import * as React from 'react'
import Hls, { type FragmentLoaderConstructor, type LoaderCallbacks, type LoaderConfiguration, type LoaderContext } from 'hls.js'
import { hlsStartConfig } from '@/lib/hls-bandwidth'
import { withoutSound } from '@/lib/without-sound'

/** Loads a film's segments without their sound, and says so once it has. */
function soundless(told: () => void): FragmentLoaderConstructor {
  const sound = new Set<number>()
  const Base = Hls.DefaultConfig.loader
  return class extends Base {
    load(context: LoaderContext, config: LoaderConfiguration, callbacks: LoaderCallbacks<LoaderContext>) {
      super.load(context, config, {
        ...callbacks,
        onSuccess: (response, stats, c, details) => {
          if (response.data instanceof ArrayBuffer && withoutSound(response.data, sound)) told()
          callbacks.onSuccess(response, stats, c, details)
        },
      })
    }
  } as unknown as FragmentLoaderConstructor
}

export const SpareVideo = React.forwardRef<HTMLVideoElement, { src: string; level: number; silent?: boolean; onReady: () => void; onClick: () => void }>(function SpareVideo(
  { src, level, silent = false, onReady, onClick },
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
  React.useEffect(() => {
    const v = own.current
    if (!v || !Hls.isSupported()) return
    const h = new Hls({ enableWorker: true, lowLatencyMode: false, ...hlsStartConfig(), ...(silent ? { fLoader: soundless(() => (v.dataset.silent = '1')) } : {}), maxBufferLength: 6, maxMaxBufferLength: 8, backBufferLength: 6 })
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
  }, [src, silent])
  // Under the pane's own until it's its turn; in the page all the same, as a
  // hidden player isn't drawn.
  return <video ref={own} muted playsInline onClick={onClick} data-spare="" className="absolute inset-0 h-full w-full cursor-pointer object-contain" style={{ zIndex: -1 }} />
})
