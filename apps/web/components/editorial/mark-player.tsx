'use client'

/**
 * The cut with In and Out marks (fork), as in an NLE: play or scrub, press
 * I and O (or the buttons) to mark a stretch, or drag along the bar with
 * Shift held to mark it in one go. The ADR list's lines show on the bar;
 * click one to go to it.
 */
import { useWorkspacePref } from '@/hooks/use-workspace-pref'
import { Related } from '@/components/review/shot-info'
import { TimelineRuler, ReelMarks, type ReelMarker } from './timeline-ruler'
import { PlaybackRetry } from '@/components/review/playback-retry'
import * as React from 'react'
import { FilmOverview } from './film-overview'
import { adjacentRow } from '@/lib/tracker-navigation'
import { useBarPan } from './use-bar-pan'
import { ArrowLeftToLine, ArrowRightToLine, ChevronLeft, ChevronRight, Info, LocateFixed, Loader2, Pause, Play, X, ZoomIn, ZoomOut } from 'lucide-react'
import { usePlayheadMemory } from '@/hooks/use-playhead-memory'
import { playheadKey, rememberedSeconds, useRememberedSeconds } from '@/lib/playhead'
import { streamPath, useAssetStream, useStreamRecovery } from '@/hooks/use-asset-stream'
import { WorkspaceVideo } from './workspace-video'
import { isWebKitOnly } from '@/lib/hls-bandwidth'
import { playbackEngine } from '@/lib/playback-engine'
import { offerExact, onHls } from '@/lib/exact-player'
import { useVideoPlayer } from '@/hooks/use-video-player'
import { detailZoom } from '@/lib/shot-info'
import { ShotTransport, type ShotPreviewProps } from './shot-preview'
import { ZoomSlider } from '@/components/editorial/zoom-slider'
import { HoverFrame } from '@/components/editorial/hover-frame'
import { cn } from '@/lib/utils'
import { pictureTime } from '@/lib/shot-tail'
import { useClipInfo } from '@/lib/clip-info'
import { usePictureRate } from '@/lib/vfx'

export type Marks = { in: number | null; out: number | null }

export interface MarkPlayerHandle {
  seek: (t: number, play?: boolean) => void
  toggle: () => void
  time: () => number
  /** The video's length, seconds (0 until known). */
  duration: () => number
  video: () => HTMLVideoElement | null
  step: (frames: number) => void
  markIn: () => void
  markOut: () => void
  zoomBar: (direction: -1 | 0 | 1) => void
}

/** The tests can keep it on the player it opened with, to compare. */
const keepsPlayer = () => {
  if (process.env.NEXT_PUBLIC_PLAYER_HARNESS !== '1') return false
  try {
    return window.localStorage.getItem('ff-shot-player') === 'keep'
  } catch {
    return false
  }
}

export const MarkPlayer = React.forwardRef<
  MarkPlayerHandle,
  {
    assetId: string
    versionId: string | undefined
    fps: number
    /** Seconds → the video's own timecode. */
    tc: (t: number) => string
    marks: Marks
    onMarks: (m: Marks) => void
    /** The list's lines, drawn on the bar. */
    ranges: { id: string; t_in: number; t_out: number; label: string; detail?: string }[]
    reels?: ReelMarker[]
    picked: string | null
    onPick: (id: string) => void
    entryKind?: 'shot' | 'cue'
    reelTc?: (time: number) => string
    /** Shown beside the marks when both are set (Add line). */
    shotMode?: ShotPreviewProps
    action?: React.ReactNode
    /** Without In and Out (fork): just play, scrub and step (picture sync). */
    noMarks?: boolean
    /** Ranges as thin lines at their start (fork): cut points. */
    ticks?: boolean
    /** A taller picture (fork). */
    tall?: boolean
    /** The picture's height limit, as Tailwind classes, over `tall` (fork). */
    maxHeight?: string
    /** The picture's height set by hand (fork, lib/stage-height), px. */
    stageHeight?: number | null
    /** More about the frame on screen, under its timecode (fork): its clip and source timecode. */
    info?: (t: number) => React.ReactNode
    /** Zoom buttons for the bar (fork): it shows a stretch around the playhead. */
    zoomable?: boolean
    contextLine?: React.ReactNode
    zoomKey?: string
    waveform?: (from: number, length: number) => React.ReactNode
    focusRow?: string | null
    onEdge?: (last: boolean) => void
    /** A stream to play instead of the asset's (fork): a tracker link's. */
    src?: string | null
    /** Where it is now, as it plays or is moved (fork). */
    onTime?: (t: number) => void
    /** Keep the film's place in the universal playhead (fork). Default: on
     *  for the cut's own video, off for a clip shown by its own address. */
    remember?: boolean
    /** False when the page is about to put it somewhere itself. */
    restore?: boolean
  }
>(function MarkPlayer({ assetId, versionId, fps: fpsGiven, tc, marks, onMarks, ranges, reels, picked, onPick, entryKind, reelTc, action, shotMode, noMarks = false, ticks = false, tall = false, maxHeight, stageHeight, info, zoomable = false, zoomKey = 'default', contextLine, focusRow, onEdge, waveform, src: given, onTime, remember, restore = true }, ref) {
  const own = useAssetStream(given === undefined ? streamPath(assetId, versionId) : null)
  const source = given !== undefined ? given : own.url
  // Keep the decoder on ordinary navigation. Only a stalled shot needs a fresh
  // stream, as in Quick Look. The fragment never changes the signed request.
  const [attempt, retry] = React.useReducer((n: number) => n + 1, 0)
  const src = attempt && source ? source.split('#')[0] + '#shot-retry-' + attempt : source
  const recovered = React.useRef<string | null>(null)
  const recoverShot = React.useCallback((key: string) => {
    if (recovered.current === key) return
    recovered.current = key
    retry()
  }, [])
  // The cut's own video at its exact rate (fork): 23.976 where the AAF says
  // "24"; a clip shown in its place at the rate given.
  const fps = usePictureRate(assetId, given === undefined ? versionId : null, fpsGiven)
  // Where you are in the film, shared with the other tools and Review (fork):
  // the cut's own video only, not a clip shown in its place.
  const placeKey = (remember ?? given === undefined) ? playheadKey(assetId, versionId) : null
  React.useEffect(() => { recovered.current = null }, [shotMode?.shot.key, placeKey])
  // Where a change of player opens (below), s.
  const openAt = React.useRef<number | null>(null)
  const startAt = React.useCallback(() => openAt.current ?? (shotMode
    ? Math.max(0, shotMode.shot.start + (shotMode.offset ?? 0) / (shotMode.fps || 24) - (shotMode.pad ?? 0))
    : restore ? rememberedSeconds(placeKey) : null), [restore, placeKey, shotMode])
  // Start row monitors on Quick Look's WebKit path. Keep the choice for
  // the lifetime of this decoder so switching tools never reloads a cut.
  const [steady, setSteady] = React.useState(() =>
    // Toggling steady would tear down Chrome's already exact hls.js decoder.
    isWebKitOnly() && ['cue-sheet', 'adr', 'continuity'].includes(zoomKey) && playbackEngine() !== 'previous')
  // But for the first shot played on purpose: that needs hls.js, to stop on its
  // last frame (lib/exact-player, and below). Once, and never for going to
  // another tool.
  const player = useVideoPlayer(src, { detached: true, startAt, steady })
  const { videoRef } = player
  useStreamRecovery(own, videoRef, player.error)
  usePlayheadMemory(videoRef, placeKey, fps || 24, src, restore && !shotMode)
  const [stage, setStage] = React.useState<HTMLDivElement | null>(null)
  const still = React.useRef<HTMLCanvasElement>(null)
  // What's on screen stays, as a still, until the new one has its picture.
  const change = React.useCallback(async (v: HTMLVideoElement) => {
    const c = still.current
    if (c && v.videoWidth && v.readyState >= 2) {
      c.width = v.videoWidth
      c.height = v.videoHeight
      c.getContext('2d')?.drawImage(v, 0, 0)
      c.style.visibility = 'visible'
    }
    setSteady(false)
    const ok = await onHls(v)
    let n = 0
    const off = () => {
      if (++n < 4) return void requestAnimationFrame(off)
      if (c) c.style.visibility = 'hidden'
    }
    requestAnimationFrame(off)
    return ok
  }, [])
  const shown = !!shotMode
  React.useLayoutEffect(() => {
    const v = videoRef.current
    if (!v || !steady || keepsPlayer()) return
    if (shown) return void change(v)
    return offerExact(v, async (at) => {
      openAt.current = at
      const ok = await change(v)
      openAt.current = null
      return ok
    })
  }, [videoRef, steady, src, shown, change])
  const [at0, setNow] = React.useState(0)
  const [dur, setDur] = React.useState(0)
  // While it loads: the place it's about to open on, not the head of the film.
  const [loaded, setLoaded] = React.useState(false)
  const place = useRememberedSeconds(restore && !loaded ? placeKey : null)
  const now = loaded || place === null ? at0 : place
  // The playhead's timecode: a parked player is at its frame's middle, which
  // a tool that rounds read as the next frame. From just inside its start.
  const readout = (Math.floor(now * (fps || 24) + 1e-6) + 0.1) / (fps || 24)
  const [paused, setPaused] = React.useState(true)
  const [hover, setHover] = React.useState<{ t: number; pct: number } | null>(null)
  const drag = React.useRef<{ from: number; marking: boolean; wasPlaying: boolean } | null>(null)
  const latestOnTime = React.useRef(onTime)
  React.useEffect(() => {
    latestOnTime.current = onTime
  })
  const f1 = 1 / (fps || 24)
  const [showInfo, toggleInfo] = useClipInfo()
  // The bar's zoom (fork): 1 is the whole cut; above it the bar shows a
  // window that long, paged to hold the playhead.
  const [manualLevel, setManualLevel] = useWorkspacePref<number>(zoomKey + ':playbar', 0, 7)
  const [levels, setLevels] = React.useState<Record<string, number>>({})
  const detail = focusRow && focusRow === picked ? ranges.find(r=>r.id === focusRow) : undefined
  const detailKey = detail ? JSON.stringify([assetId, versionId, zoomKey, detail.id]) : zoomKey
  const storedZoom = levels[detailKey] ?? (detail ? detailZoom(dur,detail.t_in,detail.t_out) : 2 ** manualLevel)
  const setZoom = (next: number | ((value: number) => number)) => {
    if (!detail) {
      setManualLevel(prev => Math.log2(Math.max(1, Math.min(128, typeof next === 'number' ? next : next(2 ** prev)))))
      return
    }
    setLevels(prev => {
      const updated = { ...prev, [detailKey]: typeof next === 'number' ? next : next(prev[detailKey] ?? storedZoom) }
      const keys = Object.keys(updated)
      if (keys.length > 64) delete updated[keys[0]]
      return updated
    })
  }
  const zoomLimit = detail ? 4096 : 128
  const zoom = zoomable ? storedZoom : 1
  const viewLen = dur / zoom
  const anchor = detail ? (detail.t_in + detail.t_out - viewLen) / 2 : 0
  const automatic = zoom > 1 && viewLen > 0
    ? Math.max(0, Math.min(dur - viewLen, anchor + Math.floor((now - anchor) / viewLen) * viewLen)) : 0

  const { root, start: viewStart, panned, follow, panTo, aim } = useBarPan(
    JSON.stringify([detailKey, !!shotMode, versionId]), dur, viewLen, automatic, now, zoomable && !shotMode ? dir=>setZoom(z=>Math.max(1,Math.min(zoomLimit,z*2**dir))) : undefined,
  )

  React.useEffect(() => {
    const v = videoRef.current
    if (!v) return
    const tick = () => {
      const time = pictureTime(v)
      setNow(time)
      latestOnTime.current?.(time)
    }
    const meta = () => setDur(Number.isFinite(v.duration) ? v.duration : 0)
    // Already put on its place (usePlayheadMemory). The duration comes first.
    const opened = () => {
      meta()
      setNow(v.currentTime)
      setLoaded(true)
    }
    const play = () => { setPaused(false); follow() }
    const pause = () => setPaused(true)
    if (v.readyState >= 1) { opened(); tick(); setPaused(v.paused) }
    v.addEventListener('timeupdate', tick)
    v.addEventListener('seeked', tick)
    v.addEventListener('loadedmetadata', opened)
    v.addEventListener('durationchange', meta)
    v.addEventListener('play', play)
    v.addEventListener('pause', pause)
    return () => {
      v.removeEventListener('timeupdate', tick)
      v.removeEventListener('seeked', tick)
      v.removeEventListener('loadedmetadata', opened)
      v.removeEventListener('durationchange', meta)
      v.removeEventListener('play', play)
      v.removeEventListener('pause', pause)
    }
  }, [videoRef, src, follow])

  const seek = (t: number, play = false) => {
    const v = videoRef.current
    if (!v) return
    if (!drag.current) follow()
    const to = Math.max(0, Math.min(dur || t, t))
    // The same time again, paused or already on its way there (a
    // double-click's two clicks, fork): nothing to do. Playing, the time has
    // moved on, so it's a real seek back.
    if (!(Math.abs(v.currentTime - to) < 1e-9 && (v.paused || v.seeking))) v.currentTime = to
    setNow(v.currentTime)
    if (play) void v.play().catch(() => {})
  }
  const toggle = () => {
    const v = videoRef.current
    if (!v) return
    if (v.paused) { follow(); void v.play().catch(() => {}) }
    else v.pause()
  }
  // Marks sit on frame starts, like an NLE.
  const onFrame = (t: number) => Math.max(0, Math.round(t / f1) * f1)
  const markIn = () => {
    const t = onFrame(videoRef.current?.currentTime ?? now)
    onMarks({ in: t, out: marks.out !== null && marks.out > t ? marks.out : null })
  }
  const markOut = () => {
    const t = onFrame(videoRef.current?.currentTime ?? now)
    onMarks({ in: marks.in !== null && marks.in < t ? marks.in : null, out: t })
  }
  const step = (frames: number) => {
    const v = videoRef.current
    if (!v) return
    v.pause()
    // The frame on screen is the one the time is in (fork): rounding took a
    // time half a frame in to the next frame, and a step skipped one.
    const shown = Math.floor(v.currentTime / f1 + 1e-6) * f1
    seek(shown + frames * f1 + f1 / 2)
  }
  React.useImperativeHandle(ref, () => ({ seek, toggle, time: () => videoRef.current ? pictureTime(videoRef.current) : 0, duration: () => {
    const d = videoRef.current?.duration
    return d && Number.isFinite(d) ? d : 0
  }, video: () => videoRef.current, step, markIn, markOut,
    zoomBar: (dir: -1 | 0 | 1) => {
      if (!zoomable || shotMode) return
      setZoom(z => dir === 0 ? 1 : Math.max(1, Math.min(zoomLimit, z * 2 ** dir)))
    },
  }))

  const at = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    const p = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width))
    return { p, t: viewStart + p * viewLen }
  }
  const pct = (t: number) => (viewLen ? ((t - viewStart) / viewLen) * 100 : 0)
  // A clock or hover update should only move the playhead and tooltip.
  // Use the latest committed handler even if the same rows survive a switch.
  const pickRef = React.useRef(onPick)
  React.useLayoutEffect(() => { pickRef.current = onPick }, [onPick])
  const detailId = detail?.id
  const inlineShot = !!(shotMode && stage)
  const timelineButtons = React.useMemo(() => {
    if (inlineShot) return null
    const pct = (t: number) => (viewLen ? ((t - viewStart) / viewLen) * 100 : 0)
    const inView = (a: number, b: number) => b >= viewStart && a <= viewStart + viewLen
    return ranges.filter((r) => inView(r.t_in, r.t_out)).map((r) => (
          <button
            key={r.id}
            type="button"
            title={r.label}
            aria-label={r.label}
            data-selected={picked === r.id || undefined}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => pickRef.current(r.id)}
            className={cn(
              detailId === r.id ? 'pointer-events-none' : 'pointer-events-auto',
              ticks
                ? 'absolute inset-y-0.5 w-[2px] -translate-x-1/2'
                : 'absolute inset-y-1 min-w-[3px] rounded-[1px]',
              picked === r.id ? 'bg-amber-300' : ticks ? 'bg-amber-300/60 hover:bg-amber-300' : 'bg-amber-300/45 hover:bg-amber-300/70',
            )}
            style={ticks ? { left: `${pct(r.t_in)}%` } : { left: `${pct(r.t_in)}%`, width: `${Math.max(0.2, pct(r.t_out) - pct(r.t_in))}%` }}
          >
            {!ticks && pct(r.t_out) - pct(r.t_in) >= 6 && (
              <span className="ff-range-label">{r.label}</span>
            )}
          </button>
        ))
  }, [inlineShot, ranges, picked, detailId, ticks, viewStart, viewLen])
  const btn = 'inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs font-medium text-text-secondary hover:bg-white/10 hover:text-text-primary disabled:opacity-40'
  const selectedRange = detail ?? ranges.find(r => r.id === picked)
  const currentRange = selectedRange && selectedRange.t_in <= now && now < selectedRange.t_out
    ? selectedRange : ranges.find(r => r.t_in <= now && now < r.t_out)
  const contextRange = detail ?? currentRange ?? selectedRange
  const frameCount = (r: typeof contextRange) => r && r.t_out > r.t_in
    ? Math.round((r.t_out - r.t_in) / f1) + 'f' : ''
  const currentIndex = entryKind && currentRange ? ranges.indexOf(currentRange) : -1
  const neighbor = (direction: -1 | 1) => {
    const i = adjacentRow(ranges, r => [r.t_in, r.t_out], currentIndex, now, direction)
    // During a seek, position still belongs to the previous shot.
    const row = ranges[i]
    const stepShot = direction < 0 ? shotMode?.onPrev : shotMode?.onNext
    const move = shotMode ? stepShot : row ? () => onPick(row.id) : undefined
    const label = (direction < 0 ? 'Previous ' : 'Next ') + entryKind
    const Icon = direction < 0 ? ChevronLeft : ChevronRight
    return <button type="button" aria-label={label} disabled={!move} title={!shotMode && row ? label + ' · ' + row.label : label}
      onClick={move}
      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-text-secondary hover:bg-bg-hover hover:text-text-primary disabled:opacity-30">
      <Icon size={16} />
    </button>
  }
  const fit = (whole:boolean) => {
    const marked = marks.in !== null && marks.out !== null
    const a = marked ? marks.in : contextRange?.t_in
    const b = marked ? marks.out : contextRange?.t_out
    if (whole || a == null || b == null || b <= a) { setZoom(1); follow(); return }
    aim((a+b)/2)
    setZoom(Math.min(zoomLimit,detailZoom(dur,a,b)))
  }
  const related = given === undefined && versionId && zoomKey !== 'default' ?
    <Related key={assetId+versionId+zoomKey} assetId={assetId} versionId={versionId} seconds={now} pause={()=>videoRef.current?.pause()} /> : null
  const [waves, setWaves] = useWorkspacePref<boolean>(zoomKey + ':waves', true)
  const both = marks.in !== null && marks.out !== null

  return (
    <div ref={root} data-picture-version={versionId}
      style={stageHeight ? { '--ff-stage-width': (stageHeight * 16 / 9) + 'px' } as React.CSSProperties : undefined}
      className="ff-edit-player overflow-hidden rounded-xl border border-border bg-black">
      <div
        data-stage="" ref={setStage}
        className={cn('relative aspect-video w-full bg-black', maxHeight ?? (tall ? 'max-h-[56vh]' : 'max-h-[46vh]'))}
        style={stageHeight ? { maxHeight: stageHeight, height: stageHeight } : undefined}
      >
        {given === undefined && versionId ? (
          <WorkspaceVideo videoRef={videoRef} mediaKey={assetId + '/' + versionId} onClick={toggle}
            className="h-full w-full cursor-pointer object-contain" />
        ) : <video ref={videoRef} playsInline onClick={toggle} className="h-full w-full cursor-pointer object-contain" />}
        <canvas ref={still} data-changeover="" className="pointer-events-none absolute inset-0 h-full w-full object-contain" style={{ visibility: 'hidden' }} />
        {!shotMode && given === undefined && own.retryOpening && <PlaybackRetry key={assetId + '/' + versionId} message={own.openingError} failure={player.error} automatic={!!own.url?.includes("/api/workspace-playback/") || !!own.openingError} retry={own.retryOpening} />}
        {(!src || player.isLoading) && (
          <Loader2 className="absolute left-1/2 top-1/2 h-6 w-6 -translate-x-1/2 -translate-y-1/2 animate-spin text-white/60" />
        )}
        <div className="pointer-events-none absolute left-3 top-3 flex flex-col items-start gap-1">
          <span className="rounded bg-black/65 px-2 py-0.5 font-mono text-[13px] text-white">{tc(readout)}</span>
          {showInfo && info?.(now)}
        </div>
      </div>
      {(contextLine || zoomKey === 'sync' || zoomKey === 'opticals' || zoomKey === 'adr') && (
        <div className="ff-context flex min-w-0 items-center gap-3 bg-bg-secondary px-3 py-1 text-xs text-text-secondary">
          <span className="min-w-0 flex-1 truncate" title={currentRange?.label}>
            {contextLine ?? (currentRange?.label || 'Between entries')}
            {currentRange?.detail && <span className="text-text-tertiary"> · {currentRange.detail}</span>}
          </span>
          {currentRange && !(zoomKey === 'sync' && currentRange === ranges[ranges.length - 1]) &&
            <span className="font-mono">{frameCount(currentRange)}</span>}
          {reelTc && <span className="whitespace-nowrap font-mono" title="Reel timecode">Reel {reelTc(readout)}</span>}
          {related}
        </div>
      )}
      {entryKind && (
        <div className="ff-entry-row ff-shot-nav flex min-w-0 items-center gap-1">
          {neighbor(-1)}
          {neighbor(1)}
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-text-primary">
            {shotMode?.shot.title || contextRange?.label || 'Between entries'}
            {contextRange?.detail && <span className="ml-2 text-xs font-normal text-text-secondary" title={contextRange.detail}>{contextRange.detail}</span>}
          </span>
          {!shotMode && <span className="w-16 shrink-0 text-right font-mono text-xs text-text-secondary">{frameCount(contextRange)}</span>}
          {related}
          {action}
        </div>
      )}
      {shotMode && stage ? (
        <ShotTransport pictureRate={fps} key={attempt} stage={stage} options={shotMode} reelTc={reelTc} player={player}
          videoEl={videoRef.current} src={src ?? null} openingError={own.openingError} retry={!source && own.retryOpening ? own.retryOpening : retry} recover={recoverShot}
          quality={player.qualityLevels.length > 1 && (
            <select aria-label="Shot quality" className="max-w-24 rounded bg-bg-tertiary p-1 text-xs"
              value={player.selectedQuality} onChange={e => player.setQuality(Number(e.target.value))}>
              <option value={-1}>Auto</option>
              {player.qualityLevels.map(q => <option key={q.index} value={q.index}>{q.label}</option>)}
            </select>
          )} />
      ) : <>
      <div className="ff-range-info">
        <div className="flex min-w-0 items-center justify-between gap-3">
          <span className="inline-flex min-w-0 flex-wrap items-baseline gap-x-3 font-mono tabular-nums">
            <span className="text-base text-text-primary" title="Longplay timecode">{tc(readout)}</span>
            {reelTc && <span title="Reel timecode" className="whitespace-nowrap text-xs text-text-secondary"><span className="font-sans">Reel </span>{reelTc(readout)}</span>}
          </span>
          <span className="truncate text-xs text-text-tertiary">{contextRange ? contextRange === currentRange ? 'At playhead' : 'Selected' : 'Timeline'}</span>
        </div>
        {!entryKind && <div className="ff-entry-row flex min-w-0 items-center gap-1">
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-text-primary" title={contextRange?.label}>
            {contextRange?.label || 'Between entries'}
          </span>
          {zoomKey === 'continuity' && related}
        </div>}
        <div className="flex gap-4 font-mono text-xs text-text-secondary">
          <span>{contextRange ? tc(contextRange.t_in) : tc(viewStart)}</span>
          <span>–</span>
          <span>{contextRange ? tc(contextRange.t_out) : tc(viewStart + viewLen)}</span>
        </div>
      </div>
      <div
        style={zoom > 1 ? { marginTop: 20 } : undefined}
        data-waveform={waveform && waves ? true : undefined}
        data-zoom={zoom}
        data-view-start={viewStart}
        className="ff-edit-bar relative h-3 cursor-pointer touch-none select-none bg-white/10 before:absolute before:-inset-y-2 before:inset-x-0 before:content-['']"
        title={['Click to seek · drag to scrub', zoom > 1 && 'Scroll sideways to pan', onEdge && 'I / O for first / last frame', !noMarks && 'Shift-drag to mark In to Out'].filter(Boolean).join(' · ')}
        onPointerMove={(e) => {
          const { p, t } = at(e)
          const d = drag.current
          if (d && e.buttons) {
            if (d.marking) onMarks({ in: onFrame(Math.min(d.from, t)), out: onFrame(Math.max(d.from, t)) })
            seek(t)
            setHover(null)
          } else setHover({ t, pct: p * 100 })
        }}
        onPointerLeave={() => setHover(null)}
        onPointerDown={(e) => {
          e.preventDefault()
          e.currentTarget.setPointerCapture(e.pointerId)
          const { t } = at(e)
          // Playing carries on from where you let go (fork); paused stays paused.
          const v = videoRef.current
          drag.current = { from: t, marking: e.shiftKey && !noMarks, wasPlaying: !!v && !v.paused }
          v?.pause()
          seek(t)
        }}
        onPointerUp={() => {
          if (drag.current?.wasPlaying) void videoRef.current?.play().catch(() => {})
          drag.current = null
        }}
        onPointerCancel={() => {
          drag.current = null
        }}
      >
        {zoom > 1 && <TimelineRuler fit={fit} start={viewStart} span={viewLen} fps={fps} tc={tc} />}
        <HoverFrame src={src} time={hover?.t ?? null} pct={hover?.pct ?? 0} label={hover ? tc(hover.t) : undefined} />
        {/* Clipped to the bar, so a zoomed bar hides what's outside it. */}
        <div className="pointer-events-none absolute -inset-y-1 inset-x-0 overflow-hidden">
        {/* The picked cut's stretch (fork): with ticks, from its cut to the next. */}
        {ticks && (() => {
          const r = selectedRange
          if (!r || r.t_out <= r.t_in || r.t_out < viewStart || r.t_in > viewStart + viewLen) return null
          return (
            <div
              className="pointer-events-none absolute inset-y-1 bg-amber-300/30 ring-1 ring-inset ring-amber-300/60"
              style={{ left: `${pct(r.t_in)}%`, width: `${Math.max(0.2, pct(r.t_out) - pct(r.t_in))}%` }}
            />
          )
        })()}
        {/* The list's lines */}
        {timelineButtons}
        <ReelMarks reels={reels} start={viewStart} span={viewLen}/>
        {waveform && waves && viewLen > 0 && (
          <div data-cue-wave="" className="pointer-events-none absolute inset-x-0 bottom-1 h-9 bg-black/35">
            {waveform(viewStart, viewLen)}
          </div>
        )}
        {/* The marked stretch */}
        {marks.in !== null && (
          <div
            className="pointer-events-none absolute inset-y-1 bg-accent/45"
            style={{ left: `${pct(marks.in)}%`, width: `${Math.max(0, pct(marks.out ?? now) - pct(marks.in))}%` }}
          />
        )}
        {marks.in !== null && <div className="pointer-events-none absolute inset-y-0 w-0.5 bg-accent" style={{ left: `${pct(marks.in)}%` }} />}
        {marks.out !== null && <div className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-full bg-accent" style={{ left: `${pct(marks.out)}%` }} />}
        <div className="pointer-events-none absolute inset-y-0 w-px bg-white" style={{ left: `${pct(now)}%` }} />
        </div>
      </div>
      {/* Where the zoomed bar is in the whole cut. */}
      {zoom > 1 && dur > 0 && (
        <FilmOverview duration={dur} span={viewLen} start={viewStart} time={now}
          ranges={ranges} tc={tc} pan={panTo} follow={follow} />
      )}
      <div data-edge-controls={onEdge ? true : undefined} className="ff-edit-controls flex flex-wrap items-center gap-1 bg-bg-secondary px-2 py-1.5">
        <button type="button" className={btn} onClick={() => step(-1)} title="Back a frame (←)">
          <ChevronLeft className="h-4 w-4" />
        </button>
        <button type="button" className={btn} onClick={toggle} title="Play / pause (Space)">
          {paused ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
        </button>
        <button type="button" className={btn} onClick={() => step(1)} title="Forward a frame (→)">
          <ChevronRight className="h-4 w-4" />
        </button>
        {onEdge && <>
          <button type="button" className={btn} title="First frame (I)" disabled={!contextRange} onClick={() => onEdge(false)}>
            <ArrowLeftToLine className="h-4 w-4" />
          </button>
          <button type="button" className={btn} title="Last frame (O)" disabled={!contextRange} onClick={() => onEdge(true)}>
            <ArrowRightToLine className="h-4 w-4" />
          </button>
        </>}
        {!noMarks && (
        <>
        <span className="mx-1 h-5 w-px bg-border" />
        <button type="button" className={cn(btn, marks.in !== null && 'text-accent')} onClick={markIn} title="Mark In here (I)">
          In <kbd className="rounded bg-white/10 px-1 font-mono text-[10px]">I</kbd>
        </button>
        <button type="button" className={cn(btn, marks.out !== null && 'text-accent')} onClick={markOut} title="Mark Out here (O)">
          Out <kbd className="rounded bg-white/10 px-1 font-mono text-[10px]">O</kbd>
        </button>
        <span className="font-mono text-xs text-text-secondary">
          {marks.in !== null ? tc(marks.in) : '--:--:--:--'} → {marks.out !== null ? tc(marks.out) : '--:--:--:--'}
          {both && <span className="ml-2 text-text-tertiary">{(marks.out! - marks.in!).toFixed(1)}s</span>}
        </span>
        {(marks.in !== null || marks.out !== null) && (
          <button type="button" className={btn} onClick={() => onMarks({ in: null, out: null })} title="Clear the marks">
            <X className="h-3.5 w-3.5" />
          </button>
        )}
        </>
        )}
        {info && (
          <button type="button" className={cn(btn, showInfo && 'text-accent')} onClick={toggleInfo} aria-pressed={showInfo} title="Show the clip and its source timecode on the picture">
            <Info className="h-4 w-4" /> Clip info
          </button>
        )}
        {!entryKind && action}
        {waveform && <button type="button" className={cn(btn, waves && 'text-accent')} aria-pressed={waves}
          aria-label="Cue waveform" title="Toggle cue waveform" onClick={()=>setWaves(value=>!value)}>
          <svg aria-hidden="true" width="15" height="16" viewBox="0 0 16 16" stroke="currentColor" strokeWidth="1.5"><path d="M2 6v4m3-7v10M8 1v14m3-11v8m3-6v4"/></svg>
        </button>}
        {zoomable && (
          <div className="ff-playbar-zoom ml-auto flex max-w-full shrink-0 items-center gap-1">
            {(zoom > 1 || onEdge) && <button type="button" className={cn(btn, panned && 'text-accent')} disabled={!panned} onClick={follow} title="Return to playhead" aria-label="Return to playhead">
              <LocateFixed className="h-4 w-4" />
            </button>}
            <button type="button" className={btn} onClick={() => setZoom((z) => Math.max(1, z / 2))} disabled={zoom <= 1} title="Zoom the bar out (−)" aria-label="Zoom the bar out">
              <ZoomOut className="h-4 w-4" />
            </button>
            <button type="button" className={cn(btn, 'min-w-[2.5rem] justify-center font-mono')} onClick={() => setZoom(1)} title="The whole cut">
              {Number(zoom.toFixed(1))}×
            </button>
            <ZoomSlider label="Zoom the playbar" max={Math.log2(zoomLimit)} value={Math.log2(zoom)} onChange={level => setZoom(2 ** level)} />
            <button type="button" className={btn} onClick={() => setZoom((z) => Math.min(zoomLimit, z * 2))} disabled={zoom >= zoomLimit} title="Zoom the bar in (+)" aria-label="Zoom the bar in">
              <ZoomIn className="h-4 w-4" />
            </button>
          </div>
        )}
      </div>
      </>}
    </div>
  )
})
