'use client'

/**
 * Picture changes' players from the pool (fork, lib/video-pool): a further
 * player of a cut as components/editorial/spare-video, and the earlier cut's own
 * element. React has the place they're in; the elements outlive it, as
 * #405's WorkspaceVideo does for the later cut.
 */
import * as React from 'react'
import Hls from 'hls.js'
import { sharing } from '@/lib/film-loader'
import type { FilmPieces } from '@/lib/film-pieces'
import { hlsStartConfig } from '@/lib/hls-bandwidth'
import { attach, park } from '@/lib/kept-stream'
import { borrow, giveBack, type Kind } from '@/lib/video-pool'

export const KeptSpare = React.forwardRef<HTMLVideoElement, { src: string; level: number; silent?: boolean; pieces: FilmPieces; onReady: () => void; onClick: () => void }>(function KeptSpare(
  { src, level, silent = false, pieces, onReady, onClick },
  ref,
) {
  const place = React.useRef<HTMLDivElement>(null)
  const own = React.useRef<HTMLVideoElement | null>(null)
  const hls = React.useRef<Hls | null>(null)
  const latest = React.useRef({ level, onReady })
  React.useEffect(() => {
    latest.current = { level, onReady }
    const h = hls.current
    if (h && level >= 0 && h.levels?.length > level && h.loadLevel !== level) h.loadLevel = level
  })
  const kind = silent ? 'silent' : 'spare'
  React.useLayoutEffect(() => {
    const v = borrow(kind)
    v.muted = true
    v.dataset.spare = ''
    v.className = 'absolute inset-0 h-full w-full cursor-pointer object-contain'
    v.style.zIndex = '-1'
    place.current?.appendChild(v)
    own.current = v
    // Given back where its stream is parked, below, which comes after this.
    return () => {
      own.current = null
      v.remove()
    }
  }, [kind])
  React.useImperativeHandle(ref, () => own.current!, [])
  const begun = level >= 0
  const used = React.useRef(false)
  React.useEffect(() => {
    const v = own.current
    if (!v || !begun || !Hls.isSupported()) return
    used.current = true
    const h = new Hls({ enableWorker: true, lowLatencyMode: false, ...hlsStartConfig(), fLoader: sharing(pieces, silent ? () => (v.dataset.silent = '1') : null), maxBufferLength: 6, maxMaxBufferLength: 8, backBufferLength: 6 })
    hls.current = h
    h.on(Hls.Events.MANIFEST_PARSED, () => {
      const l = latest.current.level
      h.loadLevel = Math.min(l >= 0 ? l : h.levels.length - 1, h.levels.length - 1)
    })
    const ready = () => latest.current.onReady()
    v.addEventListener('loadeddata', ready)
    h.on(Hls.Events.MANIFEST_LOADING, () => delete v.dataset.silent)
    h.loadSource(src)
    const off = attach(h, v)
    return () => {
      v.removeEventListener('loadeddata', ready)
      delete v.dataset.silent
      hls.current = null
      off()
      const kept = park(h, v)
      // Off the page, or only its film changed.
      if (own.current !== v) giveBack(kind, v, kept)
    }
  }, [src, silent, begun, pieces, kind])
  // One that never had a film (left before it came) goes back as it is.
  React.useEffect(() => {
    const v = own.current
    return () => {
      if (v && !used.current) giveBack(kind, v, true)
    }
  }, [kind])
  return <div ref={place} className="contents" onClick={onClick} />
})

/** The pane's own element, in `videoRef` before the player's hook looks for it. */
export function KeptPicture({ kind, videoRef, className, onClick }: { kind: Kind; videoRef: React.RefObject<HTMLVideoElement | null>; className: string; onClick: () => void }) {
  const place = React.useRef<HTMLDivElement>(null)
  React.useLayoutEffect(() => {
    const v = borrow(kind)
    v.className = className
    place.current?.appendChild(v)
    videoRef.current = v
    return () => {
      videoRef.current = null
      v.remove()
    }
  }, [kind, videoRef, className])
  return <div ref={place} className="contents" onClick={onClick} />
}

/** For `useVideoPlayer`: how a kept element is given its film, and let go. */
const streamOf = (kind: Kind) => ({
  attach,
  release: (hls: Hls, v: HTMLVideoElement, gone: boolean) => {
    const kept = park(hls, v)
    if (gone) giveBack(kind, v, kept)
  },
})
export const KEPT = { earlier: streamOf('earlier'), carried: streamOf('carried') }
