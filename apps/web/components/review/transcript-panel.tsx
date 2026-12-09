'use client'

import * as React from 'react'
import useSWR from 'swr'
import { Captions, Download, FileText, Loader2, RefreshCw, Search, Sparkles } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { cn, formatTimecode } from '@/lib/utils'
import { useReviewStore } from '@/stores/review-store'
import { useCaptionsStore } from '@/stores/captions-store'
import { downloadCaptions, segmentAt, transcriptKey, TRANSCRIPT_LANGUAGES, type Transcript } from '@/lib/transcripts'

interface TranscriptPanelProps {
  assetId: string
  versionId: string
  canRequest: boolean
}

function highlight(text: string, query: string): React.ReactNode {
  if (!query) return text
  const i = text.toLowerCase().indexOf(query.toLowerCase())
  if (i < 0) return text
  return (
    <>
      {text.slice(0, i)}
      <mark className="bg-accent/30 text-text-primary rounded-sm">{text.slice(i, i + query.length)}</mark>
      {text.slice(i + query.length)}
    </>
  )
}

export function TranscriptPanel({ assetId, versionId, canRequest }: TranscriptPanelProps) {
  const key = transcriptKey(assetId, versionId)
  const { data, mutate, isLoading } = useSWR<Transcript>(key, () => api.get<Transcript>(key), {
    // Poll only while the worker has the job.
    refreshInterval: (latest) => (latest?.status === 'queued' ? 5000 : 0),
  })
  const playheadTime = useReviewStore((s) => s.playheadTime)
  const seekTo = useReviewStore((s) => s.seekTo)
  const { showCaptions, setShowCaptions, transcriptLanguage, setTranscriptLanguage } = useCaptionsStore()
  const [query, setQuery] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const listRef = React.useRef<HTMLDivElement>(null)

  const segments = data?.segments ?? []
  const active = segmentAt(segments, playheadTime)
  const shown = React.useMemo(() => {
    const q = query.trim().toLowerCase()
    return segments
      .map((s, i) => ({ ...s, i }))
      .filter((s) => !q || s.text.toLowerCase().includes(q))
  }, [segments, query])

  // Keep the line being spoken in view, unless the reader is searching.
  React.useEffect(() => {
    if (query || active < 0) return
    const el = listRef.current?.querySelector<HTMLElement>(`[data-seg="${active}"]`)
    el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [active, query])

  async function request() {
    setBusy(true)
    setError(null)
    try {
      await mutate(await api.post<Transcript>(key, { language }), { revalidate: false })
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : 'Could not start the transcription.')
    } finally {
      setBusy(false)
    }
  }

  async function exportAs(format: 'srt' | 'vtt') {
    setError(null)
    try {
      await downloadCaptions(assetId, versionId, format)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed')
    }
  }

  if (isLoading && !data) {
    return (
      <div className="flex-1 flex items-center justify-center text-text-tertiary">
        <Loader2 className="h-4 w-4 animate-spin" />
      </div>
    )
  }

  const status = data?.status ?? 'none'
  // The person's last pick, else the server's default, else English.
  const language = transcriptLanguage ?? data?.default_language ?? 'en'
  const languagePicker = canRequest && data?.enabled && (
    <select
      value={language}
      onChange={(e) => setTranscriptLanguage(e.target.value)}
      disabled={busy || status === 'queued'}
      aria-label="Transcription language"
      title="Language to transcribe in"
      className="h-8 max-w-[150px] rounded-md bg-bg-tertiary border border-border px-2 text-xs text-text-primary focus:outline-none focus:border-accent disabled:opacity-50"
    >
      {TRANSCRIPT_LANGUAGES.map((l) => (
        <option key={l.code} value={l.code}>{l.label}</option>
      ))}
    </select>
  )
  const requestButton = canRequest && data?.enabled && (
    <button
      type="button"
      onClick={request}
      disabled={busy || status === 'queued'}
      className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md bg-accent text-text-inverse text-xs font-medium hover:bg-accent-hover disabled:opacity-50"
    >
      {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : status === 'none' ? <Sparkles className="h-3.5 w-3.5" /> : <RefreshCw className="h-3.5 w-3.5" />}
      {status === 'none' ? 'Transcribe' : 'Transcribe again'}
    </button>
  )

  // Lines arrive window by window on long files; show them as they come.
  const partial = status === 'queued' && segments.length > 0
  if (status !== 'ready' && !partial) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-3 p-6 text-center">
        <FileText className="h-8 w-8 text-text-tertiary" />
        {status === 'queued' && (
          <p className="text-sm text-text-secondary inline-flex items-center gap-2">
            <Loader2 className="h-4 w-4 animate-spin" /> Transcribing… this page updates on its own.
          </p>
        )}
        {status === 'failed' && (
          <p className="text-sm text-red-400">{data?.error || 'The transcription failed.'}</p>
        )}
        {status === 'none' && (
          <p className="text-sm text-text-secondary">
            {data?.enabled ? 'No transcript for this version yet.' : 'Transcription is not set up on this server.'}
          </p>
        )}
        <div className="flex items-center gap-2">
          {languagePicker}
          {requestButton}
        </div>
        {error && <p className="text-xs text-red-400">{error}</p>}
      </div>
    )
  }

  return (
    <div className="flex-1 flex flex-col min-h-0">
      <div className="px-4 pb-2 space-y-2 shrink-0">
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-text-tertiary" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search the transcript"
            aria-label="Search the transcript"
            className="w-full h-8 pl-8 pr-2 rounded-md bg-bg-tertiary border border-border text-xs text-text-primary placeholder:text-text-tertiary focus:outline-none focus:border-accent"
          />
        </div>
        {partial && (
          <div className="space-y-1">
            <p className="text-xs text-text-secondary inline-flex items-center gap-1.5">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Transcribing… {Math.round((data?.progress ?? 0) * 100)}%. More lines appear as they are done.
            </p>
            <div className="h-1 w-full rounded bg-bg-tertiary overflow-hidden">
              <div className="h-full bg-accent transition-[width] duration-500" style={{ width: `${Math.round((data?.progress ?? 0) * 100)}%` }} />
            </div>
          </div>
        )}
        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            onClick={() => setShowCaptions(!showCaptions)}
            aria-pressed={showCaptions}
            className={cn(
              'inline-flex items-center gap-1 h-7 px-2 rounded text-xs font-medium border',
              showCaptions ? 'bg-accent/15 border-accent/40 text-text-primary' : 'border-border text-text-secondary hover:bg-bg-hover',
            )}
          >
            <Captions className="h-3.5 w-3.5" /> Captions {showCaptions ? 'on' : 'off'}
          </button>
          {!partial && <button type="button" onClick={() => exportAs('srt')} className="inline-flex items-center gap-1 h-7 px-2 rounded text-xs border border-border text-text-secondary hover:bg-bg-hover">
            <Download className="h-3.5 w-3.5" /> SRT
          </button>}
          {!partial && <button type="button" onClick={() => exportAs('vtt')} className="inline-flex items-center gap-1 h-7 px-2 rounded text-xs border border-border text-text-secondary hover:bg-bg-hover">
            <Download className="h-3.5 w-3.5" /> VTT
          </button>}
          <span className="flex-1" />
          {languagePicker}
          {requestButton}
        </div>
        {error && <p className="text-xs text-red-400">{error}</p>}
        {query && (
          <p className="text-[11px] text-text-tertiary">
            {shown.length} {shown.length === 1 ? 'match' : 'matches'}
          </p>
        )}
      </div>
      <div ref={listRef} className="flex-1 overflow-y-auto px-2 pb-4">
        {shown.map((s) => (
          <button
            key={s.i}
            type="button"
            data-seg={s.i}
            onClick={() => seekTo(s.start)}
            className={cn(
              'w-full text-left flex gap-3 px-2 py-1.5 rounded-md text-[13px] leading-snug transition-colors',
              s.i === active ? 'bg-accent/15 text-text-primary' : 'text-text-secondary hover:bg-bg-hover',
            )}
          >
            <span className="shrink-0 w-[68px] font-mono text-[11px] text-text-tertiary pt-0.5">{formatTimecode(s.start)}</span>
            <span>{highlight(s.text, query.trim())}</span>
          </button>
        ))}
        {shown.length === 0 && <p className="text-xs text-text-tertiary text-center py-6">Nothing matches.</p>}
      </div>
      {data?.language && (
        <p className="px-4 py-2 text-[10px] text-text-tertiary border-t border-border shrink-0">
          Language: {data.language.toUpperCase()}
        </p>
      )}
    </div>
  )
}

/** The current line over the picture, when captions are on and a transcript exists. */
export function CaptionsOverlay({ assetId, versionId }: { assetId: string; versionId: string }) {
  const showCaptions = useCaptionsStore((s) => s.showCaptions)
  const key = transcriptKey(assetId, versionId)
  const { data } = useSWR<Transcript>(showCaptions ? key : null, () => api.get<Transcript>(key), {
    refreshInterval: (latest) => (latest?.status === 'queued' ? 5000 : 0),
  })
  const playheadTime = useReviewStore((s) => s.playheadTime)
  if (!showCaptions || !data || (data.status !== 'ready' && data.segments.length === 0)) return null
  const i = segmentAt(data.segments, playheadTime)
  if (i < 0) return null
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-[8%] flex justify-center px-6 z-10">
      <span className="max-w-[80%] text-center text-white text-base md:text-lg leading-snug px-3 py-1 rounded bg-black/70 [text-wrap:balance]">
        {data.segments[i].text}
      </span>
    </div>
  )
}
