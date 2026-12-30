'use client'

/** A small picture of the frame under the pointer, above a playbar (fork):
 *  its own quiet copy of the video, loaded the first time you hover. */
import * as React from 'react'
import { useVideoPlayer } from '@/hooks/use-video-player'
import { timecode } from '@/lib/cue-sheet'

export function HoverFrame({ src, time, pct, fps, label }: { src: string | null; time: number | null; pct: number; fps?: number; label?: string }) {
  if (time === null) return null
  return (
    <div
      className="pointer-events-none absolute bottom-full z-20 mb-2 -translate-x-1/2 overflow-hidden rounded-md border border-white/20 bg-black shadow-xl transition-opacity"
      style={{ left: `clamp(84px, ${pct}%, calc(100% - 84px))` }}
    >
      {/* A fixed size (fork): near the end the picture could come back empty and the box shrank. */}
      <HoverVideo src={src} time={time} />
      {time !== null && (
        <span className="absolute bottom-1 left-1/2 -translate-x-1/2 rounded bg-black/70 px-1 font-mono text-[10px] text-white">
          {label ?? (fps ? timecode(Math.round(time * fps), Math.round(fps)) : `${Math.floor(time / 60)}:${(time % 60).toFixed(1).padStart(4, '0')}`)}
        </span>
      )}
    </div>
  )
}

export function HoverVideo({ src, time }: { src: string | null; time: number | null }) {
  return src && time !== null ? <HoverDelay key={src} src={src} time={time} /> : null
}

function HoverDelay({ src, time }: { src: string; time: number }) {
  const [ready, setReady] = React.useState(false)
  React.useEffect(() => {
    const timer = setTimeout(() => setReady(true), 100)
    return () => clearTimeout(timer)
  }, [])
  return ready ? <Thumbnail src={src} time={time} /> : null
}

function Thumbnail({ src, time }: { src: string; time: number }) {
  const { videoRef } = useVideoPlayer(src, { detached: true, thumbnail: true, startAt: () => time })
  // Seek to the newest time asked for, one seek at a time.
  // When the seek in flight was asked for (0: none). One that hasn't
  // reported back in a while is given up on (fork).
  const busy = React.useRef(0)
  const next = React.useRef<number | null>(null)
  React.useEffect(() => {
    const v = videoRef.current
    if (!v || time === null) return
    next.current = time
    let stuck: ReturnType<typeof setTimeout> | null = null
    const go = () => {
      if (next.current === null || v.readyState < 1) return
      if (busy.current && performance.now() - busy.current < 1200) return
      busy.current = performance.now()
      // Not past the last frame (fork): a seek to the very end of a stream
      // can never finish, and the preview froze on whatever it last showed.
      const end = Number.isFinite(v.duration) && v.duration > 0 ? v.duration - 0.1 : Infinity
      v.currentTime = Math.max(0, Math.min(next.current, end))
      next.current = null
      // A seek that doesn't report back doesn't hold up the next one.
      if (stuck) clearTimeout(stuck)
      stuck = setTimeout(done, 1200)
    }
    const done = () => {
      if (stuck) clearTimeout(stuck)
      stuck = null
      busy.current = 0
      go()
    }
    v.addEventListener('seeked', done)
    v.addEventListener('loadedmetadata', go)
    go()
    return () => {
      if (stuck) clearTimeout(stuck)
      v.removeEventListener('seeked', done)
      v.removeEventListener('loadedmetadata', go)
    }
  }, [videoRef, time])
  return <video ref={videoRef} muted playsInline preload="auto" className="block h-[90px] w-40 bg-black object-contain" />
}
