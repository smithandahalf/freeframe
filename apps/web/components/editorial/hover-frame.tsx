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
  // Seek to the newest time asked for, one seek at a time.
  const busy = React.useRef(false)
  const next = React.useRef<number | null>(null)
  React.useEffect(() => {
    const v = videoRef.current
    if (!v || time === null) return
    next.current = time
    const go = () => {
      if (busy.current || next.current === null || v.readyState < 1) return
      busy.current = true
      v.currentTime = next.current
      next.current = null
    }
    const done = () => {
      busy.current = false
      go()
    }
    v.addEventListener('seeked', done)
    v.addEventListener('loadedmetadata', go)
    go()
    return () => {
      v.removeEventListener('seeked', done)
      v.removeEventListener('loadedmetadata', go)
    }
  }, [videoRef, time])
  if (!wanted) return null
  return (
    <div
      className="pointer-events-none absolute bottom-full z-20 mb-2 -translate-x-1/2 overflow-hidden rounded-md border border-white/20 bg-black shadow-xl transition-opacity"
      style={{ left: `clamp(84px, ${pct}%, calc(100% - 84px))`, opacity: time === null ? 0 : 1 }}
    >
      <video ref={videoRef} muted playsInline preload="auto" className="block aspect-video w-40 object-contain" />
      {time !== null && (
        <span className="absolute bottom-1 left-1/2 -translate-x-1/2 rounded bg-black/70 px-1 font-mono text-[10px] text-white">
          {label ?? (fps ? timecode(Math.round(time * fps), Math.round(fps)) : `${Math.floor(time / 60)}:${(time % 60).toFixed(1).padStart(4, '0')}`)}
        </span>
      )}
    </div>
  )
}
