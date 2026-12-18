'use client'

/**
 * Running times (fork): every cut in the history, oldest first, its length
 * and each reel's, what changed since the cut before, and how far it is
 * from the length you're aiming for (kept in this browser).
 */
import * as React from 'react'
import useSWR from 'swr'
import { Loader2, Timer } from 'lucide-react'
import { api } from '@/lib/api'
import { cutLabel, type CutInfo } from '@/lib/edit-history'
import { useTrackerCrumbs } from '@/components/editorial/use-tracker-crumbs'
import { cn } from '@/lib/utils'

type Row = CutInfo & { fps: number; start: number; end: number; total: number; reels: { reel: number; frames: number }[] }

/** h:mm:ss, or m:ss under an hour. */
function clock(frames: number, fps: number) {
  const s = Math.round(Math.abs(frames) / (fps || 24))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, '0')
  return `${frames < 0 ? '−' : ''}${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${ss}`
}
function delta(frames: number, fps: number) {
  if (Math.abs(frames) < (fps || 24) / 2) return '±0'
  return `${frames > 0 ? '+' : '−'}${clock(Math.abs(frames), fps)}`
}

export default function RunningTimesPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: projectId } = React.use(params)
  useTrackerCrumbs(projectId)
  const { data, isLoading } = useSWR<Row[]>(`/projects/${projectId}/running-times`, (k: string) => api.get<Row[]>(k))
  const key = `ff:target-length:${projectId}`
  const [target, setTargetState] = React.useState<string>(() => {
    try {
      return typeof window === 'undefined' ? '' : window.localStorage.getItem(key) ?? ''
    } catch {
      return ''
    }
  })
  const setTarget = (v: string) => {
    setTargetState(v)
    try {
      window.localStorage.setItem(key, v)
    } catch {
      // not kept
    }
  }
  // "1:45:00" or "105" (minutes) → seconds.
  const targetSec = (() => {
    const t = target.trim()
    if (!t) return null
    const parts = t.split(':').map(Number)
    if (parts.some((n) => !Number.isFinite(n))) return null
    if (parts.length === 1) return parts[0] * 60
    return parts.reduce((acc, n) => acc * 60 + n, 0) * (parts.length === 2 ? 60 : 1)
  })()

  const rows = data ?? []
  const reelNums = [...new Set(rows.flatMap((r) => r.reels.map((x) => x.reel)))].sort((a, b) => a - b)
  const fps = rows[rows.length - 1]?.fps || 24
  const maxTotal = Math.max(1, ...rows.map((r) => r.total))
  const minTotal = Math.min(...rows.map((r) => r.total), targetSec !== null ? targetSec * fps : Infinity)

  return (
    <div className="absolute inset-0 overflow-auto bg-bg-primary">
      <div className="mx-auto max-w-[1400px] px-4 py-5 sm:px-6">
        <div className="flex flex-wrap items-center gap-3">
          <Timer className="h-5 w-5 text-text-tertiary" />
          <h1 className="text-lg font-semibold text-text-primary">Running times</h1>
          <span className="flex-1" />
          <label className="flex items-center gap-2 text-sm text-text-secondary">
            Aiming for
            <input
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              placeholder="1:45:00"
              className="h-8 w-24 rounded-md border border-border bg-bg-tertiary px-2 text-sm text-text-primary outline-none focus:border-accent"
            />
          </label>
        </div>
        <p className="mt-1 text-sm text-text-tertiary">Every cut with an AAF, oldest first, as the cut history orders them. Reels from the AAF&apos;s reel breaks.</p>

        {isLoading && <p className="mt-6 flex items-center gap-2 text-sm text-text-tertiary"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>}
        {!isLoading && rows.length === 0 && <p className="mt-6 text-sm text-text-tertiary">No cuts with an AAF yet.</p>}

        {rows.length > 0 && (
          <>
            {/* The whole cut's length over the cuts, with the target. */}
            <div className="mt-5 rounded-xl border border-border bg-bg-secondary p-4">
              <svg viewBox={`0 0 ${Math.max(2, rows.length) * 60} 140`} className="h-40 w-full" preserveAspectRatio="none" role="img" aria-label="Running time by cut">
                {(() => {
                  const lo = minTotal * 0.97
                  const hi = maxTotal * 1.01
                  const y = (f: number) => 130 - ((f - lo) / Math.max(1, hi - lo)) * 120
                  const x = (i: number) => 30 + i * 60
                  const pts = rows.map((r, i) => `${x(i)},${y(r.total)}`).join(' ')
                  return (
                    <>
                      {targetSec !== null && (
                        <line x1={0} x2={rows.length * 60} y1={y(targetSec * fps)} y2={y(targetSec * fps)} stroke="rgb(251,191,36)" strokeDasharray="6 4" vectorEffect="non-scaling-stroke" />
                      )}
                      <polyline points={pts} fill="none" stroke="var(--accent)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
                      {rows.map((r, i) => <circle key={r.id} cx={x(i)} cy={y(r.total)} r={3.5} fill="var(--accent)" />)}
                    </>
                  )
                })()}
              </svg>
              <div className="flex justify-between text-[11px] text-text-tertiary">
                <span>{cutLabel(rows[0]).title}</span>
                {targetSec !== null && <span className="text-amber-300">— target {target}</span>}
                <span>{cutLabel(rows[rows.length - 1]).title}</span>
              </div>
            </div>

            <div className="mt-4 overflow-x-auto rounded-xl border border-border">
              <table className="w-full text-sm">
                <thead className="bg-bg-secondary text-left text-[11px] uppercase tracking-wide text-text-tertiary">
                  <tr>
                    <th className="px-3 py-2">Cut</th>
                    {reelNums.map((n) => <th key={n} className="px-3 py-2 text-right">Reel {n}</th>)}
                    <th className="px-3 py-2 text-right">Total</th>
                    <th className="px-3 py-2 text-right">Since last</th>
                    {targetSec !== null && <th className="px-3 py-2 text-right">Vs target</th>}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => {
                    const prev = rows[i - 1]
                    const l = cutLabel(r)
                    return (
                      <tr key={r.id} className="border-t border-border">
                        <td className="px-3 py-2">
                          <div className="text-text-primary">{l.title}</div>
                          <div className="text-[11px] text-text-tertiary">{l.detail}</div>
                        </td>
                        {reelNums.map((n) => {
                          const cur = r.reels.find((x) => x.reel === n)
                          const was = prev?.reels.find((x) => x.reel === n)
                          const d = cur && was ? cur.frames - was.frames : 0
                          return (
                            <td key={n} className="px-3 py-2 text-right font-mono text-xs">
                              <div className="text-text-secondary">{cur ? clock(cur.frames, r.fps) : '—'}</div>
                              {cur && was && <div className={cn('text-[10px]', d < 0 ? 'text-emerald-300' : d > 0 ? 'text-amber-300' : 'text-text-tertiary')}>{delta(d, r.fps)}</div>}
                            </td>
                          )
                        })}
                        <td className="px-3 py-2 text-right font-mono text-sm text-text-primary">{clock(r.total, r.fps)}</td>
                        <td className={cn('px-3 py-2 text-right font-mono text-xs', prev && r.total < prev.total ? 'text-emerald-300' : prev && r.total > prev.total ? 'text-amber-300' : 'text-text-tertiary')}>
                          {prev ? delta(r.total - prev.total, r.fps) : ''}
                        </td>
                        {targetSec !== null && (
                          <td className={cn('px-3 py-2 text-right font-mono text-xs', r.total / r.fps > targetSec ? 'text-amber-300' : 'text-emerald-300')}>
                            {delta(r.total - targetSec * r.fps, r.fps)}
                          </td>
                        )}
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
