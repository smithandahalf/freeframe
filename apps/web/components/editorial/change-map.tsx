'use client'

/**
 * The change map (fork): both cuts drawn across the whole page, the earlier
 * one above, the later one below, each with its shots, every change marked on
 * each and joined between them, coloured by what happened (added, removed,
 * replaced, trimmed, moved). Click a change to go to it. "Around the change"
 * zooms both lanes to half a minute either side of the one picked, so its
 * stretch is drawn large.
 *
 * Drag along it to scrub (fork): along the earlier cut's lane to move that
 * player, along the later one's to move that one, in the space between to
 * move both. Each player's place is drawn on its lane.
 */
import * as React from 'react'
import type { CutDiff, DiffChange, DiffKind } from '@/lib/cut-diff'
import { cn } from '@/lib/utils'
import type { HeadsStore } from '@/lib/play-heads'
import { newToOld, oldToNew } from '@/lib/gang'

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
/** Seconds either side of the picked change when zoomed. */
const AROUND = 30

type Lane = { lo: number; hi: number }

export function ChangeMap({
  data,
  shown,
  picked,
  onPick,
  heads,
  onScrub,
  onMark,
}: {
  data: CutDiff
  shown: DiffChange[]
  picked: DiffChange | null
  onPick: (c: DiffChange) => void
  /** Each player's record frame, drawn on its lane (fork). */
  heads?: HeadsStore
  /** Dragging along the map (fork): the record frame under the pointer in
   *  each cut it moves (null: leave that one). */
  onScrub?: (oldRec: number | null, newRec: number | null) => void
  /** A stretch marked on the map (fork): Shift-drag, or drag with Mark on.
   *  [in, out) record frames in each cut it covers. */
  onMark?: (old: [number, number] | null, nu: [number, number] | null) => void
}) {
  const [zoom, setZoom] = React.useState(false)
  // Ganged (fork): moving one cut moves the other to the same picture, by
  // the shots the two share. Off: each lane moves its own cut.
  const [gang, setGang] = React.useState(true)
  const [markMode, setMarkMode] = React.useState(false)
  const [marked, setMarked] = React.useState<{ old: [number, number] | null; new: [number, number] | null } | null>(null)
  const svgRef = React.useRef<SVGSVGElement>(null)
  // A press that moves is a scrub (or a mark); one that doesn't is a click (pick).
  const press = React.useRef<{ x: number; y: number; moved: boolean; marking: boolean; from: { old: number | null; new: number | null } | null } | null>(null)
  const noHeads = React.useCallback(() => () => {}, [])
  const live = React.useSyncExternalStore(heads?.subscribe ?? noHeads, () => heads?.get() ?? null, () => null)
  // While dragging, the lines follow the pointer at once; the players catch up.
  const [dragHead, setDragHead] = React.useState<{ old: number | null; new: number | null } | null>(null)
  const shownHeads = dragHead ? { old: dragHead.old ?? live?.old ?? null, new: dragHead.new ?? live?.new ?? null } : live
  const map = data.map
  if (!map) return null
  const fpsOld = data.from.fps || 24
  const fpsNew = data.to.fps || 24
  const oldAt = (c: DiffChange) => (c.old ? [c.old.rec_in, c.old.rec_out] : [c.at - (c.shift || 0), c.at - (c.shift || 0)])
  const newAt = (c: DiffChange) => (c.new ? [c.new.rec_in, c.new.rec_out] : [c.at, c.at])

  const whole = (span: number[]): Lane => ({ lo: span[0], hi: Math.max(span[0] + 1, span[1]) })
  const around = (range: number[], fps: number, span: number[]): Lane => {
    const mid = (range[0] + range[1]) / 2
    const half = Math.max(AROUND * fps, (range[1] - range[0]) * 0.75)
    return { lo: Math.max(span[0], mid - half), hi: Math.min(span[1], mid + half) }
  }
  const zoomed = zoom && picked
  const laneOld = zoomed ? around(oldAt(picked), fpsOld, map.old.span) : whole(map.old.span)
  const laneNew = zoomed ? around(newAt(picked), fpsNew, map.new.span) : whole(map.new.span)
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

  const sync = data.sync
  const canGang = !!sync?.length
  const ganged = gang && canGang
  // The frame under the pointer in each cut it reaches (the picture itself:
  // the labels beside it don't count).
  const framesAt = (e: React.PointerEvent) => {
    const r = svgRef.current?.getBoundingClientRect()
    if (!r) return { old: null, new: null }
    const fx = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width))
    const fy = ((e.clientY - r.top) / r.height) * H
    const lane = fy < LANE + GAP * 0.25 ? 'old' : fy > LANE + GAP * 0.75 ? 'new' : 'both'
    const at = (l: Lane) => Math.round(l.lo + fx * (l.hi - l.lo))
    if (lane === 'old') {
      const o = at(laneOld)
      return { old: o, new: ganged ? oldToNew(sync, o) : null }
    }
    const n = at(laneNew)
    return { old: ganged ? newToOld(sync, n) : lane === 'both' ? at(laneOld) : null, new: n }
  }
  const scrubAt = (e: React.PointerEvent) => {
    if (!onScrub) return
    const f = framesAt(e)
    setDragHead(f)
    onScrub(f.old, f.new)
  }
  const markTo = (e: React.PointerEvent, from: { old: number | null; new: number | null }) => {
    const f = framesAt(e)
    const span = (a: number | null, b: number | null): [number, number] | null =>
      a === null || b === null ? null : [Math.min(a, b), Math.max(a, b) + 1]
    const next = { old: span(from.old, f.old), new: span(from.new, f.new) }
    setMarked(next)
    return next
  }
  const head = (f: number | null | undefined, l: Lane, y: number) =>
    f == null || f < l.lo || f > l.hi ? null : (
      <line x1={x(f, l)} x2={x(f, l)} y1={y - 3} y2={y + LANE + 3} stroke="#fff" strokeWidth={2} vectorEffect="non-scaling-stroke" pointerEvents="none" />
    )

  return (
    <div className="mt-2 rounded-xl border border-border bg-bg-secondary px-3 pb-2 pt-1.5 print:hidden">
      <div className="mb-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-text-tertiary">
        <span className="font-medium text-text-secondary">Change map</span>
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
            title="Ganged: moving one cut moves the other to the same picture. Off: each lane moves its own cut."
            className={cn('rounded-md border border-border px-2 py-0.5', ganged ? 'bg-accent-muted text-accent' : 'hover:text-text-primary')}
          >
            Gang
          </button>
        )}
        {onMark && (
          <button
            type="button"
            onClick={() => setMarkMode((m) => !m)}
            aria-pressed={markMode}
            title="Drag to mark a stretch to loop, or to play old then new (Shift-drag does it too)"
            className={cn('rounded-md border border-border px-2 py-0.5', markMode ? 'bg-accent-muted text-accent' : 'hover:text-text-primary')}
          >
            Mark
          </button>
        )}
        <div className="inline-flex rounded-md border border-border p-0.5">
          <button type="button" onClick={() => setZoom(false)} className={cn('rounded px-2 py-0.5', !zoom ? 'bg-bg-hover text-text-primary' : 'hover:text-text-primary')}>
            Whole cut
          </button>
          <button
            type="button"
            disabled={!picked}
            onClick={() => setZoom(true)}
            title={picked ? `${AROUND} s either side of the picked change` : 'Pick a change first'}
            className={cn('rounded px-2 py-0.5 disabled:opacity-40', zoom ? 'bg-bg-hover text-text-primary' : 'hover:text-text-primary')}
          >
            Around the change
          </button>
        </div>
      </div>
      <div
        className={cn('flex gap-2', onScrub && 'touch-none select-none')}
        onPointerDown={(e) => {
          const marking = !!onMark && (markMode || e.shiftKey)
          press.current = { x: e.clientX, y: e.clientY, moved: false, marking, from: marking ? framesAt(e) : null }
        }}
        onPointerMove={(e) => {
          const p = press.current
          if (!p || !e.buttons || !(onScrub || p.marking)) return
          if (!p.moved && Math.hypot(e.clientX - p.x, e.clientY - p.y) < 4) return
          if (!p.moved) {
            p.moved = true
            e.currentTarget.setPointerCapture(e.pointerId)
          }
          if (p.marking && p.from) markTo(e, p.from)
          else scrubAt(e)
        }}
        onPointerUp={(e) => {
          const p = press.current
          press.current = null
          if (p?.marking && p.moved && p.from) {
            const m = markTo(e, p.from)
            onMark?.(m.old, m.new)
          } else if (p && !p.moved && !(e.target as Element).closest('[data-change]')) {
            // A click off any change puts the players there too.
            scrubAt(e)
          }
          setDragHead(null)
        }}
        onPointerCancel={() => {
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
              <g key={i} data-change="" onClick={() => { setMarked(null); onPick(c) }} className="cursor-pointer" opacity={picked && !on ? 0.55 : 1}>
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
    </div>
  )
}
