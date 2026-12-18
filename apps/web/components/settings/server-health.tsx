'use client'

/**
 * Server health (fork): workers, the queues, processing that failed lately,
 * disk space and updates, on one screen, checked again every 15 seconds.
 */
import * as React from 'react'
import Link from 'next/link'
import useSWR from 'swr'
import { AlertTriangle, CheckCircle2, Loader2, RefreshCw, XCircle } from 'lucide-react'
import { api } from '@/lib/api'
import { cn } from '@/lib/utils'

type Err = { error: string }
type Health = {
  checked_at: string
  queues: { name: string; label: string }[]
  workers: Record<string, string[]> | Err
  waiting: Record<string, number> | Err
  redis: { ok: boolean; ms: number } | Err
  database: { ok: boolean; ms: number } | Err
  disk: { label: string; path: string; total: number; used: number; free: number }[] | Err
  processing: { processing: number; failed: { asset_id: string; project_id: string; name: string; version_number: number; at: string | null }[] } | Err
  update: { version: { commit?: string | null; title?: string | null; deployed_at?: string | null } | null; watcher_seen_at: string | null; watcher_recent: boolean; state: string | null } | Err
}

const isErr = (x: unknown): x is Err => !!x && typeof x === 'object' && 'error' in (x as object)
const gb = (n: number) => `${(n / 1e9).toFixed(n > 1e11 ? 0 : 1)} GB`

function Card({ title, state, children }: { title: string; state: 'ok' | 'warn' | 'bad'; children: React.ReactNode }) {
  const Icon = state === 'ok' ? CheckCircle2 : state === 'warn' ? AlertTriangle : XCircle
  return (
    <section className="rounded-xl border border-border bg-bg-secondary p-4">
      <h3 className="flex items-center gap-2 text-sm font-semibold text-text-primary">
        <Icon className={cn('h-4 w-4', state === 'ok' ? 'text-emerald-400' : state === 'warn' ? 'text-amber-400' : 'text-status-error')} />
        {title}
      </h3>
      <div className="mt-3 text-sm text-text-secondary">{children}</div>
    </section>
  )
}

export function ServerHealth() {
  const { data, isLoading, mutate, isValidating } = useSWR<Health>('/admin/health', (k: string) => api.get<Health>(k), {
    refreshInterval: 15000,
  })
  if (isLoading || !data) return <p className="flex items-center gap-2 text-sm text-text-tertiary"><Loader2 className="h-4 w-4 animate-spin" /> Checking…</p>

  const workers = isErr(data.workers) ? null : data.workers
  const waiting = isErr(data.waiting) ? null : data.waiting
  const anyWorker = (q: string) => (workers?.[q]?.length ?? 0) > 0
  const procOk = anyWorker('transcoding') || anyWorker('transcoding_b')
  const disks = isErr(data.disk) ? [] : data.disk
  const fullest = disks.reduce((m, d) => Math.max(m, d.used / Math.max(1, d.total)), 0)
  const proc = isErr(data.processing) ? null : data.processing
  const upd = isErr(data.update) ? null : data.update

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 text-xs text-text-tertiary">
        Checked {new Date(data.checked_at).toLocaleTimeString()}
        <button type="button" onClick={() => void mutate()} className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-bg-hover hover:text-text-primary">
          <RefreshCw className={cn('h-3 w-3', isValidating && 'animate-spin')} /> Check now
        </button>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Card title="Workers and queues" state={!workers ? 'bad' : procOk && anyWorker('maintenance') ? 'ok' : 'warn'}>
          {!workers && <p className="text-status-error">Couldn&apos;t ask the workers: {(data.workers as Err).error}</p>}
          <table className="w-full text-xs">
            <tbody>
              {data.queues.map((q) => (
                <tr key={q.name} className="border-t border-border/60 first:border-t-0">
                  <td className="py-1.5 pr-2">
                    <span className={cn('mr-1.5 inline-block h-2 w-2 rounded-full', anyWorker(q.name) ? 'bg-emerald-400' : 'bg-text-tertiary')} />
                    {q.label}
                  </td>
                  <td className="py-1.5 pr-2 text-text-tertiary">{anyWorker(q.name) ? workers![q.name].map((w) => w.split('@')[1] ?? w).join(', ') : 'no worker'}</td>
                  <td className={cn('py-1.5 text-right tabular-nums', (waiting?.[q.name] ?? 0) > 20 ? 'text-amber-300' : 'text-text-secondary')}>
                    {waiting ? `${waiting[q.name] ?? 0} waiting` : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>

        <Card title="Processing" state={!proc ? 'bad' : proc.failed.length ? 'warn' : 'ok'}>
          {!proc ? (
            <p className="text-status-error">{(data.processing as Err).error}</p>
          ) : (
            <>
              <p>{proc.processing} processing now · {proc.failed.length} failed in the last week</p>
              {proc.failed.length > 0 && (
                <ul className="mt-2 space-y-1 text-xs">
                  {proc.failed.map((f) => (
                    <li key={`${f.asset_id}-${f.version_number}`} className="flex gap-2">
                      <Link href={`/projects/${f.project_id}/assets/${f.asset_id}`} className="min-w-0 flex-1 truncate text-accent hover:underline">
                        {f.name} · v{f.version_number}
                      </Link>
                      <span className="text-text-tertiary">{f.at ? new Date(f.at).toLocaleString() : ''}</span>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </Card>

        <Card title="Disk" state={disks.length === 0 ? 'warn' : fullest > 0.95 ? 'bad' : fullest > 0.85 ? 'warn' : 'ok'}>
          {disks.length === 0 && <p>Couldn&apos;t read the disk.</p>}
          {disks.map((d) => (
            <div key={d.path} className="mb-2 last:mb-0">
              <div className="flex justify-between text-xs">
                <span>{d.label}</span>
                <span className="tabular-nums text-text-tertiary">{gb(d.free)} free of {gb(d.total)}</span>
              </div>
              <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-white/10">
                <div className={cn('h-full', d.used / d.total > 0.95 ? 'bg-status-error' : d.used / d.total > 0.85 ? 'bg-amber-400' : 'bg-emerald-400')} style={{ width: `${(d.used / d.total) * 100}%` }} />
              </div>
            </div>
          ))}
          <p className="mt-2 text-xs text-text-tertiary">Media storage: Settings › Storage.</p>
        </Card>

        <Card
          title="Database, Redis and updates"
          state={isErr(data.database) || isErr(data.redis) ? 'bad' : upd && !upd.watcher_recent ? 'warn' : 'ok'}
        >
          <ul className="space-y-1 text-xs">
            <li>Database: {isErr(data.database) ? <span className="text-status-error">{data.database.error}</span> : `answering (${data.database.ms} ms)`}</li>
            <li>Redis: {isErr(data.redis) ? <span className="text-status-error">{data.redis.error}</span> : `answering (${data.redis.ms} ms)`}</li>
            {upd && (
              <>
                <li>Running: {upd.version?.commit ? upd.version.commit.slice(0, 8) : 'unknown'}{upd.version?.title ? ` · ${upd.version.title}` : ''}{upd.version?.deployed_at ? ` · deployed ${new Date(upd.version.deployed_at).toLocaleString()}` : ''}</li>
                <li>
                  Update task: {upd.watcher_recent ? 'checking in' : <span className="text-amber-300">not seen lately</span>}
                  {upd.watcher_seen_at ? ` · last ${new Date(upd.watcher_seen_at).toLocaleString()}` : ''}
                  {upd.state ? ` · ${upd.state}` : ''}
                </li>
              </>
            )}
          </ul>
        </Card>
      </div>
    </div>
  )
}
