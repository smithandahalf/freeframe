'use client'

/**
 * Keep a video's place in the universal playhead (fork; see lib/playhead).
 * Once the video's ready it goes to the remembered frame, paused, unless
 * something has already put it somewhere (a link, a click). From then on
 * its place is remembered: on pause and seek, about once a second while
 * playing, and on leaving the page. Loading never overwrites a remembered
 * place: nothing is written until the restore has had its chance.
 */
import * as React from 'react'
import { flushPlayhead, rememberedSeconds, writePlayhead } from '@/lib/playhead'

export function usePlayheadMemory(
  videoRef: React.RefObject<HTMLVideoElement | null>,
  key: string | null,
  fps: number,
  src: string | null,
  /** False: don't restore (an explicit position is coming); still remembers. */
  restore = true,
) {
  const restoreRef = React.useRef(restore)
  React.useEffect(() => {
    restoreRef.current = restore
  })
  React.useEffect(() => {
    const v = videoRef.current
    if (!v || !key || !src || !(fps > 0)) return
    let ready = false
    let lastWrite = 0
    const start = () => {
      if (ready) return
      ready = true
      const t = rememberedSeconds(key)
      // Already put somewhere (a deep link, a row clicked while loading): that wins.
      if (restoreRef.current && t !== null && v.currentTime < 0.001 && v.paused) {
        const d = Number.isFinite(v.duration) ? v.duration : t
        v.currentTime = Math.min(t, Math.max(0, d - 0.001))
      }
    }
    const save = (persist: boolean) => {
      if (!ready) return
      writePlayhead(key, v.currentTime, fps, persist)
    }
    const onSeeked = () => save(true)
    const onPause = () => save(true)
    const onTime = () => {
      if (v.paused) return
      const now = performance.now()
      if (now - lastWrite < 1000) return
      lastWrite = now
      save(false)
    }
    const onHide = () => {
      save(false)
      flushPlayhead(key)
    }
    if (v.readyState >= 1) start()
    v.addEventListener('loadedmetadata', start)
    v.addEventListener('seeked', onSeeked)
    v.addEventListener('pause', onPause)
    v.addEventListener('timeupdate', onTime)
    window.addEventListener('pagehide', onHide)
    return () => {
      onHide()
      v.removeEventListener('loadedmetadata', start)
      v.removeEventListener('seeked', onSeeked)
      v.removeEventListener('pause', onPause)
      v.removeEventListener('timeupdate', onTime)
      window.removeEventListener('pagehide', onHide)
    }
  }, [videoRef, key, fps, src])
}
