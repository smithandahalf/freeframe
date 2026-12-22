'use client'

/**
 * Keep a video's place in the universal playhead (fork; see lib/playhead).
 * Once the video's ready it goes to the remembered frame, paused, unless
 * something has already put it somewhere (a link, a click). From then on
 * its place is remembered: on pause and seek, about once a second while
 * playing, and on leaving the page. Loading never overwrites a remembered
 * place: nothing is written until the restore has had its chance.
 *
 * Leaving while it plays keeps the frame it was on, not the last
 * once-a-second note: the frame shown is followed (requestVideoFrameCallback,
 * a variable, no React), because by the time the page's effects are undone
 * the stream may already be detached and the video's own time gone.
 */
import { displayedTime, trackDisplayedFrame } from '@/lib/displayed-frame'
import * as React from 'react'
import { canFollowFrames, cancelFrame, requestFrame } from '@/lib/video-frames'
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
    // The time last seen on screen, kept through the stream being torn down.
    let last = 0
    let frameCb = 0
    const watch = () => {
      if (!canFollowFrames(v)) return
      frameCb = requestFrame(v, (_n, meta) => {
        if (ready) last = meta.mediaTime
        if (!v.paused) watch()
      })
    }
    const start = () => {
      if (ready) return
      ready = true
      const t = rememberedSeconds(key)
      // Already put somewhere (a deep link, a row clicked while loading): that wins.
      if (restoreRef.current && t !== null && v.currentTime < 0.001 && v.paused) {
        const d = Number.isFinite(v.duration) ? v.duration : t
        v.currentTime = Math.min(t, Math.max(0, d - 0.001))
      }
      last = v.currentTime
    }
    const save = (persist: boolean) => {
      if (!ready) return
      // Paused: the frame on screen (lib/displayed-frame), which a pause can
      // leave a frame away from the element's time.
      last = v.paused && !v.seeking ? displayedTime(v, fps) : v.currentTime
      writePlayhead(key, last, fps, persist)
    }
    const onSeeked = () => save(true)
    const onPause = () => save(true)
    const onPlay = () => watch()
    const onTime = () => {
      if (v.paused || !ready) return
      // Safari's own player can stop reporting frames; its time still moves.
      last = v.currentTime
      const now = performance.now()
      if (now - lastWrite < 1000) return
      lastWrite = now
      writePlayhead(key, v.currentTime, fps, false)
    }
    const onHide = () => {
      if (!ready) return
      // Still attached and playing: its own time is the latest; else the last seen.
      const t = v.readyState >= 1 && !v.paused ? v.currentTime : last
      writePlayhead(key, t, fps, false)
      flushPlayhead(key)
    }
    // One more frame presented just after the pause: that's the place now.
    const untrack = trackDisplayedFrame(v, () => {
      if (v.paused && !v.seeking) save(true)
    })
    if (v.readyState >= 1) start()
    v.addEventListener('loadedmetadata', start)
    v.addEventListener('seeked', onSeeked)
    v.addEventListener('pause', onPause)
    v.addEventListener('play', onPlay)
    v.addEventListener('timeupdate', onTime)
    window.addEventListener('pagehide', onHide)
    return () => {
      onHide()
      untrack()
      if (frameCb) cancelFrame(v, frameCb)
      v.removeEventListener('play', onPlay)
      v.removeEventListener('loadedmetadata', start)
      v.removeEventListener('seeked', onSeeked)
      v.removeEventListener('pause', onPause)
      v.removeEventListener('timeupdate', onTime)
      window.removeEventListener('pagehide', onHide)
    }
  }, [videoRef, key, fps, src])
}
