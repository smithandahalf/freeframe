'use client'

/**
 * The change map (fork): both cuts drawn across the whole page, the earlier
 * one above, the later one below, each with its shots, every change marked on
 * each and joined between them, coloured by what happened (added, removed,
 * replaced, trimmed, moved). Click a change to go to it. Zoom draws both
 * lanes close up (±2 min to ±10 s) around what's in focus: where you
 * pointed, a marked stretch, the picked change, or the players.
 *
 * Drag along it to scrub (fork): along the earlier cut's lane to move that
 * player, along the later one's to move that one, in the space between to
 * move both. Each player's place is drawn on its lane.
 */
import { useWorkspacePref } from '@/hooks/use-workspace-pref'
import * as React from 'react'
import type { CutDiff, DiffChange, DiffKind } from '@/lib/cut-diff'
import { cn } from '@/lib/utils'
import type { HeadsStore } from '@/lib/play-heads'
import { newToOld, oldToNew } from '@/lib/gang'
import { useToolKeys } from '@/hooks/use-tool-keys'
import { isSideways, useNoBackSwipe } from '@/lib/no-back-swipe'
import { ZoomSlider } from '@/components/editorial/zoom-slider'
import { ChevronDown } from 'lucide-react'

const COLOR: Record<DiffKind, string> = {
  added: '#34d399',
  removed: '#f87171',
  replaced: '#fbbf24',
  trimmed: '#38bdf8',
  moved: '#a78bfa',
} as Record<DiffKind, string>

const LANE = 26
const GAP = 46
const H = LANE * 2 + GAP
const W = 1000
/** Zoom steps (fork): seconds either side of what's in focus; 0 is the
 *  whole cut. */
const HALVES = [0, 120, 60, 30, 10]
const HALF_LABEL = ['Whole cut', '±2 min', '±1 min', '±30 s', '±10 s']
/** Seconds either side at zoom `z` (fork): 0 the whole cut, the whole
 *  numbers the notches, smooth in between (on a log scale). */
function halfAt(z: number, wholeHalf: number) {
  const pts = [wholeHalf, ...HALVES.slice(1)]
  const zz = Math.max(0, Math.min(pts.length - 1, z))
  const i = Math.min(pts.length - 2, Math.floor(zz))
  const t = zz - i
  const a = Math.max(0.5, pts[i])
  const b = Math.max(0.5, pts[i + 1])
  return Math.exp(Math.log(a) + (Math.log(b) - Math.log(a)) * t)
}
const secs = (s: number) => (s >= 90 ? `±${(s / 60).toFixed(1)} min` : `±${Math.round(s)} s`)

type Lane = { lo: number; hi: number }

export type MapWindows = { old: Lane; new: Lane }

type Marked = { old: [number, number] | null; new: [number, number] | null }
export type BarMarker = (side: 'old' | 'new', start: number, end: number, phase: 'move' | 'end' | 'cancel') => void

type MapProps = {
  barMarker?: React.RefObject<BarMarker | null>
  onWindows?: (windows: MapWindows | null) => void
  data: CutDiff
  shown: DiffChange[]
  picked: DiffChange | null
  onPick: (c: DiffChange) => void
  /** A single click on a change (fork): it's picked, and the players play
   *  from the frame clicked in each cut. Without it, a click is onPick. */
  onPickAt?: (c: DiffChange, at: { old: number | null; new: number | null }) => void
  /** Each player's record frame, drawn on its lane (fork). */
  heads?: HeadsStore
  /** Dragging along the map (fork): the record frame under the pointer in
   *  each cut it moves (null: leave that one). */
  onScrub?: (oldRec: number | null, newRec: number | null, by?: 'old' | 'new') => void
  /** The scrub is over (fork): the players play on if they were playing. */
  onScrubEnd?: () => void
  /** A stretch marked on the map (fork): Shift-drag, or drag with Mark on.
   *  [in, out) record frames in each cut it covers. */
  onMark?: (old: [number, number] | null, nu: [number, number] | null) => void
  /** The marked stretch let go (fork): Mark turned off. */
  onUnmark?: () => void
  /** A double-click off any change (fork): the shot there, in each cut it
   *  reaches, to pick and play like a change. */
  onPickShot?: (at: { old: number | null; new: number | null }) => void
  /** A shot picked that isn't a change (fork), record frames: outlined. */
  shotPicked?: { old: [number, number] | null; new: [number, number] | null } | null
  /** Changes when the page wants the picked change zoomed in on (fork): a
   *  row clicked in the list, ↑/↓. */
  zoomTick?: number
  /** Gang, when the page holds it (fork): the players' own bars follow it. */
  gang?: boolean
  onGang?: (on: boolean) => void
}

/** Nothing to draw without the cuts' spans (an older server). */
const FOLD_KEY = 'ff:change-map-folded'

/** Whether the change map is folded away (fork), remembered on this browser. */
function useFolded(): [boolean, (v: boolean) => void] {
  const [folded, set] = React.useState(() => {
    try {
      return typeof window !== 'undefined' && window.localStorage.getItem(FOLD_KEY) === '1'
    } catch {
      return false
    }
  })
  const change = (v: boolean) => {
    set(v)
    try {
      window.localStorage.setItem(FOLD_KEY, v ? '1' : '0')
    } catch {
      // A private window: folded for now only.
    }
  }
  return [folded, change]
}

export function ChangeMap(props: MapProps) {
  if (!props.data.map) return null
  return <ChangeMapBody {...props} />
}

function ChangeMapBody({
  data,
  shown,
  picked,
  onPick,
  onPickAt,
  heads,
  onScrub,
  onScrubEnd,
  onMark,
  barMarker,
  onUnmark,
  onPickShot,
  shotPicked,
  onWindows,
  zoomTick = 0,
  gang: gangProp,
  onGang,
}: MapProps) {
  // Zoom (fork): a step of HALVES, around (first that applies) where you
  // pointed (⌘-scroll, pinch, the strip), the stretch you marked, the picked
  // change, or where the players are.
  const [level, setLevel] = useWorkspacePref<number>('changes:zoom', 0, HALVES.length - 1)
  const [custom, setCustom] = React.useState<{ old: number | null; new: number } | null>(null)
  const pinch = React.useRef<{ pts: Map<number, { x: number; y: number }>; d0: number | null }>({ pts: new Map(), d0: null })
  const wheelAcc = React.useRef(0)
  const wrapRef = React.useRef<HTMLDivElement>(null)
  const wheelRef = React.useRef<(e: WheelEvent) => void>(() => {})
  // Folded away (fork): just its title, with an arrow to open it again.
  const [folded, setFolded] = useFolded()
  React.useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const on = (e: WheelEvent) => wheelRef.current(e)
    el.addEventListener('wheel', on, { passive: false })
    return () => el.removeEventListener('wheel', on)
  }, [folded])
  // Ganged (fork): moving one cut moves the other to the same picture, by
  // the shots the two share. Off: each lane moves its own cut.
  const [gangOwn, setGangOwn] = React.useState(true)
  const gang = gangProp ?? gangOwn
  const setGang = (f: (g: boolean) => boolean) => (onGang ? onGang(f(gang)) : setGangOwn(f))
  const [markMode, setMarkMode] = React.useState(false)
  const [committed, setMarked] = React.useState<Marked | null>(null)
  const [draft, setDraft] = React.useState<Marked | null>(null)
  const marked = draft ?? committed
  // Keep exact bounds, including asymmetric windows clipped by the cut ends.
  const [pinned, pin] = React.useState<(MapWindows & { level: number }) | null>(null)
  if (pinned && level !== pinned.level) pin(null)
  const suppressPick = React.useRef(false)
  // A change picked in the list: zoom in on it (adjusting state while
  // rendering, when the signal changes, rather than in an effect).
  const [seenTick, setSeenTick] = React.useState(zoomTick)
  if (zoomTick !== seenTick) {
    pin(null)
    setDraft(null)
    setSeenTick(zoomTick)
    setCustom(null)
    setMarked(null)
    setLevel((l) => (l === 0 ? 3 : l))
  }
  const svgRef = React.useRef<SVGSVGElement>(null)
  // A press that moves is a scrub (or a mark); one that doesn't is a click (pick).
  const press = React.useRef<{ x: number; y: number; moved: boolean; marking: boolean; from: { old: number | null; new: number | null } | null } | null>(null)
  const noHeads = React.useCallback(() => () => {}, [])
  const live = React.useSyncExternalStore(heads?.subscribe ?? noHeads, () => heads?.get() ?? null, () => null)
  // While dragging, the lines follow the pointer at once; the players catch up.
  const [dragHead, setDragHead] = React.useState<{ old: number | null; new: number | null } | null>(null)
  const shownHeads = dragHead ? { old: dragHead.old ?? live?.old ?? null, new: dragHead.new ?? live?.new ?? null } : live
  const map = data.map!
  const fpsOld = data.from.fps || 24
  const fpsNew = data.to.fps || 24
  const oldAt = (c: DiffChange) => (c.old ? [c.old.rec_in, c.old.rec_out] : [c.at - (c.shift || 0), c.at - (c.shift || 0)])
  const newAt = (c: DiffChange) => (c.new ? [c.new.rec_in, c.new.rec_out] : [c.at, c.at])

  const whole = (span: number[]): Lane => ({ lo: span[0], hi: Math.max(span[0] + 1, span[1]) })
  const sync = data.sync
  const canGang = !!sync?.length
  const ganged = gang && canGang
  const mid = (r: number[]) => (r[0] + r[1]) / 2
  const zoomed = level > 0.001
  const wholeHalfOld = (map.old.span[1] - map.old.span[0]) / fpsOld / 2
  const wholeHalfNew = (map.new.span[1] - map.new.span[0]) / fpsNew / 2
  let laneOld = whole(map.old.span)
  let laneNew = whole(map.new.span)
  if (zoomed) {
    const hOld = halfAt(level, wholeHalfOld) * fpsOld
    const hNew = halfAt(level, wholeHalfNew) * fpsNew
    let cNew: number
    let cOld: number
    let fitOld = 0
    let fitNew = 0
    if (custom) {
      cNew = custom.new
      cOld = custom.old ?? (ganged ? newToOld(sync, cNew) ?? cNew : map.old.span[0] + ((cNew - map.new.span[0]) / Math.max(1, map.new.span[1] - map.new.span[0])) * (map.old.span[1] - map.old.span[0]))
    } else if (committed && (committed.new || committed.old)) {
      cNew = committed.new ? mid(committed.new) : ganged ? oldToNew(sync, mid(committed.old!)) ?? map.new.span[0] : map.new.span[0]
      cOld = committed.old ? mid(committed.old) : ganged ? newToOld(sync, cNew) ?? map.old.span[0] : map.old.span[0]
      fitNew = committed.new ? (committed.new[1] - committed.new[0]) * 0.6 : 0
      fitOld = committed.old ? (committed.old[1] - committed.old[0]) * 0.6 : 0
    } else if (picked) {
      cNew = mid(newAt(picked))
      cOld = mid(oldAt(picked))
      fitNew = (newAt(picked)[1] - newAt(picked)[0]) * 0.75
      fitOld = (oldAt(picked)[1] - oldAt(picked)[0]) * 0.75
    } else {
      // Where the players are, a page at a time so the map isn't always moving.
      const page = (f: number, span: number[], h: number) => span[0] + Math.floor((f - span[0]) / (2 * h)) * 2 * h + h
      cNew = page(live?.new ?? map.new.span[0], map.new.span, hNew)
      cOld = ganged ? newToOld(sync, cNew) ?? map.old.span[0] : page(live?.old ?? map.old.span[0], map.old.span, hOld)
    }
    const lane = (c: number, h: number, span: number[]): Lane => ({ lo: Math.max(span[0], c - h), hi: Math.min(span[1], c + h) })
    laneOld = lane(cOld, Math.max(hOld, fitOld), map.old.span)
    laneNew = lane(cNew, Math.max(hNew, fitNew), map.new.span)
  }
  if (pinned && level === pinned.level) {
    laneOld = pinned.old
    laneNew = pinned.new
  }
  // Both player bars use the map's actual record-frame windows, including
  // different edit lengths, selected ranges, and off-centre zoom.
  const linked = ganged && zoomed && !folded
  const {lo: ol, hi: oh} = laneOld
  const {lo: nl, hi: nh} = laneNew
  React.useLayoutEffect(() => {
    onWindows?.(linked ? { old: {lo: ol, hi: oh}, new: {lo: nl, hi: nh} } : null)
  }, [onWindows, linked, ol, oh, nl, nh])
  const x = (f: number, l: Lane) => ((f - l.lo) / (l.hi - l.lo)) * W
  const inView = (r: number[], l: Lane) => r[1] >= l.lo && r[0] <= l.hi

  // Shot boundaries as one path per lane: a feature has a thousand of them.
  const ticks = (cuts: number[], l: Lane, y: number) =>
    cuts
      .filter((f) => f >= l.lo && f <= l.hi)
      .map((f) => `M${x(f, l).toFixed(1)} ${y}V${y + LANE}`)
      .join('')

  const yOld = 0
  const yNew = LANE + GAP
  const minW = zoomed ? 2 : 1.5

  // The frame under the pointer in each cut it reaches (the picture itself:
  // the labels beside it don't count).
  const framesAt = (e: { clientX: number; clientY: number }) => {
    const r = svgRef.current?.getBoundingClientRect()
    if (!r) return { old: null, new: null, by: undefined }
    const fx = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width))
    const fy = ((e.clientY - r.top) / r.height) * H
    const lane = fy < LANE + GAP * 0.25 ? 'old' : fy > LANE + GAP * 0.75 ? 'new' : 'both'
    const at = (l: Lane) => Math.round(l.lo + fx * (l.hi - l.lo))
    if (lane === 'old') {
      const o = at(laneOld)
      return { old: o, new: ganged ? oldToNew(sync, o) : null, by: 'old' as const }
    }
    const n = at(laneNew)
    return { old: ganged ? newToOld(sync, n) : lane === 'both' ? at(laneOld) : null, new: n, by: lane === 'new' ? ('new' as const) : undefined }
  }
  useNoBackSwipe()
  // = − 0 zoom the map, as every tool's bar (hooks/use-tool-keys).
  useToolKeys({
    zoomIn: () => setLevel((l) => (l < 0.001 ? 3 : Math.min(HALVES.length - 1, Math.floor(l + 1e-6) + 1))),
    zoomOut: () => setLevel((l) => Math.max(0, Math.ceil(l - 1e-6) - 1)),
    zoomWhole: () => {
      setLevel(0)
      setCustom(null)
    },
  })
  const scrubAt = (e: React.PointerEvent) => {
    if (!onScrub) return
    const f = framesAt(e)
    // Ganged, the other line is where the other player really goes.
    setDragHead(ganged ? { old: f.by === 'old' ? f.old : null, new: f.by === 'old' ? null : f.new } : f)
    onScrub(f.old, f.new, f.by)
  }
  type Point = { old: number | null; new: number | null }
  const markTo = (from: Point, to: Point, finish: boolean) => {
    const span = (a: number | null, b: number | null): [number, number] | null =>
      a === null || b === null ? null : [Math.min(a, b), Math.max(a, b) + 1]
    const next = { old: span(from.old, to.old), new: span(from.new, to.new) }
    if (zoomed && !pinned) pin({ old: laneOld, new: laneNew, level })
    if (!finish) return setDraft(next)
    setDraft(null)
    if (!next.old && !next.new) return
    setMarked(next)
    setCustom(null)
    onMark?.(next.old, next.new)
  }
  React.useImperativeHandle(barMarker ?? null, (): BarMarker => (side, start, end, phase) => {
    if (phase === 'cancel') return setDraft(null)
    const point = (frame: number) => side === 'old'
      ? { old: frame, new: ganged ? oldToNew(sync, frame) : null }
      : { old: ganged ? newToOld(sync, frame) : null, new: frame }
    markTo(point(start), point(end), phase === 'end')
  })
  function clearRange() {
    setDraft(null)
    setMarked(null)
    setMarkMode(false)
    onUnmark?.()
  }
  // Zoom in or out at a point on the map (fork): ⌘-scroll, a pinch.
  const zoomAt = (clientX: number, dir: 1 | -1) => {
    const r = svgRef.current?.getBoundingClientRect()
    if (!r) return
    const fx = Math.max(0, Math.min(1, (clientX - r.left) / r.width))
    const n = Math.round(laneNew.lo + fx * (laneNew.hi - laneNew.lo))
    const o = ganged ? newToOld(sync, n) : Math.round(laneOld.lo + fx * (laneOld.hi - laneOld.lo))
    pin(null)
    setCustom({ new: n, old: o })
    setLevel((l) => (dir > 0 ? (l < 0.001 ? 2 : Math.min(HALVES.length - 1, Math.floor(l + 1e-6) + 1)) : Math.max(0, Math.ceil(l - 1e-6) - 1)))
  }
  // Pan with the strip under a zoomed map.
  const panTo = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    const fx = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width))
    const n = Math.round(map.new.span[0] + fx * (map.new.span[1] - map.new.span[0]))
    pin(null)
    setCustom({ new: n, old: ganged ? newToOld(sync, n) : null })
  }
  React.useEffect(() => {
    wheelRef.current = (e: WheelEvent) => {
      // Scrolling sideways moves a zoomed map along the cut (fork), as the
      // strip under it does.
      const side = e.shiftKey ? e.deltaY : e.deltaX
      if (!(e.metaKey || e.ctrlKey) && isSideways(e)) {
        // Never "back" a page (Mac swipe), zoomed or not.
        e.preventDefault()
        if (!zoomed) return
        const r = svgRef.current?.getBoundingClientRect()
        if (!r) return
        const perPx = (laneNew.hi - laneNew.lo) / r.width
        const c = (laneNew.lo + laneNew.hi) / 2 + side * perPx
        const n = Math.max(map.new.span[0], Math.min(map.new.span[1], Math.round(c)))
        pin(null)
        setCustom({ new: n, old: ganged ? newToOld(sync, n) : null })
        return
      }
      if (!(e.metaKey || e.ctrlKey)) return
      e.preventDefault()
      wheelAcc.current += e.deltaY
      if (Math.abs(wheelAcc.current) < 40) return
      zoomAt(e.clientX, wheelAcc.current < 0 ? 1 : -1)
      wheelAcc.current = 0
    }
  })
  const head = (f: number | null | undefined, l: Lane, y: number) =>
    f == null || f < l.lo || f > l.hi ? null : (
      <line x1={x(f, l)} x2={x(f, l)} y1={y - 3} y2={y + LANE + 3} stroke="#fff" strokeWidth={2} vectorEffect="non-scaling-stroke" pointerEvents="none" />
    )

  // The shot a head is in: from the cut before it to the cut after.
  const shotLit = (cuts: number[], span: number[], at: number | null | undefined, lane: Lane, y: number) => {
    if (at == null) return null
    let lo = span[0]
    let hi = span[1]
    for (const c of cuts) {
      if (c <= at) lo = c
      else {
        hi = c
        break
      }
    }
    if (!inView([lo, hi], lane)) return null
    const x0 = x(lo, lane)
    const x1 = Math.max(x0 + 2, x(hi, lane))
    return (
      <rect x={x0} y={y} width={x1 - x0} height={LANE} fill="rgba(255,255,255,0.13)" stroke="rgba(255,255,255,0.35)"
        strokeWidth={1} vectorEffect="non-scaling-stroke" pointerEvents="none" />
    )
  }
  const fold = (
    <button
      type="button"
      onClick={() => setFolded(!folded)}
      aria-expanded={!folded}
      className="inline-flex items-center gap-1 font-medium text-text-secondary hover:text-text-primary"
      title={folded ? 'Show the change map' : 'Fold the change map away'}
    >
      <ChevronDown className={cn('h-3.5 w-3.5 transition-transform', folded && '-rotate-90')} /> Change map
    </button>
  )
  if (folded) {
    return <div className="mt-2 rounded-xl border border-border bg-bg-secondary px-3 py-1.5 text-[11px] print:hidden">{fold}</div>
  }
  return (
    <div className="mt-2 rounded-xl border border-border bg-bg-secondary px-3 pb-2 pt-1.5 print:hidden">
      <div className="mb-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-text-tertiary">
        {fold}
        {onScrub && <span className="max-sm:hidden">{onMark ? 'drag to scrub · Shift-drag to mark a stretch' : 'drag along it to scrub'}</span>}
        {(Object.keys(COLOR) as DiffKind[]).map((k) => (
          <span key={k} className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-sm" style={{ background: COLOR[k] }} />
            {k}
          </span>
        ))}
        <span className="flex-1" />
        {onScrub && canGang && (
          <button
            type="button"
            onClick={() => setGang((g) => !g)}
            aria-pressed={ganged}
            title="Ganged: both cuts play and move together, on the same picture. Off: each on its own; click a picture to choose which one the controls work."
            className={cn('rounded-md border border-border px-2 py-0.5', ganged ? 'bg-accent-muted text-accent' : 'hover:text-text-primary')}
          >
            Gang
          </button>
        )}
        {onMark && <button type="button" disabled={!committed} onClick={clearRange}
          className="rounded-md border border-border px-2 py-0.5 hover:bg-bg-hover disabled:opacity-40">Clear range</button>}
        {onMark && (
          <button
            type="button"
            onClick={() => {
              // Off again: the stretch marked goes too (fork).
              if (markMode && marked) {
                setMarked(null)
                onUnmark?.()
              }
              setMarkMode((m) => !m)
            }}
            aria-pressed={markMode}
            title="Drag to mark a stretch to loop, or to play old then new (Shift-drag does it too)"
            className={cn('rounded-md border border-border px-2 py-0.5', markMode ? 'bg-accent-muted text-accent' : 'hover:text-text-primary')}
          >
            Mark
          </button>
        )}
        <div className="inline-flex items-center rounded-md border border-border p-0.5">
          <button type="button" onClick={() => { setLevel(0); setCustom(null) }} className={cn('rounded px-2 py-0.5', !zoomed ? 'bg-bg-hover text-text-primary' : 'hover:text-text-primary')}>
            Whole cut
          </button>
          <button type="button" onClick={() => setLevel((l) => Math.max(0, Math.ceil(l - 1e-6) - 1))} disabled={!zoomed} aria-label="Zoom out" className="rounded px-1.5 py-0.5 hover:text-text-primary disabled:opacity-40">
            −
          </button>
          <span
            className={cn('min-w-[3.5rem] px-1 text-center', zoomed && 'text-text-primary')}
            title="Zoomed around where you pointed, the stretch you marked, the picked change, or where the players are. ⌘-scroll or pinch on the map to zoom there."
          >
            {!zoomed ? 'Zoom' : Math.abs(level - Math.round(level)) < 0.02 ? HALF_LABEL[Math.round(level)] : secs(halfAt(level, wholeHalfNew))}
          </span>
          <button type="button" onClick={() => setLevel((l) => (l < 0.001 ? 3 : Math.min(HALVES.length - 1, Math.floor(l + 1e-6) + 1)))} disabled={level >= HALVES.length - 1 - 0.001} aria-label="Zoom in" className="rounded px-1.5 py-0.5 hover:text-text-primary disabled:opacity-40">
            +
          </button>
        </div>
        <ZoomSlider value={level} max={HALVES.length - 1} onChange={setLevel} label={ganged ? 'Zoom the change map and both players' : 'Zoom the change map'} />
      </div>
      <div
        ref={wrapRef}
        className={cn('flex gap-2', onScrub && 'touch-none select-none')}
        onPointerDown={(e) => {
          suppressPick.current = false
          // Two fingers: a pinch, not a scrub.
          if (e.pointerType === 'touch') {
            pinch.current.pts.set(e.pointerId, { x: e.clientX, y: e.clientY })
            if (pinch.current.pts.size === 2) {
              const [a, b] = [...pinch.current.pts.values()]
              pinch.current.d0 = Math.hypot(a.x - b.x, a.y - b.y)
              setDraft(null)
              press.current = null
              setDragHead(null)
              return
            }
          }
          const marking = !!onMark && (markMode || e.shiftKey)
          if (marking) {
            e.preventDefault()
            e.currentTarget.setPointerCapture(e.pointerId)
            suppressPick.current = true
          }
          press.current = { x: e.clientX, y: e.clientY, moved: false, marking, from: marking ? framesAt(e) : null }
        }}
        onPointerMove={(e) => {
          if (pinch.current.pts.has(e.pointerId)) pinch.current.pts.set(e.pointerId, { x: e.clientX, y: e.clientY })
          if (pinch.current.pts.size >= 2 && pinch.current.d0) {
            const [a, b] = [...pinch.current.pts.values()]
            const d = Math.hypot(a.x - b.x, a.y - b.y)
            const ratio = d / pinch.current.d0
            if (ratio > 1.3 || ratio < 0.77) {
              zoomAt((a.x + b.x) / 2, ratio > 1 ? 1 : -1)
              pinch.current.d0 = d
            }
            return
          }
          const p = press.current
          if (!p || !e.buttons || !(onScrub || p.marking)) return
          if (!p.moved && Math.hypot(e.clientX - p.x, e.clientY - p.y) < 4) return
          if (!p.moved) {
            p.moved = true
            e.currentTarget.setPointerCapture(e.pointerId)
          }
          if (p.marking && p.from) markTo(p.from, framesAt(e), false)
          else scrubAt(e)
        }}
        onPointerUp={(e) => {
          pinch.current.pts.delete(e.pointerId)
          if (pinch.current.pts.size < 2) pinch.current.d0 = null
          const p = press.current
          press.current = null
          if (p?.marking && p.moved && p.from) {
            markTo(p.from, framesAt(e), true)
          } else if (p && !p.marking && !p.moved && !(e.target as Element).closest('[data-change]')) {
            // A click off any change puts the players there too.
            scrubAt(e)
          }
          if (p && !p.marking) onScrubEnd?.()
          setDragHead(null)
        }}
        onClickCapture={(e) => { if (suppressPick.current) e.stopPropagation() }}
        onDoubleClickCapture={(e) => { if (suppressPick.current) e.stopPropagation() }}
        onDoubleClick={(e) => {
          // Off any change: the shot there, picked and played (fork).
          if (!onPickShot || (e.target as Element).closest('[data-change]')) return
          onPickShot(framesAt(e))
        }}
        onPointerCancel={(e) => {
          pinch.current.pts.delete(e.pointerId)
          if (pinch.current.pts.size < 2) pinch.current.d0 = null
          if (press.current?.marking) setDraft(null)
          else onScrubEnd?.()
          press.current = null
          setDragHead(null)
        }}
      >
        <div className="flex w-14 shrink-0 flex-col justify-between py-1 text-[10px] text-text-tertiary" style={{ height: H }}>
          <span>Earlier</span>
          <span>Later</span>
        </div>
        <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="block w-full" style={{ height: H }} role="img" aria-label="Changes between the two cuts">
          <rect x={0} y={yOld} width={W} height={LANE} rx={3} fill="rgba(255,255,255,0.06)" />
          <rect x={0} y={yNew} width={W} height={LANE} rx={3} fill="rgba(255,255,255,0.06)" />
          <path d={ticks(map.old.cuts, laneOld, yOld)} stroke="rgba(255,255,255,0.18)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
          <path d={ticks(map.new.cuts, laneNew, yNew)} stroke="rgba(255,255,255,0.18)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
          {/* The shot playing, or clicked, in each cut (fork): lit softly, so
              the changes drawn over it stay the boldest thing on the map. */}
          {shotLit(map.old.cuts, map.old.span, shownHeads?.old, laneOld, yOld)}
          {shotLit(map.new.cuts, map.new.span, shownHeads?.new, laneNew, yNew)}
          {shown.map((c, i) => {
            const o = oldAt(c)
            const n = newAt(c)
            const seen = inView(o, laneOld) || inView(n, laneNew)
            if (!seen) return null
            const on = picked === c
            const color = COLOR[c.kind] ?? '#fff'
            const ox0 = x(o[0], laneOld)
            const ox1 = Math.max(ox0 + minW, x(o[1], laneOld))
            const nx0 = x(n[0], laneNew)
            const nx1 = Math.max(nx0 + minW, x(n[1], laneNew))
            return (
              <g
                key={i}
                data-change=""
                // One click: play from the frame clicked (fork), the view
                // staying put. Two: from the change's start, with its lead-in,
                // and the view centred on it.
                onClick={(e) => {
                  setMarked(null)
                  if (onPickAt) {
                    if (zoomed && !custom) setCustom({ new: (laneNew.lo + laneNew.hi) / 2, old: (laneOld.lo + laneOld.hi) / 2 })
                    onPickAt(c, framesAt(e))
                  } else {
                    setCustom(null)
                    onPick(c)
                  }
                }}
                onDoubleClick={() => {
                  if (!onPickAt) return
                  pin(null)
                  setCustom(null)
                  onPick(c)
                }}
                className="cursor-pointer" opacity={picked && !on ? 0.55 : 1}>
                <title>{`${c.kind}${c.new?.clip ? ` · ${c.new.clip}` : c.old?.clip ? ` · ${c.old.clip}` : ''}`}</title>
                <polygon
                  points={`${ox0},${yOld + LANE} ${ox1},${yOld + LANE} ${nx1},${yNew} ${nx0},${yNew}`}
                  fill={color}
                  opacity={on ? 0.45 : 0.16}
                />
                {c.old && <rect x={ox0} y={yOld} width={ox1 - ox0} height={LANE} fill={color} opacity={on ? 1 : 0.75} />}
                {!c.old && <rect x={ox0 - 0.75} y={yOld + LANE - 6} width={1.5} height={6} fill={color} />}
                {c.new && <rect x={nx0} y={yNew} width={nx1 - nx0} height={LANE} fill={color} opacity={on ? 1 : 0.75} />}
                {!c.new && <rect x={nx0 - 0.75} y={yNew} width={1.5} height={6} fill={color} />}
                {on && (
                  <>
                    <rect x={ox0} y={yOld} width={ox1 - ox0} height={LANE} fill="none" stroke="#fff" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
                    <rect x={nx0} y={yNew} width={nx1 - nx0} height={LANE} fill="none" stroke="#fff" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
                  </>
                )}
              </g>
            )
          })}
          {/* A shot picked that isn't a change (fork). */}
          {shotPicked?.old && inView(shotPicked.old, laneOld) && (
            <rect x={x(shotPicked.old[0], laneOld)} y={yOld} width={Math.max(2, x(shotPicked.old[1], laneOld) - x(shotPicked.old[0], laneOld))} height={LANE}
              fill="rgba(255,255,255,0.22)" stroke="#fff" strokeWidth={1.5} vectorEffect="non-scaling-stroke" pointerEvents="none" />
          )}
          {shotPicked?.new && inView(shotPicked.new, laneNew) && (
            <rect x={x(shotPicked.new[0], laneNew)} y={yNew} width={Math.max(2, x(shotPicked.new[1], laneNew) - x(shotPicked.new[0], laneNew))} height={LANE}
              fill="rgba(255,255,255,0.22)" stroke="#fff" strokeWidth={1.5} vectorEffect="non-scaling-stroke" pointerEvents="none" />
          )}
          {/* The marked stretch on each cut. */}
          {marked?.old && inView(marked.old, laneOld) && (
            <rect x={x(marked.old[0], laneOld)} y={yOld - 2} width={Math.max(2, x(marked.old[1], laneOld) - x(marked.old[0], laneOld))} height={LANE + 4}
              fill="rgba(255,255,255,0.14)" stroke="#fff" strokeDasharray="4 3" strokeWidth={1} vectorEffect="non-scaling-stroke" pointerEvents="none" />
          )}
          {marked?.new && inView(marked.new, laneNew) && (
            <rect x={x(marked.new[0], laneNew)} y={yNew - 2} width={Math.max(2, x(marked.new[1], laneNew) - x(marked.new[0], laneNew))} height={LANE + 4}
              fill="rgba(255,255,255,0.14)" stroke="#fff" strokeDasharray="4 3" strokeWidth={1} vectorEffect="non-scaling-stroke" pointerEvents="none" />
          )}
          {head(shownHeads?.old, laneOld, yOld)}
          {head(shownHeads?.new, laneNew, yNew)}
        </svg>
      </div>
      {/* Where the zoomed map is in the whole cut: drag to pan. */}
      {zoomed && (
        <div className="mt-1.5 flex gap-2">
          <div className="w-14 shrink-0" />
          <div
            className="relative h-2 flex-1 cursor-pointer touch-none rounded-full bg-white/5"
            title="Drag to move along the cut"
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId)
              panTo(e)
            }}
            onPointerMove={(e) => {
              if (e.buttons) panTo(e)
            }}
          >
            <div
              className="pointer-events-none absolute inset-y-0 rounded-full bg-white/30"
              style={{
                left: `${((laneNew.lo - map.new.span[0]) / Math.max(1, map.new.span[1] - map.new.span[0])) * 100}%`,
                width: `${Math.max(1, ((laneNew.hi - laneNew.lo) / Math.max(1, map.new.span[1] - map.new.span[0])) * 100)}%`,
              }}
            />
          </div>
        </div>
      )}
    </div>
  )
}
