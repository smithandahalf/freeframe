'use client'

import * as React from 'react'
import useSWR from 'swr'
import { Eye, Link2 } from 'lucide-react'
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
}

function Row({ item, showVersion }: { item: SeenByItem; showVersion: boolean }) {
  const label = item.name || item.email || 'Someone with the link'
  const pct = item.watched === null ? null : Math.round(item.watched * 100)
  return (
    <li className="flex items-center gap-2.5 py-1.5">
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
        </div>
        <div className="mt-1 flex items-center gap-2">
          {pct !== null && (
            <div className="h-1 flex-1 overflow-hidden rounded-full bg-bg-tertiary" aria-hidden>
              <div
                className={cn('h-full rounded-full', pct >= 95 ? 'bg-status-success' : 'bg-accent')}
                style={{ width: `${Math.max(pct, 2)}%` }}
              />
            </div>
          )}
          <span className="shrink-0 text-[10px] text-text-tertiary">
            {pct !== null ? (pct >= 95 ? 'Watched all' : `${pct}%`) : 'Opened'}
            {item.last_seen_at ? ` · ${formatRelativeTime(item.last_seen_at)}` : ''}
          </span>
        </div>
      </div>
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
            <Row key={`${item.version_id}-${item.user_id ?? item.email ?? item.last_seen_at}`} item={item} showVersion={false} />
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
                <Row key={`${item.version_id}-${item.user_id ?? item.email ?? item.last_seen_at}`} item={item} showVersion />
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  )
}
