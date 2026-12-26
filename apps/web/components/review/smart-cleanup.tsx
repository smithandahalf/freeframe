'use client'

/**
 * Smart cleanup (fork): Claude reads the transcript with the script and the
 * cut's music cues and suggests speakers and lines to remove. Nothing changes
 * until the editor applies the suggestions they tick.
 */
import * as React from 'react'
import useSWR from 'swr'
import { Loader2, Sparkles, Trash2, UserRound, X } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { cn, formatTimecode } from '@/lib/utils'
import type { Transcript } from '@/lib/transcripts'

interface Suggestion {
  i: number
  speaker: string | null
  remove: boolean
  reason: string
  confidence: number
  text: string
  start: number
}

interface CleanupState {
  status: 'none' | 'running' | 'ready' | 'failed'
  progress: number
  segment_count?: number
  suggestions: Suggestion[]
  error?: string | null
  /** Lines left out because Claude's answer for them couldn't be read (fork). */
  note?: string | null
}

export interface AiStatus {
  enabled: boolean
  model: string
  month: { calls: number; usd: number; input_tokens: number; output_tokens: number }
}

export function useAiStatus() {
  return useSWR<AiStatus>('/ai/status', (k: string) => api.get<AiStatus>(k), { revalidateOnFocus: false })
}

export function SmartCleanup({
  transcriptKey,
  segmentCount,
  scriptAssetIds,
  onApplied,
  onSeek,
  compact = false,
}: {
  compact?: boolean
  transcriptKey: string
  segmentCount: number
  scriptAssetIds: string[]
  onApplied: (t: Transcript) => void
  onSeek: (seconds: number) => void
}) {
  const { data: status } = useAiStatus()
  const key = `${transcriptKey}/smart-cleanup`
  const { data: job, mutate } = useSWR<CleanupState>(key, (k: string) => api.get<CleanupState>(k), {
    refreshInterval: (latest) => (latest?.status === 'running' ? 2000 : 0),
  })
  const [open, setOpen] = React.useState(false)
  const [picked, setPicked] = React.useState<Set<string>>(() => new Set())
  const [seenJob, setSeenJob] = React.useState<CleanupState | undefined>(undefined)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [dismissed, setDismissed] = React.useState(false)

  // New results: tick the confident ones and show them.
  if (job !== seenJob) {
    setSeenJob(job)
    if (job?.status === 'ready' && seenJob?.status === 'running') {
      setPicked(new Set(job.suggestions.filter((s) => s.confidence >= 0.7).flatMap((s) => idsOf(s))))
      setOpen(true)
      setDismissed(false)
    }
  }

  async function start() {
    setError(null)
    setDismissed(false)
    try {
      await mutate(await api.post<CleanupState>(key, { script_asset_ids: scriptAssetIds }), { revalidate: false })
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : 'Could not start Smart cleanup.')
    }
  }

  const suggestions = job?.status === 'ready' && !dismissed ? job.suggestions : []
  const stale = job?.segment_count !== undefined && job.segment_count !== segmentCount
  const removals = suggestions.filter((s) => s.remove)
  const speakers = suggestions.filter((s) => !s.remove && s.speaker)

  async function apply() {
    setBusy(true)
    setError(null)
    try {
      const count = segmentCount
      let latest: Transcript | null = null
      // Speakers first (indexes still match), then removals.
      const bySpeaker = new Map<string, number[]>()
      for (const s of speakers) if (picked.has(`s${s.i}`)) bySpeaker.set(s.speaker!, [...(bySpeaker.get(s.speaker!) ?? []), s.i])
      for (const [speaker, indexes] of bySpeaker) {
        latest = await api.post<Transcript>(`${transcriptKey}/segments/speaker`, { indexes, speaker, expect_count: count })
      }
      const gone = removals.filter((s) => picked.has(`r${s.i}`)).map((s) => s.i)
      if (gone.length) {
        latest = await api.post<Transcript>(`${transcriptKey}/segments/delete`, { indexes: gone, expect_count: count })
      }
      if (latest) onApplied(latest)
      setDismissed(true)
      setOpen(false)
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : 'Could not apply those changes.')
    } finally {
      setBusy(false)
    }
  }

  if (!status) return null
  if (!status.enabled) {
    return (
      <p className="flex items-center gap-1.5 text-[11px] text-text-tertiary" title="Add ANTHROPIC_API_KEY to the server's .env.prod">
        <Sparkles className="h-3 w-3" /> Smart cleanup: AI isn&apos;t set up on this server yet.
      </p>
    )
  }

  const running = job?.status === 'running'
  const toggle = (id: string) =>
    setPicked((cur) => {
      const next = new Set(cur)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  return (
    <div className={compact ? 'min-w-0 rounded border border-border px-2 text-xs' : 'rounded-lg border border-accent/30 bg-accent/5 px-2.5 py-2'}>
      <div className={compact ? 'flex h-[26px] items-center gap-1.5' : 'flex items-center gap-2'}>
        <Sparkles className="h-3.5 w-3.5 shrink-0 text-accent" />
        <span className="min-w-0 flex-1 truncate text-xs text-text-secondary">
          {running
            ? `Smart cleanup… ${job?.progress ?? 0}%`
            : suggestions.length
              ? `${removals.length} to remove · ${speakers.length} speaker${speakers.length === 1 ? '' : 's'}`
              : job?.status === 'failed'
                ? job.error || 'Smart cleanup failed.'
                : compact ? 'Smart cleanup' : 'Smart cleanup: speakers and lines to remove'}
        </span>
        {running ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
        ) : suggestions.length ? (
          <button type="button" onClick={() => setOpen((v) => !v)} className="text-xs text-accent hover:underline">
            {open ? 'Hide' : 'Review'}
          </button>
        ) : (
          <button
            type="button"
            onClick={start}
            className={compact ? 'h-5 shrink-0 rounded bg-accent-muted px-2 text-accent hover:underline' : 'h-6 rounded bg-accent px-2 text-[11px] font-medium text-white hover:bg-accent/90'}
            title={`Uses Claude (${status.model}). This month: $${status.month.usd.toFixed(2)} over ${status.month.calls} calls`}
          >
            {job?.status === 'ready' || job?.status === 'failed' ? 'Run again' : 'Run'}
          </button>
        )}
      </div>
      {error && <p className="mt-1.5 text-[11px] text-status-error">{error}</p>}
      {!running && job?.status === 'ready' && job.note && <p className="mt-1.5 text-[11px] text-text-tertiary">{job.note}</p>}
      {open && suggestions.length > 0 && (
        <div className="mt-2 space-y-2">
          {stale && (
            <p className="text-[11px] text-amber-400">
              The transcript changed since this ran: run it again before applying.
            </p>
          )}
          <div className="max-h-72 space-y-0.5 overflow-y-auto">
            {suggestions.map((s) => {
              const id = s.remove ? `r${s.i}` : `s${s.i}`
              return (
                <label key={id} className="flex cursor-pointer items-start gap-2 rounded px-1 py-1 text-xs hover:bg-white/5">
                  <input
                    type="checkbox"
                    className="mt-0.5 accent-[var(--accent)]"
                    checked={picked.has(id)}
                    onChange={() => toggle(id)}
                  />
                  {s.remove ? (
                    <Trash2 className="mt-0.5 h-3 w-3 shrink-0 text-status-error" />
                  ) : (
                    <UserRound className="mt-0.5 h-3 w-3 shrink-0 text-accent" />
                  )}
                  <span className="min-w-0 flex-1">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.preventDefault()
                        onSeek(s.start)
                      }}
                      className="mr-1.5 font-mono text-[10px] text-text-tertiary hover:text-accent"
                    >
                      {formatTimecode(s.start)}
                    </button>
                    {s.remove ? (
                      <span className="text-text-secondary line-through decoration-status-error/60">{s.text}</span>
                    ) : (
                      <span className="text-text-secondary">
                        <span className="font-medium text-text-primary">{s.speaker}</span>: {s.text}
                      </span>
                    )}
                    <span className={cn('block text-[10px]', s.confidence >= 0.7 ? 'text-text-tertiary' : 'text-amber-400/80')}>
                      {s.reason}
                      {s.confidence < 0.7 && ' · unsure'}
                    </span>
                  </span>
                </label>
              )
            })}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={apply}
              disabled={busy || stale || picked.size === 0}
              className="h-7 rounded bg-accent px-2.5 text-xs font-medium text-white hover:bg-accent/90 disabled:opacity-50"
            >
              {busy ? 'Applying…' : `Apply ${picked.size}`}
            </button>
            <button
              type="button"
              onClick={() => setPicked(new Set(suggestions.flatMap((s) => idsOf(s))))}
              className="text-xs text-text-secondary hover:text-text-primary"
            >
              All
            </button>
            <button type="button" onClick={() => setPicked(new Set())} className="text-xs text-text-secondary hover:text-text-primary">
              None
            </button>
            <span className="flex-1" />
            <button
              type="button"
              onClick={() => setDismissed(true)}
              aria-label="Dismiss suggestions"
              className="inline-flex h-6 w-6 items-center justify-center rounded text-text-tertiary hover:bg-bg-hover"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

function idsOf(s: Suggestion): string[] {
  return [s.remove ? `r${s.i}` : `s${s.i}`]
}
