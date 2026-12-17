'use client'

/**
 * The change map (fork): both cuts drawn across the whole page, the earlier
 * one above, the later one below, each with its shots, every change marked on
 * each and joined between them, coloured by what happened (added, removed,
 * replaced, trimmed, moved). Click a change to go to it. "Around the change"
 * zooms both lanes to half a minute either side of the one picked, so its
 * stretch is drawn large.
 */
import * as React from 'react'
import type { CutDiff, DiffChange, DiffKind } from '@/lib/cut-diff'
import { cn } from '@/lib/utils'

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
}: {
  data: CutDiff
  shown: DiffChange[]
  picked: DiffChange | null
  onPick: (c: DiffChange) => void
}) {
  const [zoom, setZoom] = React.useState(false)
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

  return (
    <div className="mt-2 rounded-xl border border-border bg-bg-secondary px-3 pb-2 pt-1.5 print:hidden">
      <div className="mb-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-text-tertiary">
        <span className="font-medium text-text-secondary">Change map</span>
        {(Object.keys(COLOR) as DiffKind[]).map((k) => (
          <span key={k} className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-sm" style={{ background: COLOR[k] }} />
            {k}
          </span>
        ))}
        <span className="flex-1" />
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
      <div className="flex gap-2">
        <div className="flex w-14 shrink-0 flex-col justify-between py-1 text-[10px] text-text-tertiary" style={{ height: H }}>
          <span>Earlier</span>
          <span>Later</span>
        </div>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="block w-full" style={{ height: H }} role="img" aria-label="Changes between the two cuts">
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
              <g key={i} onClick={() => onPick(c)} className="cursor-pointer" opacity={picked && !on ? 0.55 : 1}>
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
        </svg>
      </div>
    </div>
  )
}
