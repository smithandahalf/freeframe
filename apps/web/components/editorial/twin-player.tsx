'use client'

/**
 * Two cuts side by side (fork), for the picture change list: the earlier cut
 * on the left, this one on the right. A change jumps both to where it is in
 * each cut (a little before it), and they play together: Space plays or
 * pauses both, ← → step both a frame. Each side's timecode shows under it.
 *
 * Ganged, both stay on the same picture by the change map; independent, the
 * controls go to the cut last selected. How they move is lib/twin-transport.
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
import { SpareVideo } from '@/components/editorial/spare-video'
import { keepFrom } from '@/lib/film-loader'
import { FilmPieces } from '@/lib/film-pieces'
import { HoverFrame } from '@/components/editorial/hover-frame'
import { cn } from '@/lib/utils'
import { useClipInfo } from '@/lib/clip-info'
import type { BarMarker, MapWindows } from './change-map'
import { useToolKeys } from '@/hooks/use-tool-keys'
import { recordFrame, type Sync } from '@/lib/gang'
import { isWebKitOnly } from '@/lib/hls-bandwidth'
import { makeLinks, match, NOTE, other, type Link, type Which } from '@/lib/twin-links'
import { makeTransport, type TwinState } from '@/lib/twin-transport'

/** Ganged, and no change map to go by. */
export const NO_MAP: Sync = []

/** One to start with the leader, two to take turns (lib/twin-relay). Only in
 *  Safari's engine, the Mac app's: in Chrome the one player holds for a tenth
 *  of a second at an edit, and more of them gain little. */
const SPARES = 3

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
   *  scrubbing the change map. `by`: the cut whose lane it is; ganged, the
   *  other goes with it. */
  scrub: (oldRec: number | null, newRec: number | null, by?: Which) => void
  /** A stretch marked by hand on each cut (fork), to loop or play old then
   *  new. Leave both pictures parked until playback. */
  mark: (ranges: { old: RecRange; new: RecRange }) => void
  /** The stretch Loop and Old then new work on, set without moving (fork):
   *  back to the picked change when a marked stretch is let go. */
  setRange: (ranges: { old: RecRange; new: RecRange }) => void
  /** The end of a scrub (fork): playing again if it was playing before. */
  scrubEnd: () => void
  isPlaying: () => boolean
}

type PaneHandle = {
  video: () => HTMLVideoElement | null
  /** Take a still of the picture on screen (`t`: its time); put it up over the
   *  player; take it off. */
  grab: (t: number, before?: number) => boolean
  cover: () => void
  uncover: () => void
  /** Its players, the pane's own first; and the one to show. */
  decks: () => HTMLVideoElement[]
  front: (i: number) => void
  /** Keep a copy of what's seen, still or player; put that copy up. */
  keep: () => void
  putKept: () => void
}

const Pane = React.forwardRef<
  PaneHandle,
  {
    side: TwinSide
    lane?: MapWindows['old']
    onMarkBar?: (start: number, end: number, phase: 'move' | 'end' | 'cancel') => void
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
    /** Its own bar dragged to a time and let go (fork): the player moves it,
     *  and the other cut along when ganged, and plays on if it was playing. */
    onBar: (phase: 'move' | 'end', t: number) => void
    /** Said on the picture: it isn't the same as the other cut's. */
    note?: string | null
    /** Independent: the cut the controls go to, or not. */
    selected?: boolean | null
    /** The picture's height set by hand (fork), px. */
    stageHeight?: number | null
    /** Further players of this cut, to take turns (lib/twin-relay). */
    spares?: number
    onSpare?: () => void
  }
>(
  function Pane({ side, lane, onMarkBar, muted, onToggleMute, onClick, range, marks, showInfo, onRec, onBar, note, selected = null, stageHeight, spares = 0, onSpare }, ref) {
    const own = useAssetStream(side.src === undefined ? streamPath(side.assetId, side.versionId) : null)
    const src = side.src !== undefined ? side.src : own.url
    // The universal playhead (fork): this cut's own place, or where the
    // other cut's place falls in it.
    const placeKey = side.remember && side.src === undefined ? playheadKey(side.assetId, side.versionId) : null
    const sideStart = side.startAt ?? null
    const startAt = React.useCallback(() => sideStart ?? (placeKey ? rememberedSeconds(placeKey) : null), [sideStart, placeKey])
    const { videoRef, hlsRef, error, currentQuality } = useVideoPlayer(src, { detached: true, startAt })
    // What its players have fetched of the film, for one another.
    const [pieces] = React.useState(() => new FilmPieces())
    React.useEffect(() => {
      if (spares) keepFrom(hlsRef.current, pieces)
    })
    React.useEffect(() => () => pieces.clear(), [src, pieces])
    const spare = React.useRef<(HTMLVideoElement | null)[]>([])
    const shown = React.useRef(0)
    const quiet = React.useRef(muted)
    const all = React.useCallback(() => [videoRef.current, ...spare.current].filter((v): v is HTMLVideoElement => !!v), [videoRef])
    /** The one on screen. */
    const onTop = React.useCallback(() => all()[shown.current] ?? videoRef.current, [all, videoRef])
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
    const lastMute = React.useRef<boolean | undefined>(undefined)
    const [now, setNow] = React.useState(0)
    const [dur, setDur] = React.useState(0)
    const [hover, setHover] = React.useState<{ t: number; pct: number } | null>(null)
    const dragging = React.useRef(false)
    const still = React.useRef<HTMLCanvasElement>(null)
    // While a still is up: the time of the picture on it, which is the one
    // seen, and so the one the timecode and the map's line name.
    const held = React.useRef<number | null>(null)
    const taken = React.useRef<number | null>(null)
    const kept = React.useRef<{ of: HTMLCanvasElement; t: number | null } | null>(null)
    const showRef = React.useRef(() => {})
    const movingRef = React.useRef<(on: boolean) => unknown>(() => {})
    React.useImperativeHandle(ref, () => ({
      video: () => videoRef.current,
      decks: all,
      front: (i) => {
        shown.current = i
        all().forEach((v, k) => {
          v.style.zIndex = k === i ? '' : '-1'
          v.muted = quiet.current || k !== i
        })
        movingRef.current(i > 0)
        showRef.current()
      },
      grab: (t, before) => {
        const v = onTop()
        const c = still.current
        if (!c) return false
        if (!v || v.readyState < 2 || !v.videoWidth) {
          // Playing, and run dry: its picture is still on screen, and the copy
          // taken in passing just before is of it, or a frame or two short.
          const lately = !!v && !v.paused && taken.current !== null && Math.abs(taken.current - t) < 0.25
          // Nothing on it yet: black, rather than what it shows as it gets there.
          if (before === undefined && !lately) {
            c.width = c.width || 16
            const g = c.getContext('2d')
            g?.fillRect(0, 0, c.width, c.height)
            taken.current = null
          }
          return false
        }
        // A VideoFrame knows its own time, where the browser has them.
        let frame: VideoFrame | null = null
        try {
          if (before !== undefined && typeof VideoFrame === 'function') frame = new VideoFrame(v)
        } catch {
          frame = null
        }
        const own = frame ? frame.timestamp / 1e6 : null
        // On this player's clock, and past the last one wanted.
        if (frame && own !== null && Math.abs(own - t) < 0.25 && own > (before ?? 0) - 0.002) {
          frame.close()
          return false
        }
        if (c.width !== v.videoWidth || c.height !== v.videoHeight) {
          c.width = v.videoWidth
          c.height = v.videoHeight
        }
        c.getContext('2d')?.drawImage(frame ?? v, 0, 0, c.width, c.height)
        frame?.close()
        taken.current = t
        return true
      },
      cover: () => {
        if (still.current) still.current.style.visibility = 'visible'
        held.current = taken.current
      },
      uncover: () => {
        if (still.current) still.current.style.visibility = 'hidden'
        held.current = null
        showRef.current()
      },
      keep: () => {
        const v = onTop()
        const c = still.current
        const up = c?.style.visibility === 'visible'
        if (!v || !c || (!up && (v.readyState < 2 || !v.videoWidth))) return
        const k = (kept.current ??= { of: document.createElement('canvas'), t: null })
        const [width, height] = up ? [c.width, c.height] : [v.videoWidth, v.videoHeight]
        if (k.of.width !== width || k.of.height !== height) Object.assign(k.of, { width, height })
        k.of.getContext('2d')?.drawImage(up ? c : v, 0, 0, width, height)
        k.t = up ? held.current : v.currentTime
      },
      putKept: () => {
        const c = still.current
        const k = kept.current
        if (!c || !k) return
        if (c.width !== k.of.width || c.height !== k.of.height) Object.assign(c, { width: k.of.width, height: k.of.height })
        c.getContext('2d')?.drawImage(k.of, 0, 0)
        c.style.visibility = 'visible'
        held.current = taken.current = k.t
      },
    }))
    // Its picture is given back as it goes: Safari's engine keeps a canvas's
    // memory (8 MB at 1080p) until it next clears up, which can be long after.
    React.useEffect(() => {
      const c = still.current
      return () => {
        if (c) c.width = c.height = 0
      }
    }, [])
    // The latest side and listener, for the video's own events.
    const latest = React.useRef({ side, onRec })
    React.useEffect(() => {
      latest.current = { side, onRec }
    })
    React.useEffect(() => {
      const v = videoRef.current
      if (!v) return
      const tick = () => {
        const t = held.current ?? (onTop() ?? v).currentTime
        setNow(t)
        const { side: s, onRec: report } = latest.current
        report?.(recordFrame(s, t))
      }
      showRef.current = tick
      // While playing, the map's line moves every frame, not four times a second.
      // (Whichever of its players is up; only its own says when it moves on.)
      let raf = 0
      let last = 0
      const frame = (at: number) => {
        const { side: s, onRec: report } = latest.current
        const t = held.current ?? (onTop() ?? v).currentTime
        report?.(recordFrame(s, t))
        if (shown.current && at - last > 250) {
          last = at
          setNow(t)
        }
        raf = requestAnimationFrame(frame)
      }
      const onPlay = () => {
        cancelAnimationFrame(raf)
        raf = requestAnimationFrame(frame)
      }
      movingRef.current = (on) => (on ? onPlay() : v.paused && cancelAnimationFrame(raf))
      const onStop = () => {
        if (!shown.current) cancelAnimationFrame(raf)
      }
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
    }, [videoRef, src, onTop])
    const sec = (rec: number) => (rec - side.startFrame + side.frameOffset) / (side.fps || 24)
    const lo = lane ? Math.max(0, sec(lane.lo)) : 0
    const hi = lane ? Math.min(dur, sec(lane.hi)) : dur
    const left = hi > lo ? lo : 0
    const right = hi > lo ? hi : dur
    const span = right - left
    const pct = (t: number) => span ? Math.max(0, Math.min(100, (t - left) / span * 100)) : 0
    const visible = (t: number) => t >= left && t < right
    const markStart = React.useRef<{ rec: number; x: number } | null>(null)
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
      setNow(Math.max(0, Math.min(dur || t, t)))
      onBar('move', t)
    }
    const recAt = (t: number) => recordFrame(side, t)
    React.useEffect(() => {
      quiet.current = muted
      const v = videoRef.current
      const top = onTop()
      // The later cut inherits its own audio. Only an explicit change of
      // sound controls can override it, never a late stream URL.
      if (v && (v.dataset.inherited === undefined || lastMute.current !== undefined && lastMute.current !== muted)) {
        const off = muted || v !== top
        if (v.muted !== off) v.muted = off
      }
      for (const x of all()) if (x !== v) x.muted = muted || x !== top
      lastMute.current = muted
    }, [videoRef, all, onTop, muted, src])
    // The frame it's in: parked at its middle, rounding read the next one.
    const rec = recAt(now)
    return (
      <div className={cn('min-w-0 flex-1 overflow-hidden rounded-xl border bg-black', (selected ?? !muted) ? 'border-accent ring-1 ring-accent/50' : 'border-border')} data-selected={selected ?? undefined}>
        <div
          data-stage=""
          data-twin={side.remember ? 'current' : 'previous'}
          data-picture-version={side.remember ? side.versionId ?? undefined : undefined}
          className="relative isolate mx-auto aspect-video max-h-[34vh] w-full bg-black"
          style={stageHeight ? { maxHeight: stageHeight, height: stageHeight } : undefined}
        >
          {side.remember && side.src === undefined && side.versionId ? (
            <WorkspaceVideo videoRef={videoRef} mediaKey={side.assetId + '/' + side.versionId}
              onClick={onClick} className="h-full w-full cursor-pointer object-contain" />
          ) : <video ref={videoRef} playsInline onClick={onClick} className="h-full w-full cursor-pointer object-contain" />}
          {src && Array.from({ length: spares }, (_, i) => (
            <SpareVideo
              key={`${src}-${i}`}
              ref={(v) => {
                spare.current[i] = v
              }}
              src={src}
              level={currentQuality}
              // (The first keeps its sound: it starts with the leader, on the beat.)
              silent={i > 0}
              pieces={pieces}
              onReady={() => onSpare?.()}
              onClick={onClick}
            />
          ))}
          {/* Between its own player and the further ones: should that be faded or
              empty for a moment, what they wait on isn't seen through it. */}
          {spares > 0 && <span className="pointer-events-none absolute inset-0 bg-black" style={{ zIndex: -1 }} />}
          <canvas ref={still} data-still="" className="pointer-events-none absolute inset-0 h-full w-full object-contain" style={{ visibility: 'hidden' }} />
          {note && (
            <span role="status" className="pointer-events-none absolute right-2 top-2 rounded-full bg-black/65 px-2 py-0.5 text-[11px] font-medium text-white backdrop-blur">
              {note}
            </span>
          )}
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
            if (markStart.current) {
              if (Math.abs(e.clientX - markStart.current.x) >= 4)
                onMarkBar?.(markStart.current.rec, recAt(t), 'move')
              return
            }
            if (dragging.current && e.buttons) {
              seek(t)
              setHover(null)
            } else setHover({ t, pct: p * 100 })
          }}
          onPointerLeave={() => setHover(null)}
          onPointerDown={(e) => {
            e.preventDefault()
            e.currentTarget.setPointerCapture(e.pointerId)
            dragSpan.current = { left, span }
            if (e.shiftKey && onMarkBar) {
              markStart.current = { rec: recAt(at(e).t), x: e.clientX }
              setHover(null)
              return
            }
            dragging.current = true
            // The player stops while you drag and plays on after.
            seek(at(e).t)
          }}
          onPointerUp={(e) => {
            const start = markStart.current
            if (start) {
              onMarkBar?.(start.rec, recAt(at(e).t), Math.abs(e.clientX - start.x) >= 4 ? 'end' : 'cancel')
              markStart.current = null
              dragSpan.current = null
              return
            }
            dragSpan.current = null
            dragging.current = false
            onBar('end', 0)
          }}
          onPointerCancel={() => {
            dragSpan.current = null
            if (markStart.current) {
              onMarkBar?.(markStart.current.rec, markStart.current.rec, 'cancel')
              markStart.current = null
              return
            }
            dragging.current = false
            onBar('end', 0)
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
    /** Ganged (fork): where the same picture is in each cut; both move
     *  together, on the same picture. Null: each on its own, and the controls
     *  go to the one last selected. Empty: ganged with no change map. */
    barMarker?: React.RefObject<BarMarker | null>
    windows?: MapWindows | null
    gang?: Sync | null
    /** The same with where each stretch ends, and what it is (lib/twin-links). */
    links?: Link[]
    /** I or O took both cuts to a clip's head or tail (fork): the clip's
     *  stretch in each, so the page can let go of the picked change. */
    onShot?: (ranges: { old: RecRange; new: RecRange }) => void
    /** The pictures' height set by hand (fork, lib/stage-height), px. */
    stageHeight?: number | null
    /** Further players for the cut that follows (lib/twin-relay). */
    spares?: number
  }
>(function TwinPlayer({ from: fromCut, to: toCut, preroll = 2, marks, onRecs, gang = NO_MAP, links, windows, barMarker, onShot, stageHeight, spares: asked }, ref) {
  const spares = asked ?? (isWebKitOnly() ? SPARES : 0)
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
  // The new cut speaks; the old one is quiet until asked.
  const [muteA, setMuteA] = React.useState(true)
  const [muteB, setMuteB] = React.useState(false)
  const ganged = gang !== null
  const [moving, setMoving] = React.useState<TwinState>({ playing: false, active: 'new', shows: { old: 'same', new: 'same' } })
  const playing = moving.playing || ab !== null
  // The latest sides and sound, for the transport to ask at any refresh.
  const sides = React.useRef({ from, to, muteA, muteB })
  React.useLayoutEffect(() => {
    sides.current = { from, to, muteA, muteB }
  })
  // Where the loop starts in each cut, while it's on.
  const looped = React.useRef<Record<Which, [number, number] | null>>({ old: null, new: null })
  const [transport] = React.useState(() => {
    const pane = (w: Which) => (w === 'old' ? a : b).current
    return makeTransport({
      cut: (w) => {
        const video = pane(w)?.video()
        const s = w === 'old' ? sides.current.from : sides.current.to
        return video ? { video, startFrame: s.startFrame, frameOffset: s.frameOffset, fps: s.fps || 24, pictureFps: s.pictureFps } : null
      },
      muted: (w) => (w === 'old' ? sides.current.muteA : sides.current.muteB),
      grab: (w, t, before) => pane(w)?.grab(t, before) ?? false,
      cover: (w) => pane(w)?.cover(),
      uncover: (w) => pane(w)?.uncover(),
      decks: (w) => pane(w)?.decks() ?? [],
      front: (w, i) => pane(w)?.front(i),
      loop: (w) => looped.current[w]?.[0] ?? null,
      loopEnd: (w) => looped.current[w]?.[1] ?? null,
      keep: (w) => pane(w)?.keep(),
      putKept: (w) => pane(w)?.putKept(),
      changed: setMoving,
    })
  })
  const pairs = React.useMemo(() => (gang === null ? null : makeLinks(links, gang)), [gang, links])
  // Which cut has further players: the silent one, in Gang. They're kept while
  // it's let go, so that they're there as it comes back.
  const [spared, setSpared] = React.useState<Which | null>(null)
  const sparing: Which | null = !pairs ? spared : pairs.length < 2 ? null : muteA ? 'old' : muteB ? 'new' : null
  if (sparing !== spared) setSpared(sparing)
  React.useEffect(() => {
    if (pairs) transport.setLinks(pairs, pairs.length > 0)
    transport.setGang(pairs !== null)
  }, [transport, pairs])
  React.useEffect(() => {
    transport.open()
    // The workspace has already attached the playing later cut. setLinks
    // and setGang above run first. Only the transport starts its partner.
    const current = b.current?.video()
    if (current?.dataset.inherited !== undefined) {
      setMuteB(current.muted)
      if (!current.paused) transport.adopt('new')
    }
    return transport.close
  }, [transport])
  const videos = () => [a.current?.video(), b.current?.video()] as const

  const markBar = (side: Which) => barMarker
    ? (start: number, end: number, phase: 'move' | 'end' | 'cancel') => barMarker.current?.(side, start, end, phase)
    : undefined
  const play = (on: boolean) => {
    if (ab) {
      transport.release()
      setAb(null)
    }
    if (on && loop && handMarked) {
      const side = ganged ? transport.leading() : moving.active
      const video = (side === 'old' ? a : b).current?.video()
      const cut = side === 'old' ? from : to
      const range = ranges[side]
      if (video && range) {
        const frame = recordFrame(cut, video.currentTime)
        if (frame < range.in || frame >= range.out) toEdge(false)
      }
    }
    if (on) transport.play()
    else transport.pause()
  }
  const toggle = () => play(!playing)
  // Ganged, a click on either picture plays or pauses both; independent, it
  // selects that cut, and plays or pauses it once it's the one selected.
  const press = (w: Which) => () => {
    if (ganged || ab || moving.active === w) toggle()
    else transport.select(w)
  }
  // Sound from one side at a time; its own button again silences it.
  const hear = (side: 'a' | 'b') => {
    const on = side === 'a' ? muteA : muteB
    setMuteA(side === 'a' ? !on : true)
    setMuteB(side === 'b' ? !on : true)
    transport.select(side === 'a' ? 'old' : 'new')
  }
  const bar = (w: Which) => (phase: 'move' | 'end', t: number) => {
    if (phase === 'end') return transport.scrubEnd()
    if (ab) {
      transport.release()
      setAb(null)
    }
    transport.scrub(w, t)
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
    const [va, vb] = videos()
    const ra = region(from, ranges.old)
    const rb = region(to, ranges.new)
    if (!va || !vb || !ra || !rb) return
    transport.release()
    vb.currentTime = rb[0]
    va.currentTime = ra[0]
    setMuteA(false)
    setMuteB(true)
    setAb('old')
    void va.play().catch(() => {})
  }
  // Loop, and old-then-new, watched every frame while playing (fork). The
  // latest state is read from a ref, so the loop isn't restarted each render.
  const watch = React.useRef({ loop, ab, ra: region(from, ranges.old), rb: region(to, ranges.new) })
  React.useEffect(() => {
    const [ra, rb] = [region(from, ranges.old), region(to, ranges.new)]
    watch.current = { loop, ab, ra, rb }
    looped.current = loop && !ab ? { old: ra, new: rb } : { old: null, new: null }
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
          }
        }
      } else if (looping) {
        // The leader's own stretch, or the selected cut's; the other comes too.
        const w = transport.leading()
        const [v, x] = w === 'old' ? [va, ra] : [vb, rb]
        if (v && x && !v.paused && v.currentTime >= x[1]) transport.again(w, x[0])
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [playing, transport])
  const step = (frames: number) => {
    if (ab) {
      transport.release()
      setAb(null)
    }
    transport.step(frames)
  }
  // The clip a side is on (fork): its stretch in record frames.
  const clipOn = (s: TwinSide, v: HTMLVideoElement | null | undefined): RecRange => {
    if (!v || !s.shots?.length) return null
    const fps = s.fps || 24
    const rec = recordFrame(s, v.currentTime)
    let i = -1
    for (let k = 0; k < s.shots.length && s.shots[k][0] <= rec; k++) i = k
    if (i < 0) return null
    const end = s.shots[i + 1]?.[0] ?? (Number.isFinite(v.duration) ? Math.floor(v.duration * fps) + s.startFrame - s.frameOffset : s.shots[i][0] + 1)
    return { in: s.shots[i][0], out: Math.max(s.shots[i][0] + 1, end) }
  }
  const toEdge = (end: boolean) => {
    setAb(null)
    const [va, vb] = videos()
    // Independent, only the selected cut goes.
    const goes = (w: Which) => ganged || moving.active === w
    let r = ranges
    if (!handMarked) {
      const clips = { old: goes('old') ? clipOn(from, va) : ranges.old, new: goes('new') ? clipOn(to, vb) : ranges.new }
      if (clips.old || clips.new) {
        r = clips
        setRanges(clips)
        setPadded(false)
        onShot?.(clips)
      }
    }
    const at = (s: TwinSide, x: RecRange) => secOf(s, end ? Math.max(x!.in, x!.out - 1) : x!.in) + 0.5 / (s.fps || 24)
    // Each to its own clip's end, ganged too: that's what's being compared.
    transport.put({
      ...(va && r.old && goes('old') ? { old: at(from, r.old) } : {}),
      ...(vb && r.new && goes('new') ? { new: at(to, r.new) } : {}),
    })
  }
  // The lead-in lands on a frame's middle, like every other move.
  const toT = (s: TwinSide, rec: number) => {
    const fps = s.fps || 24
    return (Math.floor(Math.max(0, secOf(s, rec) - preroll) * fps + 1e-6) + 0.5) / fps
  }

  React.useImperativeHandle(ref, () => ({
    go: (oldRec, newRec, start = true, r, exact = false) => {
      setAb(null)
      setHandMarked(false)
      if (r) {
        setRanges(r)
        setPadded(true)
      }
      // Exact (fork): the frame clicked, with no lead-in.
      const at = (s: TwinSide, rec: number) => (exact ? secOf(s, rec) + 0.5 / (s.fps || 24) : toT(s, rec))
      // Taken out of the new cut: only the old one has it to show, so it leads.
      const long = (x: RecRange | undefined) => !!x && x.out > x.in
      const alone: Which | null = r && long(r.old) && !long(r.new) ? 'old' : r && long(r.new) && !long(r.old) ? 'new' : null
      // A frame clicked that only the old cut has: it's the one to see.
      const only = exact && !!pairs?.length && oldRec != null && newRec != null
        && match(pairs, 'old', oldRec).what === 'none' && match(pairs, 'new', newRec).frame !== oldRec
      const by: Which = alone ?? (only || newRec == null ? 'old' : oldRec == null ? 'new' : transport.heard())
      transport.put(
        { ...(oldRec != null ? { old: at(from, oldRec) } : {}), ...(newRec != null ? { new: at(to, newRec) } : {}) },
        ganged ? by : null,
        ganged && (alone !== null || only),
      )
      if (start) transport.play()
    },
    mark: (r) => {
      if (playing) play(false)
      setHandMarked(true)
      setRanges(r)
      setPadded(false)
    },
    setRange: (r) => {
      setHandMarked(false)
      setRanges(r)
      setPadded(true)
    },
    scrub: (oldRec, newRec, by) => {
      setAb(null)
      const at = (s: TwinSide, rec: number) => secOf(s, rec) + 0.5 / (s.fps || 24)
      const w: Which = by ?? (newRec == null ? 'old' : 'new')
      const rec = w === 'old' ? oldRec : newRec
      const its = w === 'old' ? from : to
      // Both lanes at once, not ganged: each where the pointer is in it.
      const too = w === 'old' ? newRec : oldRec
      if (!ganged && too != null) transport.scrub(other(w), at(w === 'old' ? to : from, too), false)
      // From the middle of the map, neither is the one selected by it.
      if (rec != null) transport.scrub(w, at(its, rec), ganged || too == null)
    },
    scrubEnd: () => transport.scrubEnd(),
    isPlaying: () => playing,
  }))

  const shuttle = (dir: 1 | -1) => {
    if (ab) {
      transport.release()
      setAb(null)
    }
    if (dir > 0) transport.forward()
    else transport.back()
  }

  // The same keys as every tool (hooks/use-tool-keys); ↑/↓ are the page's.
  useToolKeys({
    toggle,
    pause: () => play(false),
    back: () => shuttle(-1),
    forward: () => shuttle(1),
    step: (n) => step(n),
    home: () => {
      setAb(null)
      transport.put(ganged ? { old: 0, new: 0 } : { [moving.active]: 0 }, ganged ? transport.heard() : null)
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
        <Pane ref={a} lane={windows?.old} side={from} muted={muteA} onToggleMute={() => hear('a')} onClick={press('old')} note={ab ? null : NOTE[moving.shows.old]} selected={ganged ? null : moving.active === 'old'} range={ranges.old} marks={marks?.old ?? []} showInfo={showInfo} onRec={onRecs && ((r) => onRecs('old', r))} onMarkBar={markBar('old')} onBar={bar('old')} stageHeight={stageHeight} spares={spared === 'old' ? spares : 0} onSpare={transport.look} />
        <Pane ref={b} lane={windows?.new} side={to} muted={muteB} onToggleMute={() => hear('b')} onClick={press('new')} note={ab ? null : NOTE[moving.shows.new]} selected={ganged ? null : moving.active === 'new'} range={ranges.new} marks={marks?.new ?? []} showInfo={showInfo} onRec={onRecs && ((r) => onRecs('new', r))} onMarkBar={markBar('new')} onBar={bar('new')} stageHeight={stageHeight} spares={spared === 'new' ? spares : 0} onSpare={transport.look} />
      </div>
      <div className="mt-2 flex items-center gap-2 px-1 text-xs text-text-tertiary">
        <button
          type="button"
          onClick={toggle}
          className={cn('inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium', 'bg-accent text-white')}
        >
          {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
          {(playing ? 'Pause' : 'Play') + (ganged || ab ? ' both' : moving.active === 'old' ? ' earlier cut' : ' later cut')}
        </button>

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
