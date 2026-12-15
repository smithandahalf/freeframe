'use client'

/**
 * Two cuts side by side (fork), for the picture change list: the earlier cut
 * on the left, this one on the right. A change jumps both to where it is in
 * each cut (a little before it), and they play together: Space plays or
 * pauses both, ← → step both a frame. Each side's timecode shows under it.
 */
import * as React from 'react'
import useSWR from 'swr'
import { Pause, Play, Volume2, VolumeX } from 'lucide-react'
import { api } from '@/lib/api'
import { API_URL } from '@/lib/auth-transport'
import { timecode } from '@/lib/cue-sheet'
import { useVideoPlayer } from '@/hooks/use-video-player'
import { cn } from '@/lib/utils'

export interface TwinSide {
  assetId: string
  versionId: string | null
  label: string
  fps: number
  startFrame: number
  frameOffset: number
}

export interface TwinHandle {
  /** Jump each side to its record frame (null: leave that side), pre-rolled. */
  go: (oldRec: number | null, newRec: number | null, play?: boolean) => void
}

type PaneHandle = { video: () => HTMLVideoElement | null }

const Pane = React.forwardRef<PaneHandle, { side: TwinSide; muted: boolean; onToggleMute: () => void; onClick: () => void }>(
  function Pane({ side, muted, onToggleMute, onClick }, ref) {
    const path = side.versionId ? `/assets/${side.assetId}/stream?version_id=${side.versionId}` : `/assets/${side.assetId}/stream`
    const { data } = useSWR<{ url: string }>(path, (k: string) => api.get<{ url: string }>(k), { revalidateOnFocus: false })
    const src = data?.url ? (data.url.startsWith('/') ? `${API_URL}${data.url}` : data.url) : null
    const { videoRef } = useVideoPlayer(src, { detached: true })
    const [now, setNow] = React.useState(0)
    React.useImperativeHandle(ref, () => ({ video: () => videoRef.current }))
    React.useEffect(() => {
      const v = videoRef.current
      if (!v) return
      const tick = () => setNow(v.currentTime)
      v.addEventListener('timeupdate', tick)
      v.addEventListener('seeked', tick)
      return () => {
        v.removeEventListener('timeupdate', tick)
        v.removeEventListener('seeked', tick)
      }
    }, [videoRef, src])
    React.useEffect(() => {
      if (videoRef.current) videoRef.current.muted = muted
    }, [videoRef, muted, src])
    const rec = side.startFrame - side.frameOffset + Math.round(now * side.fps)
    return (
      <div className={cn('min-w-0 flex-1 overflow-hidden rounded-xl border bg-black', muted ? 'border-border' : 'border-accent ring-1 ring-accent/50')}>
        <div className="relative mx-auto aspect-video max-h-[34vh] w-full bg-black">
          <video ref={videoRef} playsInline onClick={onClick} className="h-full w-full cursor-pointer object-contain" />
          {/* Which side you're hearing (fork). */}
          <button
            type="button"
            onClick={onToggleMute}
            className={cn(
              'absolute left-2 top-2 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium backdrop-blur',
              muted ? 'bg-black/50 text-white/60 hover:text-white' : 'bg-accent text-white',
            )}
          >
            {muted ? <VolumeX className="h-3 w-3" /> : <Volume2 className="h-3 w-3" />}
            {muted ? 'Muted' : 'Sound'}
          </button>
        </div>
        <div className="flex items-center gap-2 bg-bg-secondary px-2.5 py-1.5 text-xs">
          <span className="min-w-0 flex-1 truncate text-text-secondary" title={side.label}>
            {side.label}
          </span>
          <span className="font-mono text-text-primary">{timecode(rec, side.fps)}</span>
          <button type="button" onClick={onToggleMute} aria-label={muted ? 'Sound on' : 'Sound off'} className="rounded p-0.5 text-text-tertiary hover:text-text-primary">
            {muted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>
    )
  },
)

export const TwinPlayer = React.forwardRef<TwinHandle, { from: TwinSide; to: TwinSide; preroll?: number }>(function TwinPlayer(
  { from, to, preroll = 2 },
  ref,
) {
  const a = React.useRef<PaneHandle>(null)
  const b = React.useRef<PaneHandle>(null)
  const [playing, setPlaying] = React.useState(false)
  // The new cut speaks; the old one is quiet until asked.
  const [muteA, setMuteA] = React.useState(true)
  const [muteB, setMuteB] = React.useState(false)
  // Sound from one side at a time; its own button again silences it.
  const hear = (side: 'a' | 'b') => {
    const on = side === 'a' ? muteA : muteB
    setMuteA(side === 'a' ? !on : true)
    setMuteB(side === 'b' ? !on : true)
  }
  const both = () => [a.current?.video(), b.current?.video()].filter((v): v is HTMLVideoElement => !!v)

  const play = (on: boolean) => {
    for (const v of both()) {
      if (on) void v.play().catch(() => {})
      else v.pause()
    }
    setPlaying(on)
  }
  const step = (frames: number) => {
    play(false)
    const [va, vb] = [a.current?.video(), b.current?.video()]
    if (va) va.currentTime = Math.max(0, va.currentTime + frames / (from.fps || 24))
    if (vb) vb.currentTime = Math.max(0, vb.currentTime + frames / (to.fps || 24))
  }
  const toT = (s: TwinSide, rec: number) => Math.max(0, (rec - s.startFrame + s.frameOffset) / (s.fps || 24) - preroll)

  React.useImperativeHandle(ref, () => ({
    go: (oldRec, newRec, start = true) => {
      const [va, vb] = [a.current?.video(), b.current?.video()]
      if (va && oldRec != null) va.currentTime = toT(from, oldRec)
      if (vb && newRec != null) vb.currentTime = toT(to, newRec)
      play(start)
    },
  }))

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return
      if (e.key === ' ') {
        e.preventDefault()
        play(!playing)
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault()
        step((e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 10 : 1))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  return (
    <div className="rounded-xl border border-border bg-bg-secondary p-2">
      <div className="flex flex-col gap-2 md:flex-row">
        <Pane ref={a} side={from} muted={muteA} onToggleMute={() => hear('a')} onClick={() => play(!playing)} />
        <Pane ref={b} side={to} muted={muteB} onToggleMute={() => hear('b')} onClick={() => play(!playing)} />
      </div>
      <div className="mt-2 flex items-center gap-2 px-1 text-xs text-text-tertiary">
        <button
          type="button"
          onClick={() => play(!playing)}
          className={cn('inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium', 'bg-accent text-white')}
        >
          {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
          {playing ? 'Pause both' : 'Play both'}
        </button>
        <span>
          Sound: <b className="text-text-secondary">{!muteA ? from.label : !muteB ? to.label : 'off'}</b> · Click a change to see it in both cuts ({preroll} s
          before it). Space plays, ← → step a frame (Shift: 10).
        </span>
      </div>
    </div>
  )
})
