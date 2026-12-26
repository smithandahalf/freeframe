'use client'

/**
 * Smart cleanup (fork): Claude reads the transcript with the script and the
 * cut's music cues and suggests speakers and lines to remove. Nothing changes
 * until the editor applies the suggestions they tick.
 */
import * as React from 'react'
import * as Popover from '@radix-ui/react-popover'
import useSWR from 'swr'
import { Loader2, Sparkles, Trash2, UserRound, X } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { cn, formatTimecode } from '@/lib/utils'
import type { Transcript, TranscriptSegment } from '@/lib/transcripts'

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
  job?: string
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

// Older cleanup results stay in Redis after the transcript is edited. Never use
// a line number alone to decide that a suggestion still belongs to this cut.
function matches(job: CleanupState, lines: TranscriptSegment[]) {
  return job.segment_count === lines.length && job.suggestions.every(s => {
    const line = lines[s.i]
    return line && line.start === s.start && (line.text === s.text || (line.text.length > 300 && Array.from(line.text).slice(0, 300).join('') === s.text))
  })
}

function summary(speakers: number, removed: number) {
  const labels = `${speakers} speaker assignment${speakers === 1 ? '' : 's'}`
  const lines = `${removed} line${removed === 1 ? '' : 's'}`
  if (!removed) return `Saved ${labels}.`
  if (!speakers) return `Removed ${lines}.`
  return `Saved ${labels} and removed ${lines}.`
}

// Store only counts for this run, never dialogue or speaker names.
function readReceipt(key: string, job?: string) {
  if (!job) return null
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) ?? 'null')
    if (saved?.job === job && Number.isInteger(saved.speakers) && Number.isInteger(saved.removed)) {
      return summary(saved.speakers, saved.removed)
    }
  } catch { /* Session storage may be unavailable in an embedded player. */ }
  return null
}

export function SmartCleanup({
  transcriptKey,
  segments,
  scriptAssetIds,
  onApplied,
  onSeek,
  compact = false,
}: {
  compact?: boolean
  transcriptKey: string
  segments: TranscriptSegment[]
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

  const receiptKey = `cleanup-applied:${transcriptKey}`
  const [receipt, setReceipt] = React.useState<string | null>(() => readReceipt(receiptKey, job?.job))

  // New results: tick the confident ones and show them.
  if (job !== seenJob) {
    setSeenJob(job)
    if (job?.job !== seenJob?.job || job?.status !== seenJob?.status) {
      setError(null)
      setReceipt(readReceipt(receiptKey, job?.job))
      setDismissed(false)
      setPicked(new Set())
      setOpen(false)
    }
    if (job?.status === 'ready' && seenJob?.status === 'running') {
      setPicked(new Set(job.suggestions.filter((s) => s.confidence >= 0.7).map(idOf)))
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

  const stale = React.useMemo(() => job?.status === 'ready' && !receipt && !busy && !matches(job, segments),
    [job, receipt, busy, segments])
  const suggestions = job?.status === 'ready' && !dismissed && !stale && !receipt
    ? job.suggestions.filter(s => s.remove || (s.speaker && !segments[s.i]?.speaker_manual && segments[s.i]?.speaker !== s.speaker))
    : []
  const removals = suggestions.filter(s => s.remove)
  const speakers = suggestions.filter(s => !s.remove)

  const selected = suggestions.filter(s => picked.has(idOf(s)))

  async function apply() {
    if (busy || stale || !selected.length || job?.status !== 'ready') return
    setBusy(true)
    setError(null)
    let latest: Transcript | null = null
    let assigned = 0
    let removed = 0
    let writing = false
    try {
      // A transcription may have finished while the review list was open.
      const fresh = await api.get<Transcript>(transcriptKey)
      if (fresh.status !== 'ready' || !matches(job, fresh.segments) ||
          selected.some(s => fresh.segments[s.i].speaker !== segments[s.i].speaker ||
            fresh.segments[s.i].speaker_manual !== segments[s.i].speaker_manual)) {
        onApplied(fresh)
        setDismissed(true)
        setError('No changes saved. The transcript changed. Run Smart cleanup again.')
        return
      }
      const count = fresh.segments.length
      const bySpeaker = new Map<string, number[]>()
      const gone: number[] = []
      for (const s of selected) {
        if (s.remove) gone.push(s.i)
        else if (s.speaker) {
          if (!bySpeaker.has(s.speaker)) bySpeaker.set(s.speaker, [])
          bySpeaker.get(s.speaker)!.push(s.i)
        }
      }
      writing = true
      for (const [speaker, indexes] of bySpeaker) {
        latest = await api.post<Transcript>(`${transcriptKey}/segments/speaker`, { indexes, speaker, expect_count: count })
        if (indexes.some(i => latest?.segments[i]?.speaker !== speaker)) throw new Error('Unconfirmed speaker')
        assigned += indexes.length
      }
      if (gone.length) {
        latest = await api.post<Transcript>(`${transcriptKey}/segments/delete`, { indexes: gone, expect_count: count })
        if (latest.segments.length !== count - gone.length) throw new Error('Unconfirmed removal')
        removed = gone.length
      }
      setReceipt(summary(assigned, removed))
      if (job.job) {
        try {
          sessionStorage.setItem(receiptKey, JSON.stringify({ job: job.job, speakers: assigned, removed }))
        } catch { /* Keep the in-memory confirmation. */ }
      }
      setDismissed(true)
      setPicked(new Set())
      setOpen(false)
      if (latest) onApplied(latest)
    } catch (err) {
      // Each request commits independently. Reconcile even if the last response was lost.
      if (writing) {
        try { latest = await api.get<Transcript>(transcriptKey) } catch { /* Keep the last confirmed response. */ }
        if (latest) onApplied(latest)
      }
      const detail = err instanceof ApiError ? err.detail : 'Check the transcript before retrying.'
      setError(writing
        ? `Cleanup stopped. Confirmed ${assigned} speaker assignment${assigned === 1 ? '' : 's'} and ${removed} removal${removed === 1 ? '' : 's'}. ${detail}`
        : 'Could not verify the transcript. No changes saved. Try again.')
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

  const notice = error || receipt || (stale ? 'Earlier suggestions cleared because the transcript changed.'
    : job?.status === 'failed' ? job.error || 'Smart cleanup failed.' : job?.note)
  const count = `${removals.length} to remove · ${speakers.length} speaker assignment${speakers.length === 1 ? '' : 's'}`
  const title = running ? `Smart cleanup… ${job?.progress ?? 0}%`
    : notice || (suggestions.length ? count : 'Smart cleanup')
  return (
    <Popover.Root open={open && suggestions.length > 0} onOpenChange={setOpen}>
      <div className={cn('flex h-7 min-w-0 max-w-full !flex-nowrap items-center gap-1.5 rounded border border-border px-2 text-xs',
        compact && 'max-w-[min(100%,17rem)]')}>
        <Sparkles aria-label="Smart cleanup" className="h-3.5 w-3.5 shrink-0 text-accent" />
        <span role={error?'alert':'status'} title={title}
          className={cn('min-w-0 flex-1 truncate', error?'text-status-error':'text-text-secondary')}>
          {compact && receipt && !error ? receipt.replace(/speaker assignments?/, 'assigned').replace('Saved ', '').replace(' and removed ', ' · removed ') : title}
        </span>
        {running ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
        ) : suggestions.length ? (
          <Popover.Trigger type="button" className="shrink-0 text-xs text-accent hover:underline">
            {open ? 'Hide' : 'Review'}
          </Popover.Trigger>
        ) : (
          <button
            type="button"
            onClick={start}
            className={compact ? 'h-5 shrink-0 rounded bg-accent-muted px-2 text-accent hover:underline' : 'h-6 rounded bg-accent px-2 text-[11px] font-medium text-white hover:bg-accent/90'}
            disabled={busy || !segments.length}
            title={`Uses Claude (${status.model}). This month: $${status.month.usd.toFixed(2)} over ${status.month.calls} calls`}
          >
            {job?.status === 'ready' || job?.status === 'failed' ? 'Run again' : 'Run'}
          </button>
        )}
      </div>
      {suggestions.length > 0 && <Popover.Portal>
        <Popover.Content aria-label="Smart cleanup suggestions" align="end" sideOffset={6} collisionPadding={12}
          onEscapeKeyDown={e=>e.stopPropagation()}
          className="z-[100] flex max-h-[min(75dvh,var(--radix-popover-content-available-height))] w-[min(32rem,calc(100vw-24px))] flex-col gap-2 rounded-lg border border-border bg-bg-secondary p-3 text-xs text-text-secondary shadow-2xl">
          <div className="flex shrink-0 items-center gap-2">
            <strong className="text-text-primary">Smart cleanup</strong>
            <span className="min-w-0 flex-1 truncate">{count}</span>
            <Popover.Close aria-label="Close suggestions" className="rounded p-1 hover:bg-bg-hover"><X className="h-4 w-4" /></Popover.Close>
          </div>
          {notice && <p className="shrink-0">{notice}</p>}
          <div className="min-h-0 space-y-0.5 overflow-y-auto overscroll-contain">
            {suggestions.map((s) => {
              const id = idOf(s)
              return (
                <label key={id} className="flex cursor-pointer items-start gap-2 rounded px-1 py-1 text-xs hover:bg-white/5">
                  <input
                    type="checkbox"
                    disabled={busy}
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
          <fieldset disabled={busy} className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={apply}
              disabled={busy || stale || !selected.length}
              className="h-7 rounded bg-accent px-2.5 text-xs font-medium text-white hover:bg-accent/90 disabled:opacity-50"
            >
              {busy ? 'Applying…' : `Apply ${selected.length}`}
            </button>
            <button
              type="button"
              onClick={() => setPicked(new Set(suggestions.map(idOf)))}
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
              onClick={() => {setDismissed(true);setOpen(false)}}
              aria-label="Dismiss suggestions"
              className="inline-flex h-6 px-1 items-center justify-center rounded text-text-tertiary hover:bg-bg-hover"
            >
              Dismiss
            </button>
          </fieldset>
        </Popover.Content>
      </Popover.Portal>}
    </Popover.Root>
  )
}

function idOf(s: Suggestion): string {
  return s.remove ? `r${s.i}` : `s${s.i}`
}
