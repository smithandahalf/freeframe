'use client'

/** A small picture of the frame under the pointer, above a playbar (fork):
 *  its own quiet copy of the video, loaded the first time you hover. */
import * as React from 'react'
import { useVideoPlayer } from '@/hooks/use-video-player'
import { timecode } from '@/lib/cue-sheet'

export function HoverFrame({ src, time, pct, fps, label }: { src: string | null; time: number | null; pct: number; fps?: number; label?: string }) {
  const [wanted, setWanted] = React.useState(false)
  if (time !== null && !wanted) setWanted(true)
  const player = useVideoPlayer(wanted ? src : null, { detached: true })
  const { videoRef } = player
  // Seek to the newest time asked for, one seek at a time. The listeners
  // live as long as the video (fork): when they came and went with each time
  // asked for, a seek still running as the pointer left lost its "seeked",
  // the next one never started, and the picture stuck on one frame.
  const busy = React.useRef(false)
  const next = React.useRef<number | null>(null)
  const goRef = React.useRef<() => void>(() => {})
  React.useEffect(() => {
    const v = videoRef.current
    if (!v) return
    let guard: ReturnType<typeof setTimeout> | null = null
    const go = () => {
      if (busy.current || next.current === null || v.readyState < 1) return
      busy.current = true
      // Not past the last frame: a seek to the very end shows no picture.
      const end = Number.isFinite(v.duration) && v.duration > 0 ? v.duration - 0.05 : Infinity
      v.currentTime = Math.max(0, Math.min(next.current, end))
      next.current = null
      // A seek that never reports (a stalled segment) doesn't hold the rest up.
      if (guard) clearTimeout(guard)
      guard = setTimeout(done, 1500)
    }
    const done = () => {
      if (guard) clearTimeout(guard)
      guard = null
      busy.current = false
      go()
    }
    goRef.current = go
    v.addEventListener('seeked', done)
    v.addEventListener('loadedmetadata', go)
    return () => {
      if (guard) clearTimeout(guard)
      busy.current = false
      v.removeEventListener('seeked', done)
      v.removeEventListener('loadedmetadata', go)
    }
  }, [videoRef, wanted, src])
  React.useEffect(() => {
    if (time === null) return
    next.current = time
    goRef.current()
  }, [time])
  if (!wanted) return null
  return (
    <div
      className="pointer-events-none absolute bottom-full z-20 mb-2 -translate-x-1/2 overflow-hidden rounded-md border border-white/20 bg-black shadow-xl transition-opacity"
      style={{ left: `clamp(84px, ${pct}%, calc(100% - 84px))`, opacity: time === null ? 0 : 1 }}
    >
      <video ref={videoRef} muted playsInline preload="auto" className="block aspect-video h-[90px] w-40 object-contain" />
      {time !== null && (
        <span className="absolute bottom-1 left-1/2 -translate-x-1/2 rounded bg-black/70 px-1 font-mono text-[10px] text-white">
          {label ?? (fps ? timecode(Math.round(time * fps), Math.round(fps)) : `${Math.floor(time / 60)}:${(time % 60).toFixed(1).padStart(4, '0')}`)}
        </span>
      )}
    </div>
  )
}
