'use client'

import * as React from 'react'
import useSWR from 'swr'
import { ChevronDown, Eye, Link2, Loader2 } from 'lucide-react'
import { api } from '@/lib/api'
import { cn, formatRelativeTime } from '@/lib/utils'
import { Avatar } from '@/components/shared/avatar'

export interface SeenByItem {
  version_id: string
  version_number: number
  user_id: string | null
  name: string | null
  email: string | null
  avatar_url: string | null
  avatar_color: string | null
  via_share: boolean
  furthest_seconds: number
  duration_seconds: number | null
  watched: number | null
  sessions: number
  last_seen_at: string | null
  first_seen_at?: string | null
  /** Watch history (fork). */
  view_id?: string | null
  last_session?: Sitting | null
  played_ranges?: [number, number][]
  watched_seconds?: number
  coverage?: number | null
}

interface Sitting {
  id: string
  started_at: string | null
  last_at: string | null
  start_position: number
  last_position: number
  played_seconds: number
  ranges: [number, number][]
  seeks: number
  device: string | null
}

function clock(sec: number) {
  const s = Math.max(0, Math.round(sec))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const r = s % 60
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`
}

function spent(sec: number) {
  const m = Math.round(sec / 60)
  if (sec < 60) return `${Math.round(sec)}s`
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m} min`
}

function when(iso: string | null) {
  if (!iso) return ''
  const d = new Date(iso)
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

/** What was played, along the running time. */
function Coverage({ ranges, duration, className }: { ranges: [number, number][]; duration: number | null; className?: string }) {
  if (!duration) return null
  return (
    <div className={cn('relative h-1.5 overflow-hidden rounded-full bg-bg-tertiary', className)} aria-hidden>
      {ranges.map(([a, b], i) => (
        <div
          key={i}
          className="absolute inset-y-0 rounded-full bg-accent"
          style={{ left: `${(a / duration) * 100}%`, width: `${Math.max(0.6, ((b - a) / duration) * 100)}%` }}
        />
      ))}
    </div>
  )
}

function SittingLine({ s, duration }: { s: Sitting; duration: number | null }) {
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-baseline gap-x-2 text-[11px] text-text-secondary">
        <span className="text-text-primary">{when(s.started_at)}</span>
        <span>watched {spent(s.played_seconds)}</span>
        <span className="font-mono text-text-tertiary">{clock(s.start_position)} → {clock(s.last_position)}</span>
        {s.seeks > 0 && <span className="text-text-tertiary">{s.seeks} jump{s.seeks === 1 ? '' : 's'}</span>}
        {s.device && <span className="text-text-tertiary">{s.device}</span>}
      </div>
      <Coverage ranges={s.ranges} duration={duration} />
    </div>
  )
}

function History({ assetId, item }: { assetId: string; item: SeenByItem }) {
  const { data, isLoading } = useSWR<Sitting[]>(item.view_id ? `/assets/${assetId}/views/${item.view_id}/sessions` : null, (k: string) =>
    api.get<Sitting[]>(k),
  )
  if (isLoading) return <p className="flex items-center gap-1.5 text-[11px] text-text-tertiary"><Loader2 className="h-3 w-3 animate-spin" /> Loading…</p>
  if (!data?.length) return <p className="text-[11px] text-text-tertiary">No detailed history (from before it was kept).</p>
  return (
    <div className="space-y-2.5">
      {data.map((s) => <SittingLine key={s.id} s={s} duration={item.duration_seconds} />)}
    </div>
  )
}

function Row({ item, showVersion, assetId }: { item: SeenByItem; showVersion: boolean; assetId: string }) {
  const label = item.name || item.email || 'Someone with the link'
  const pct = item.watched === null ? null : Math.round(item.watched * 100)
  const [open, setOpen] = React.useState(false)
  const last = item.last_session
  const ranges = item.played_ranges ?? []
  return (
    <li className="py-1.5">
      <button type="button" onClick={() => setOpen((v) => !v)} className="flex w-full items-center gap-2.5 text-left" aria-expanded={open}>
        <Avatar src={item.avatar_url} name={item.name || item.email || '?'} color={item.avatar_color} size="sm" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-xs text-text-primary" title={item.email ?? undefined}>{label}</span>
            {item.via_share && (
              <span title="Watched from a share link" className="flex shrink-0 items-center text-text-tertiary">
                <Link2 className="h-3 w-3" />
              </span>
            )}
            {showVersion && (
              <span className="shrink-0 rounded bg-bg-tertiary px-1 text-[10px] text-text-secondary">v{item.version_number}</span>
            )}
            <ChevronDown className={cn('ml-auto h-3 w-3 shrink-0 text-text-tertiary transition-transform', open && 'rotate-180')} />
          </div>
          <div className="mt-1 flex items-center gap-2">
            {ranges.length > 0 ? (
              <Coverage ranges={ranges} duration={item.duration_seconds} className="h-1 flex-1" />
            ) : pct !== null ? (
              <div className="h-1 flex-1 overflow-hidden rounded-full bg-bg-tertiary" aria-hidden>
                <div className={cn('h-full rounded-full', pct >= 95 ? 'bg-status-success' : 'bg-accent')} style={{ width: `${Math.max(pct, 2)}%` }} />
              </div>
            ) : null}
            <span className="shrink-0 text-[10px] text-text-tertiary">
              {pct !== null ? (pct >= 95 ? 'Watched all' : `${pct}%`) : 'Opened'}
              {item.last_seen_at ? ` · ${formatRelativeTime(item.last_seen_at)}` : ''}
            </span>
          </div>
        </div>
      </button>
      {open && (
        <div className="mt-2 space-y-3 rounded-lg bg-bg-tertiary/50 p-2.5 pl-3">
          <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
            <span className="text-text-tertiary">Furthest point</span>
            <span className="font-mono text-text-secondary">{clock(item.furthest_seconds)}{item.duration_seconds ? ` of ${clock(item.duration_seconds)}` : ''}</span>
            {item.coverage != null && (
              <>
                <span className="text-text-tertiary">Seen of the running time</span>
                <span className="text-text-secondary">{Math.round(item.coverage * 100)}%</span>
              </>
            )}
            {!!item.watched_seconds && (
              <>
                <span className="text-text-tertiary">Time watching</span>
                <span className="text-text-secondary">{spent(item.watched_seconds)} over {item.sessions} sitting{item.sessions === 1 ? '' : 's'}</span>
              </>
            )}
            {item.first_seen_at && (
              <>
                <span className="text-text-tertiary">First opened</span>
                <span className="text-text-secondary">{when(item.first_seen_at)}</span>
              </>
            )}
          </div>
          {last && (
            <div>
              <p className="mb-1 text-[10px] uppercase tracking-wider text-text-tertiary">Most recent</p>
              <SittingLine s={last} duration={item.duration_seconds} />
              {last.last_at && last.started_at && (
                <p className="mt-1 text-[10px] text-text-tertiary">
                  {when(last.started_at)} to {new Date(last.last_at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
                </p>
              )}
            </div>
          )}
          <div>
            <p className="mb-1 text-[10px] uppercase tracking-wider text-text-tertiary">History</p>
            <History assetId={assetId} item={item} />
          </div>
        </div>
      )}
    </li>
  )
}

/**
 * Who has watched this file and how far they got, as Frame.io's "Seen by".
 * The version on screen first; other versions behind a toggle.
 */
export function SeenBy({ assetId, versionId }: { assetId: string; versionId: string | null | undefined }) {
  const { data } = useSWR<SeenByItem[]>(`/assets/${assetId}/views`, () => api.get<SeenByItem[]>(`/assets/${assetId}/views`), {
    refreshInterval: 60_000,
  })
  const [showOthers, setShowOthers] = React.useState(false)
  if (!data) return null
  const current = data.filter((v) => v.version_id === versionId)
  const others = data.filter((v) => v.version_id !== versionId)

  return (
    <section className="space-y-1" aria-label="Seen by">
      <div className="flex items-center justify-between">
        <span className="flex items-center gap-1.5 text-xs text-text-tertiary">
          <Eye className="h-3.5 w-3.5" />
          Seen by
        </span>
        <span className="text-[10px] text-text-tertiary">{current.length || 'No one yet'}</span>
      </div>
      {current.length > 0 && (
        <ul className="divide-y divide-border/50">
          {current.map((item) => (
            <Row key={`${item.version_id}-${item.user_id ?? item.email ?? item.last_seen_at}`} item={item} showVersion={false} assetId={assetId} />
          ))}
        </ul>
      )}
      {others.length > 0 && (
        <>
          <button
            type="button"
            onClick={() => setShowOthers((v) => !v)}
            className="text-[11px] text-text-secondary hover:text-text-primary"
          >
            {showOthers ? 'Hide other versions' : `Other versions (${others.length})`}
          </button>
          {showOthers && (
            <ul className="divide-y divide-border/50">
              {others.map((item) => (
                <Row key={`${item.version_id}-${item.user_id ?? item.email ?? item.last_seen_at}`} item={item} showVersion assetId={assetId} />
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  )
}
