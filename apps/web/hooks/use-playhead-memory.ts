'use client'

/**
 * Keep a video's place in the universal playhead (fork; see lib/playhead).
 * Once the video's ready it goes to the remembered frame, paused, unless
 * something has already put it somewhere (a link, a click). From then on
 * its place is remembered: on pause and seek, about once a second while
 * playing, and on leaving the page. Loading never overwrites a remembered
 * place: nothing is written until the restore has had its chance.
 *
 * Leaving saves the place while the stream is still on the player: in the
 * layout phase, before the player's own effects are undone. Once the stream
 * is detached the video's time is gone, and in Safari's engine (the Mac app)
 * it can read 0 on a video that still says it's playing: saved, that put the
 * next tool at the head of the film. As a second hold on it, the time last
 * seen is followed too (requestVideoFrameCallback and timeupdate, a variable,
 * no React).
 *
 * A restore counts once the video is there. Safari can drop the first seek
 * and start at 0 instead: then it's asked again, once, and the remembered
 * place isn't overwritten by a start nobody chose.
 */
import * as React from 'react'
import { diagPlace } from '@/lib/playback-diagnostics'
import { flushPlayhead, rememberedSeconds, writePlayhead } from '@/lib/playhead'
import { canFollowFrames, cancelFrame, requestFrame } from '@/lib/video-frames'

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
  // Saves the place as it's left, with the stream still there. Set below.
  const leave = React.useRef<(() => void) | null>(null)
  React.useLayoutEffect(
    () => () => {
      leave.current?.()
      leave.current = null
    },
    [key, fps, src],
  )
  React.useEffect(() => {
    const v = videoRef.current
    if (!v || !key || !src || !(fps > 0)) return
    let ready = false
    let lastWrite = 0
    // The time last seen on screen, kept through the stream being torn down.
    let last = 0
    let frameCb = 0
    let restoring: number | null = null
    let again = false
    // Our own seeks whose `seeking` hasn't been heard yet.
    let mine = 0
    const put = (t: number) => {
      mine++
      v.currentTime = t
    }
    const watch = () => {
      if (!canFollowFrames(v)) return
      frameCb = requestFrame(v, (_n, meta) => {
        // Safari can report it on another clock than the video's.
        if (ready) last = Math.abs(meta.mediaTime - v.currentTime) < 0.25 ? meta.mediaTime : v.currentTime
        if (!v.paused) watch()
      })
    }
    const start = () => {
      if (ready) return
      ready = true
      const t = rememberedSeconds(key)
      diagPlace('arrived', v, t ?? 0, null)
      // Already put somewhere (a deep link, a row clicked while loading): that wins.
      if (restoreRef.current && t !== null && v.currentTime < 0.001 && v.paused) {
        const d = Number.isFinite(v.duration) ? v.duration : t
        restoring = d > 0.001 ? Math.min(t, d - 0.001) : t
        put(restoring)
        last = restoring
        return
      }
      last = v.currentTime
    }
    // Restoring, and the video says it's done: is it there? At 0 with no one
    // having asked for 0 (that's heard as `seeking`), the seek was dropped.
    const dropped = () => {
      if (restoring === null) return false
      const lost = v.currentTime < 0.05 && restoring > 0.1
      if (lost && !again) {
        again = true
        put(restoring)
        return true
      }
      if (lost) return true
      restoring = null
      return false
    }
    const onSeeking = () => {
      if (mine > 0) {
        mine--
        return
      }
      // Someone's gone elsewhere, the head included: that's the place now.
      if (restoring !== null && Math.abs(v.currentTime - restoring) > 0.05) restoring = null
    }
    const onCanPlay = () => {
      if (!v.seeking) dropped()
    }
    const save = (persist: boolean) => {
      if (!ready || dropped()) return
      last = v.currentTime
      diagPlace('saved', v, last, rememberedSeconds(key))
      writePlayhead(key, last, fps, persist)
    }
    const onSeeked = () => save(true)
    const onPause = () => save(true)
    const onPlay = () => watch()
    const onTime = () => {
      if (v.paused || !ready) return
      if (restoring !== null && dropped()) return
      // Frames reported are finer than this, but Safari can stop reporting them.
      if (Math.abs(last - v.currentTime) > 0.1) last = v.currentTime
      const now = performance.now()
      if (now - lastWrite < 1000) return
      lastWrite = now
      writePlayhead(key, v.currentTime, fps, false)
    }
    const onHide = () => {
      if (!ready) return
      // Playing: its own time is the latest. Not if it has lost its place.
      const own = v.readyState >= 1 && !v.paused && !v.seeking && restoring === null ? v.currentTime : last
      const t = own < 0.05 && last > 0.5 ? last : own
      diagPlace('left', v, t, rememberedSeconds(key))
      writePlayhead(key, t, fps, false)
      flushPlayhead(key)
    }
    if (v.readyState >= 1) start()
    v.addEventListener('loadedmetadata', start)
    v.addEventListener('seeking', onSeeking)
    v.addEventListener('canplay', onCanPlay)
    v.addEventListener('seeked', onSeeked)
    v.addEventListener('pause', onPause)
    v.addEventListener('play', onPlay)
    v.addEventListener('timeupdate', onTime)
    window.addEventListener('pagehide', onHide)
    // Once, by the layout phase; from here only if that didn't come.
    let left = false
    const onLeave = () => {
      if (left) return
      left = true
      onHide()
    }
    leave.current = onLeave
    return () => {
      onLeave()
      if (frameCb) cancelFrame(v, frameCb)
      v.removeEventListener('play', onPlay)
      v.removeEventListener('loadedmetadata', start)
      v.removeEventListener('seeking', onSeeking)
      v.removeEventListener('canplay', onCanPlay)
      v.removeEventListener('seeked', onSeeked)
      v.removeEventListener('pause', onPause)
      v.removeEventListener('timeupdate', onTime)
      window.removeEventListener('pagehide', onHide)
    }
  }, [videoRef, key, fps, src])
}
