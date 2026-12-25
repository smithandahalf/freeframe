'use client'

/**
 * Two cuts side by side (fork), for the picture change list: the earlier cut
 * on the left, this one on the right. A change jumps both to where it is in
 * each cut (a little before it), and they play together: Space plays or
 * pauses both, ← → step both a frame. Each side's timecode shows under it.
 */
import { TimelineRuler } from './timeline-ruler'
import * as React from 'react'
import { ChevronLeft, ChevronRight, Info, Pause, Play, Repeat, Volume2, VolumeX } from 'lucide-react'
import { timecode } from '@/lib/cue-sheet'
import { useCutRate, usePictureRate } from '@/lib/vfx'
import { usePlayheadMemory } from '@/hooks/use-playhead-memory'
import { playheadKey, rememberedSeconds } from '@/lib/playhead'
import { streamPath, useAssetStream, useStreamRecovery } from '@/hooks/use-asset-stream'
import { WorkspaceVideo } from './workspace-video'
import { useVideoPlayer } from '@/hooks/use-video-player'
import { HoverFrame } from '@/components/editorial/hover-frame'
import { cn } from '@/lib/utils'
import { useClipInfo } from '@/lib/clip-info'
import type { MapWindows } from './change-map'
import { useToolKeys } from '@/hooks/use-tool-keys'
import { seekSmooth } from '@/lib/play-heads'
import { newToOldExact, newToOld, oldToNew, type Sync } from '@/lib/gang'

export interface TwinSide {
  assetId: string
  versionId: string | null
  label: string
  /** The cut's frames per second of this picture (lib/record-clock). */
  fps: number
  /** The picture's own rate, for its frames (fork); fps when not known. */
  pictureFps?: number
  startFrame: number
  frameOffset: number
  /** Each picture cut: [record in, clip, source frame, source fps] (fork),
   *  to show the clip and source timecode on screen. */
  shots?: [number, string, number | null, number | null][]
  /** A stream to play instead of the asset's (fork): a tracker link's. */
  src?: string | null
  /** Keep this cut's place in the universal playhead (fork): restored when
   *  it opens, remembered as it moves. */
  remember?: boolean
  /** Where to open, in seconds, when not remembering: the other cut's place
   *  carried across by the change map (fork). */
  startAt?: number | null
}

/** A stretch of a cut in record frames [in, out); in == out: just a place. */
export type RecRange = { in: number; out: number } | null

export interface TwinHandle {
  /** Jump each side to its record frame (null: leave that side), pre-rolled,
   *  and mark the change's stretch on each side's bar (fork). */
  go: (oldRec: number | null, newRec: number | null, play?: boolean, ranges?: { old: RecRange; new: RecRange }, exact?: boolean) => void
  /** Put each side on its record frame, paused, with no pre-roll (fork):
   *  scrubbing the change map. */
  scrub: (oldRec: number | null, newRec: number | null) => void
  /** A stretch marked by hand on each cut (fork), to loop or play old then
   *  new: no pre-roll. Lands paused at its start. */
  mark: (ranges: { old: RecRange; new: RecRange }) => void
  /** The stretch Loop and Old then new work on, set without moving (fork):
   *  back to the picked change when a marked stretch is let go. */
  setRange: (ranges: { old: RecRange; new: RecRange }) => void
  /** The end of a scrub (fork): playing again if it was playing before. */
  scrubEnd: () => void
  isPlaying: () => boolean
}

type PaneHandle = { video: () => HTMLVideoElement | null }

const Pane = React.forwardRef<
  PaneHandle,
  {
    side: TwinSide
    lane?: MapWindows['old']
    muted: boolean
    onToggleMute: () => void
    onClick: () => void
    /** The change's stretch in this cut, highlighted on the bar (fork). */
    range: RecRange
    /** Every change's place in this cut, faint on the bar. */
    marks: number[]
    /** The clip and its source timecode on the picture (fork). */
    showInfo: boolean
    /** The record frame on screen, as it plays or is moved (fork). */
    onRec?: (rec: number) => void
    /** Its own bar pressed, dragged and let go (fork): the player moves the
     *  other cut along when ganged, and plays on if it was playing. */
    onBar?: (phase: 'start' | 'move' | 'end', rec: number) => void
    /** The picture's height set by hand (fork), px. */
    stageHeight?: number | null
  }
>(
  function Pane({ side, lane, muted, onToggleMute, onClick, range, marks, showInfo, onRec, onBar, stageHeight }, ref) {
    const own = useAssetStream(side.src === undefined ? streamPath(side.assetId, side.versionId) : null)
    const src = side.src !== undefined ? side.src : own.url
    // The universal playhead (fork): this cut's own place, or where the
    // other cut's place falls in it.
    const placeKey = side.remember && side.src === undefined ? playheadKey(side.assetId, side.versionId) : null
    const sideStart = side.startAt ?? null
    const startAt = React.useCallback(() => sideStart ?? (placeKey ? rememberedSeconds(placeKey) : null), [sideStart, placeKey])
    const { videoRef, error } = useVideoPlayer(src, { detached: true, startAt })
    useStreamRecovery(own, videoRef, error)
    // Reveal the older cut once, after its opening seek and the current cut's move.
    React.useLayoutEffect(() => {
      const v = videoRef.current
      if (!v || side.remember || side.src !== undefined || !v.animate ||
          matchMedia('(prefers-reduced-motion: reduce)').matches) return
      let raf = 0
      let stable = 0
      let last = -1
      let fade: Animation | undefined
      const show = () => {
        cancelAnimationFrame(raf)
        window.clearTimeout(timeout)
        fade?.cancel()
        v.style.removeProperty('opacity')
      }
      const timeout = window.setTimeout(show, 8000)
      v.style.opacity = '0'
      const tick = () => {
        if (!v.paused || v.error) return show()
        stable = v.readyState >= 2 && !v.seeking && last === v.currentTime ? stable + 1 : 0
        last = v.currentTime
        if (stable < 4 || (stable < 60 && document.querySelector('[data-picture-handoff]'))) {
          raf = requestAnimationFrame(tick)
          return
        }
        show()
        fade = v.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 330, easing: 'ease-in-out' })
      }
      v.addEventListener('play', show)
      raf = requestAnimationFrame(tick)
      return () => {
        v.removeEventListener('play', show)
        show()
      }
    }, [videoRef, side.remember, side.versionId, side.src])
    usePlayheadMemory(videoRef, placeKey, side.pictureFps || side.fps || 24, src)
    const muteReady = React.useRef(false)
    const [now, setNow] = React.useState(0)
    const [dur, setDur] = React.useState(0)
    const [hover, setHover] = React.useState<{ t: number; pct: number } | null>(null)
    const dragging = React.useRef(false)
    const wasPlaying = React.useRef(false)
    React.useImperativeHandle(ref, () => ({ video: () => videoRef.current }))
    // The latest side and listener, for the video's own events.
    const latest = React.useRef({ side, onRec })
    React.useEffect(() => {
      latest.current = { side, onRec }
    })
    React.useEffect(() => {
      const v = videoRef.current
      if (!v) return
      const tick = () => {
        setNow(v.currentTime)
        const { side: s, onRec: report } = latest.current
        report?.(s.startFrame - s.frameOffset + Math.round(v.currentTime * s.fps))
      }
      // While playing, the map's line moves every frame, not four times a second.
      let raf = 0
      const frame = () => {
        const { side: s, onRec: report } = latest.current
        report?.(s.startFrame - s.frameOffset + Math.round(v.currentTime * s.fps))
        raf = requestAnimationFrame(frame)
      }
      const onPlay = () => {
        cancelAnimationFrame(raf)
        raf = requestAnimationFrame(frame)
      }
      const onStop = () => cancelAnimationFrame(raf)
      v.addEventListener('play', onPlay)
      v.addEventListener('pause', onStop)
      v.addEventListener('ended', onStop)
      const meta = () => setDur(Number.isFinite(v.duration) ? v.duration : 0)
      v.addEventListener('timeupdate', tick)
      v.addEventListener('seeked', tick)
      v.addEventListener('loadedmetadata', meta)
      v.addEventListener('durationchange', meta)
      if (v.readyState >= 1) { meta(); tick(); if (!v.paused) onPlay() }
      return () => {
        cancelAnimationFrame(raf)
        v.removeEventListener('play', onPlay)
        v.removeEventListener('pause', onStop)
        v.removeEventListener('ended', onStop)
        v.removeEventListener('timeupdate', tick)
        v.removeEventListener('seeked', tick)
        v.removeEventListener('loadedmetadata', meta)
        v.removeEventListener('durationchange', meta)
      }
    }, [videoRef, src])
    const sec = (rec: number) => (rec - side.startFrame + side.frameOffset) / (side.fps || 24)
    const lo = lane ? Math.max(0, sec(lane.lo)) : 0
    const hi = lane ? Math.min(dur, sec(lane.hi)) : dur
    const left = hi > lo ? lo : 0
    const right = hi > lo ? hi : dur
    const span = right - left
    const pct = (t: number) => span ? Math.max(0, Math.min(100, (t - left) / span * 100)) : 0
    const visible = (t: number) => t >= left && t < right
    const dragSpan = React.useRef<{ left: number; span: number } | null>(null)
    const at = (e: React.PointerEvent<HTMLDivElement>) => {
      const r = e.currentTarget.getBoundingClientRect()
      const p = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width))
      const view = dragSpan.current ?? { left, span }
      const seconds = view.left + p * view.span
      const t = lane ? Math.max(view.left, Math.min(view.left + view.span - 0.5 / (side.fps || 24), seconds)) : seconds
      return { p, t }
    }
    const seek = (t: number) => {
      const v = videoRef.current
      if (!v) return
      v.currentTime = Math.max(0, Math.min(dur || t, t))
      setNow(v.currentTime)
    }
    const recAt = (t: number) => side.startFrame - side.frameOffset + Math.floor(t * side.fps + 1e-6)
    React.useEffect(() => {
      const v = videoRef.current
      if (v && !(v.dataset.inherited !== undefined && v.muted && !muted && !muteReady.current)) v.muted = muted
      muteReady.current = true
    }, [videoRef, muted, src])
    // The frame it's in: parked at its middle, rounding read the next one.
    const rec = recAt(now)
    return (
      <div className={cn('min-w-0 flex-1 overflow-hidden rounded-xl border bg-black', muted ? 'border-border' : 'border-accent ring-1 ring-accent/50')}>
        <div
          data-stage=""
          data-twin={side.remember ? 'current' : 'previous'}
          data-picture-version={side.remember ? side.versionId ?? undefined : undefined}
          className="relative mx-auto aspect-video max-h-[34vh] w-full bg-black"
          style={stageHeight ? { maxHeight: stageHeight, height: stageHeight } : undefined}
        >
          {side.remember && side.src === undefined && side.versionId ? (
            <WorkspaceVideo videoRef={videoRef} mediaKey={side.assetId + '/' + side.versionId}
              onClick={onClick} className="h-full w-full cursor-pointer object-contain" />
          ) : <video ref={videoRef} playsInline onClick={onClick} className="h-full w-full cursor-pointer object-contain" />}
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
          {/* The clip on screen and its source timecode (fork). */}
          {(() => {
            const shots = side.shots
            if (!showInfo || !shots?.length) return null
            let i = -1
            for (let k = 0; k < shots.length && shots[k][0] <= rec; k++) i = k
            if (i < 0) return null
            const [at, clip, src, srcFps] = shots[i]
            const sf = srcFps || side.fps
            return (
              <span className="pointer-events-none absolute bottom-2 left-2 max-w-[90%] truncate rounded bg-black/65 px-2 py-0.5 text-[12px] text-white">
                {clip || 'Clip'}
                {src !== null && <span className="ml-2 font-mono text-white/70">{timecode(src + Math.round(((rec - at) * sf) / side.fps), Math.round(sf))}</span>}
              </span>
            )
          })()}
        </div>
        {/* The cut's own bar (fork): the change's stretch highlighted, every
            change faint, click or drag to go there. */}
        <div
          style={lane ? { marginTop: 18 } : undefined}
          data-linked-bar={lane ? side.versionId : undefined}
          data-bar-start={left}
          data-bar-span={span}
          title={lane ? 'Zoom follows the change map' : 'Whole cut'}
          className="relative h-3 cursor-pointer touch-none select-none bg-white/10 before:absolute before:-inset-y-2 before:inset-x-0 before:content-['']"
          onPointerMove={(e) => {
            const { p, t } = at(e)
            if (dragging.current && e.buttons) {
              seek(t)
              onBar?.('move', recAt(t))
              setHover(null)
            } else setHover({ t, pct: p * 100 })
          }}
          onPointerLeave={() => setHover(null)}
          onPointerDown={(e) => {
            e.preventDefault()
            e.currentTarget.setPointerCapture(e.pointerId)
            dragSpan.current = { left, span }
            dragging.current = true
            const t = at(e).t
            if (onBar) {
              // The player pauses both cuts while you drag and plays on after.
              onBar('start', recAt(t))
              seek(t)
              onBar('move', recAt(t))
              return
            }
            // Playing carries on from where you let go (fork).
            const v = videoRef.current
            wasPlaying.current = !!v && !v.paused
            v?.pause()
            seek(t)
          }}
          onPointerUp={() => {
            dragSpan.current = null
            dragging.current = false
            if (onBar) onBar('end', 0)
            else if (wasPlaying.current) void videoRef.current?.play().catch(() => {})
            wasPlaying.current = false
          }}
          onPointerCancel={() => {
            dragSpan.current = null
            dragging.current = false
            if (onBar) onBar('end', 0)
          }}
        >
          {lane && <TimelineRuler start={left} span={span} fps={side.pictureFps || side.fps} tc={t => timecode(recAt(t), side.fps)} />}
          <HoverFrame src={src} time={hover?.t ?? null} pct={hover?.pct ?? 0} fps={side.fps} />
          {marks.filter(m => visible(sec(m))).map((m) => (
            <span key={m} className="pointer-events-none absolute inset-y-0 w-px bg-white/30" style={{ left: `${pct(sec(m))}%` }} />
          ))}
          {range && sec(range.in) < right && sec(range.out) >= left && (
            range.out > range.in ? (
              <span
                className="pointer-events-none absolute -inset-y-0.5 rounded-sm bg-amber-400/70 ring-1 ring-amber-300"
                style={{ left: `${pct(sec(range.in))}%`, width: `${Math.max(0.4, pct(sec(range.out)) - pct(sec(range.in)))}%` }}
              />
            ) : (
              <span className="pointer-events-none absolute -inset-y-1 w-[3px] -translate-x-1/2 bg-amber-400" style={{ left: `${pct(sec(range.in))}%` }} />
            )
          )}
          {(!lane || visible(now)) && <span className="pointer-events-none absolute -inset-y-1 w-px bg-white" style={{ left: `${pct(now)}%` }} />}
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

export const TwinPlayer = React.forwardRef<
  TwinHandle,
  {
    from: TwinSide
    to: TwinSide
    preroll?: number
    marks?: { old: number[]; new: number[] }
    /** Each side's record frame on screen, as it changes (fork). */
    onRecs?: (side: 'old' | 'new', rec: number) => void
    /** Ganged (fork): where the same picture is in each cut. Moving one
     *  cut's bar then moves the other to the same picture. */
    windows?: MapWindows | null
    gang?: Sync | null
    /** I or O took both cuts to a clip's head or tail (fork): the clip's
     *  stretch in each, so the page can let go of the picked change. */
    onShot?: (ranges: { old: RecRange; new: RecRange }) => void
    /** The pictures' height set by hand (fork, lib/stage-height), px. */
    stageHeight?: number | null
  }
>(function TwinPlayer({ from: fromCut, to: toCut, preroll = 2, marks, onRecs, gang, windows, onShot, stageHeight }, ref) {
  // Each side at its picture's exact rate (fork): a 23.976 cut's AAF says
  // "24", and counting its frames at 24 would drift 3.6 s an hour.
  const cutOf = (s: TwinSide) => ({ fps: s.fps, start_frame: s.startFrame, cut_points: s.shots?.map((x) => x[0]) })
  const fromRate = useCutRate(fromCut.assetId, fromCut.versionId, cutOf(fromCut))
  const toRate = useCutRate(toCut.assetId, toCut.versionId, cutOf(toCut))
  // The pictures' own rates, for their frames (steps, the shared playhead).
  const fromPicture = usePictureRate(fromCut.assetId, fromCut.versionId, fromRate)
  const toPicture = usePictureRate(toCut.assetId, toCut.versionId, toRate)
  const from = React.useMemo(() => ({ ...fromCut, fps: fromRate, pictureFps: fromPicture }), [fromCut, fromRate, fromPicture])
  const to = React.useMemo(() => ({ ...toCut, fps: toRate, pictureFps: toPicture }), [toCut, toRate, toPicture])
  const [showInfo, toggleInfo] = useClipInfo()
  const [ranges, setRanges] = React.useState<{ old: RecRange; new: RecRange }>({ old: null, new: null })
  // A picked change plays with a little either side; a marked stretch, exactly.
  const [padded, setPadded] = React.useState(true)
  // A stretch marked by hand on the map (fork): I and O keep to it.
  const [handMarked, setHandMarked] = React.useState(false)
  const [loop, setLoop] = React.useState(false)
  // Old, then new (fork): the earlier cut with its sound, then the later one.
  const [ab, setAb] = React.useState<null | 'old' | 'new'>(null)
  const a = React.useRef<PaneHandle>(null)
  const b = React.useRef<PaneHandle>(null)
  const [playing, setPlaying] = React.useState(false)
  const scrubResume = React.useRef<boolean | null>(null)
  // One cut's own bar (fork): both pause while it's dragged; ganged, the
  // other cut follows to the same picture; both play on if they were playing.
  const bar = (side: 'old' | 'new') => (phase: 'start' | 'move' | 'end', rec: number) => {
    const [va, vb] = [a.current?.video(), b.current?.video()]
    if (phase === 'start') {
      if (scrubResume.current === null) scrubResume.current = playing
      for (const v of [va, vb]) v?.pause()
      return
    }
    if (phase === 'end') {
      const resume = scrubResume.current
      scrubResume.current = null
      if (resume) for (const v of [va, vb]) void v?.play().catch(() => {})
      return
    }
    if (!gang?.length) return
    const other = side === 'old' ? oldToNew(gang, rec) : newToOld(gang, rec)
    const s = side === 'old' ? to : from
    const v = side === 'old' ? vb : va
    if (other !== null && v) seekSmooth(v, Math.max(0, (other - s.startFrame + s.frameOffset) / (s.fps || 24) + 0.5 / (s.fps || 24)))
  }
  // The new cut speaks; the old one is quiet until asked.
  const [muteA, setMuteA] = React.useState(true)
  const [muteB, setMuteB] = React.useState(false)
  const [awaitingMatch, setAwaitingMatch] = React.useState(false)
  // Only join a transfer that was already playing. Sample the new picture
  // when the earlier cut is ready, not when its playlist was requested.
  React.useEffect(() => {
    const current = b.current?.video()
    const previous = a.current?.video()
    if (!current || !previous || current.dataset.inherited === undefined) return
    setMuteB(current.muted)
    if (current.paused) return
    setPlaying(true)
    const join = () => {
      if (current.paused || !previous.paused) return
      const frame = to.startFrame - to.frameOffset + Math.floor(current.currentTime * (to.fps || 24))
      const mapped = newToOldExact(gang ?? undefined, frame)
      if (gang?.length && mapped === null) {
        setAwaitingMatch(true)
        current.addEventListener('timeupdate', join)
        return
      }
      current.removeEventListener('timeupdate', join)
      setAwaitingMatch(false)
      if (mapped !== null) previous.currentTime = Math.max(0, (mapped - from.startFrame + from.frameOffset + 0.5) / (from.fps || 24))
      previous.playbackRate = current.playbackRate
      void previous.play().catch(() => {})
    }
    const cancel = () => {
      previous.removeEventListener('canplay', join)
      current.removeEventListener('timeupdate', join)
      setAwaitingMatch(false)
    }
    if (previous.readyState >= 3) join()
    else previous.addEventListener('canplay', join, {once:true})
    current.addEventListener('pause', cancel, {once:true})
    current.addEventListener('seeking', cancel, {once:true})
    return () => {
      cancel()
      current.removeEventListener('pause', cancel)
      current.removeEventListener('seeking', cancel)
    }
  }, [from.versionId, from.fps, from.frameOffset, from.startFrame, to.versionId, to.fps, to.frameOffset, to.startFrame, gang])
  // Sound from one side at a time; its own button again silences it.
  const hear = (side: 'a' | 'b') => {
    const on = side === 'a' ? muteA : muteB
    setMuteA(side === 'a' ? !on : true)
    setMuteB(side === 'b' ? !on : true)
  }
  const both = () => [a.current?.video(), b.current?.video()].filter((v): v is HTMLVideoElement => !!v)

  const play = (on: boolean) => {
    if (!on) setAb(null)
    for (const v of both()) {
      if (on) void v.play().catch(() => {})
      else v.pause()
    }
    setPlaying(on)
  }
  // Where a side's stretch runs, in seconds of its video.
  const secOf = (s: TwinSide, rec: number) => Math.max(0, (rec - s.startFrame + s.frameOffset) / (s.fps || 24))
  const region = (s: TwinSide, r: RecRange): [number, number] | null => {
    if (!r) return null
    const before = padded ? preroll : 0
    const after = padded ? Math.min(preroll, 1) : 0
    return [Math.max(0, secOf(s, r.in) - before), secOf(s, Math.max(r.out, r.in + 1)) + after]
  }
  const hasRange = !!(ranges.old || ranges.new)
  const startAb = () => {
    const [va, vb] = [a.current?.video(), b.current?.video()]
    const ra = region(from, ranges.old)
    const rb = region(to, ranges.new)
    if (!va || !vb || !ra || !rb) return
    va.pause()
    vb.pause()
    vb.currentTime = rb[0]
    va.currentTime = ra[0]
    setMuteA(false)
    setMuteB(true)
    setAb('old')
    setPlaying(true)
    void va.play().catch(() => {})
  }
  // Loop, and old-then-new, watched every frame while playing (fork). The
  // latest state is read from a ref, so the loop isn't restarted each render.
  const watch = React.useRef({ loop, ab, ra: region(from, ranges.old), rb: region(to, ranges.new) })
  React.useEffect(() => {
    watch.current = { loop, ab, ra: region(from, ranges.old), rb: region(to, ranges.new) }
  })
  React.useEffect(() => {
    if (!playing) return
    let raf = 0
    const tick = () => {
      const { loop: looping, ab: phase, ra, rb } = watch.current
      const [va, vb] = [a.current?.video(), b.current?.video()]
      if (phase && va && vb && ra && rb) {
        if (phase === 'old' && va.currentTime >= ra[1]) {
          va.pause()
          vb.currentTime = rb[0]
          setMuteA(true)
          setMuteB(false)
          setAb('new')
          void vb.play().catch(() => {})
        } else if (phase === 'new' && vb.currentTime >= rb[1]) {
          vb.pause()
          if (looping) {
            va.currentTime = ra[0]
            setMuteA(false)
            setMuteB(true)
            setAb('old')
            void va.play().catch(() => {})
          } else {
            setAb(null)
            setPlaying(false)
          }
        }
      } else if (looping) {
        if (va && ra && va.currentTime >= ra[1]) va.currentTime = ra[0]
        if (vb && rb && vb.currentTime >= rb[1]) vb.currentTime = rb[0]
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [playing])
  const step = (frames: number) => {
    play(false)
    const [va, vb] = [a.current?.video(), b.current?.video()]
    // Picture frames, at each picture's own rate.
    if (va) va.currentTime = Math.max(0, va.currentTime + frames / (from.pictureFps || from.fps || 24))
    if (vb) vb.currentTime = Math.max(0, vb.currentTime + frames / (to.pictureFps || to.fps || 24))
  }
  // The clip a side is on (fork): its stretch in record frames.
  const clipOn = (s: TwinSide, v: HTMLVideoElement | null | undefined): RecRange => {
    if (!v || !s.shots?.length) return null
    const fps = s.fps || 24
    const rec = Math.floor(v.currentTime * fps + 1e-6) + s.startFrame - s.frameOffset
    let i = -1
    for (let k = 0; k < s.shots.length && s.shots[k][0] <= rec; k++) i = k
    if (i < 0) return null
    const end = s.shots[i + 1]?.[0] ?? (Number.isFinite(v.duration) ? Math.floor(v.duration * fps) + s.startFrame - s.frameOffset : s.shots[i][0] + 1)
    return { in: s.shots[i][0], out: Math.max(s.shots[i][0] + 1, end) }
  }
  const toEdge = (end: boolean) => {
    play(false)
    const [va, vb] = [a.current?.video(), b.current?.video()]
    let r = ranges
    if (!handMarked) {
      const clips = { old: clipOn(from, va), new: clipOn(to, vb) }
      if (clips.old || clips.new) {
        r = clips
        setRanges(clips)
        setPadded(false)
        onShot?.(clips)
      }
    }
    const at = (s: TwinSide, x: RecRange) => secOf(s, end ? Math.max(x!.in, x!.out - 1) : x!.in) + 0.5 / (s.fps || 24)
    if (va && r.old) va.currentTime = at(from, r.old)
    if (vb && r.new) vb.currentTime = at(to, r.new)
  }
  const toT = (s: TwinSide, rec: number) => Math.max(0, (rec - s.startFrame + s.frameOffset) / (s.fps || 24) - preroll)

  React.useImperativeHandle(ref, () => ({
    go: (oldRec, newRec, start = true, r, exact = false) => {
      setAb(null)
      setHandMarked(false)
      if (r) {
        setRanges(r)
        setPadded(true)
      }
      const [va, vb] = [a.current?.video(), b.current?.video()]
      // Exact (fork): the frame clicked, with no lead-in.
      const at = (s: TwinSide, rec: number) => (exact ? secOf(s, rec) + 0.5 / (s.fps || 24) : toT(s, rec))
      if (va && oldRec != null) va.currentTime = at(from, oldRec)
      if (vb && newRec != null) vb.currentTime = at(to, newRec)
      play(start)
    },
    mark: (r) => {
      play(false)
      setHandMarked(true)
      setRanges(r)
      setPadded(false)
      const [va, vb] = [a.current?.video(), b.current?.video()]
      if (va && r.old) va.currentTime = secOf(from, r.old.in) + 0.5 / (from.fps || 24)
      if (vb && r.new) vb.currentTime = secOf(to, r.new.in) + 0.5 / (to.fps || 24)
    },
    setRange: (r) => {
      setHandMarked(false)
      setRanges(r)
      setPadded(true)
    },
    scrub: (oldRec, newRec) => {
      // Paused while scrubbing; scrubEnd plays again if it was playing.
      if (scrubResume.current === null) scrubResume.current = playing
      if (playing) {
        for (const v of both()) v.pause()
      }
      const [va, vb] = [a.current?.video(), b.current?.video()]
      const at = (s: TwinSide, rec: number) => Math.max(0, (rec - s.startFrame + s.frameOffset) / (s.fps || 24) + 0.5 / (s.fps || 24))
      if (va && oldRec != null) seekSmooth(va, at(from, oldRec))
      if (vb && newRec != null) seekSmooth(vb, at(to, newRec))
    },
    scrubEnd: () => {
      const resume = scrubResume.current
      scrubResume.current = null
      if (resume) for (const v of both()) void v.play().catch(() => {})
      else if (resume === false) setPlaying(false)
    },
    isPlaying: () => playing,
  }))

  // The same keys as every tool (hooks/use-tool-keys); ↑/↓ are the page's.
  useToolKeys({
    videos: () => both(),
    toggle: () => play(!playing),
    pause: () => play(false),
    step: (n) => step(n),
    home: () => {
      for (const v of both()) v.currentTime = 0
    },
    loop: () => setLoop((l) => !l),
    // I and O (fork): each cut to the head or the tail (its last frame) of
    // the clip it's on, whatever change is picked (that's let go), or of the
    // stretch marked by hand on the map.
    markIn: () => toEdge(false),
    markOut: () => toEdge(true),
    playInOut: () => {
      if (ranges.old && ranges.new) startAb()
    },
    info: toggleInfo,
  })

  return (
    <div className="rounded-xl border border-border bg-bg-secondary p-2">
      <div className="flex flex-col gap-2 md:flex-row">
        <Pane ref={a} lane={windows?.old} side={from} muted={muteA} onToggleMute={() => hear('a')} onClick={() => play(!playing)} range={ranges.old} marks={marks?.old ?? []} showInfo={showInfo} onRec={onRecs && ((r) => onRecs('old', r))} onBar={bar('old')} stageHeight={stageHeight} />
        <Pane ref={b} lane={windows?.new} side={to} muted={muteB} onToggleMute={() => hear('b')} onClick={() => play(!playing)} range={ranges.new} marks={marks?.new ?? []} showInfo={showInfo} onRec={onRecs && ((r) => onRecs('new', r))} onBar={bar('new')} stageHeight={stageHeight} />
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
        {awaitingMatch && <span role="status">Earlier cut held until the next match</span>}
        {/* Loop the change (or the marked stretch), and play the old cut then
            the new, each with its own sound (fork). */}
        <button
          type="button"
          onClick={() => setLoop((l) => !l)}
          disabled={!hasRange}
          aria-pressed={loop}
          title={hasRange ? 'Loop the change, or the stretch you marked' : 'Pick a change, or mark a stretch on the change map'}
          className={cn('inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 disabled:opacity-40', loop ? 'bg-accent-muted text-accent' : 'text-text-secondary hover:text-text-primary')}
        >
          <Repeat className="h-3.5 w-3.5" /> Loop
        </button>
        <button
          type="button"
          onClick={() => (ab ? play(false) : startAb())}
          disabled={!(ranges.old && ranges.new)}
          title="Play the old cut's stretch with its sound, then the new cut's (over and over with Loop on)"
          className={cn('inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 disabled:opacity-40', ab ? 'bg-accent-muted text-accent' : 'text-text-secondary hover:text-text-primary')}
        >
          {ab ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
          {ab === 'old' ? 'Playing old…' : ab === 'new' ? 'Playing new…' : 'Old, then new'}
        </button>
        {/* A frame back and on, for a phone with no arrow keys. */}
        <button type="button" onClick={() => step(-1)} aria-label="Back a frame" className="rounded-md border border-border p-1 text-text-secondary hover:text-text-primary">
          <ChevronLeft className="h-4 w-4" />
        </button>
        <button type="button" onClick={() => step(1)} aria-label="On a frame" className="rounded-md border border-border p-1 text-text-secondary hover:text-text-primary">
          <ChevronRight className="h-4 w-4" />
        </button>
        {(from.shots?.length || to.shots?.length) ? (
          <button
            type="button"
            onClick={toggleInfo}
            aria-pressed={showInfo}
            title="Show each clip and its source timecode on the pictures"
            className={cn('inline-flex items-center gap-1 rounded-md border border-border px-2 py-1', showInfo ? 'text-accent' : 'text-text-secondary hover:text-text-primary')}
          >
            <Info className="h-3.5 w-3.5" /> Clip info
          </button>
        ) : null}
        <span className="sm:hidden">Sound: <b className="text-text-secondary">{!muteA ? from.label : !muteB ? to.label : 'off'}</b> · Tap a change to see it.</span>
        <span className="max-sm:hidden">
          Sound: <b className="text-text-secondary">{!muteA ? from.label : !muteB ? to.label : 'off'}</b> · Click a change to see it in both cuts ({preroll} s
          before it). Space plays, J/K/L shuttle, ← → a frame (Shift: 10), ↑ ↓ the changes, \ loop, 6 old then new, T clip info. The change&apos;s stretch is lit on each cut&apos;s bar.
        </span>
      </div>
    </div>
  )
})
