'use client'

import * as React from 'react'
import useSWR from 'swr'
import { Captions, Download, FileText, Loader2, RefreshCw, Search, Sparkles, Users } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { cn, formatTimecode } from '@/lib/utils'
import { useReviewStore } from '@/stores/review-store'
import { useCaptionsStore } from '@/stores/captions-store'
import { downloadCaptions, segmentAt, speakerColor, transcriptKey, TRANSCRIPT_LANGUAGES, type Transcript } from '@/lib/transcripts'
import type { AssetResponse } from '@/types'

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
  const [speakerFilter, setSpeakerFilter] = React.useState('')
  const [scriptId, setScriptId] = React.useState('')
  const projectId = useReviewStore((s) => s.currentAsset?.project_id)
  // PDFs in this project, to pick a script from. Fetched only for editors.
  const { data: projectAssets } = useSWR<AssetResponse[]>(
    canRequest && projectId ? `/projects/${projectId}/assets` : null,
    (k: string) => api.get<AssetResponse[]>(k),
  )
  const scripts = React.useMemo(
    () => (projectAssets ?? []).filter((a) => a.asset_type === 'document'),
    [projectAssets],
  )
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
      .filter((s) => !speakerFilter || (speakerFilter === '-' ? !s.speaker : s.speaker === speakerFilter))
  }, [segments, query, speakerFilter])
  const speakers = data?.speakers ?? []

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

  async function matchSpeakers() {
    const chosen = scriptId || data?.script_asset_id || scripts[0]?.id
    if (!chosen) return
    setBusy(true)
    setError(null)
    try {
      await mutate(await api.post<Transcript>(`${key}/speakers`, { script_asset_id: chosen }), { revalidate: false })
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : 'Could not match speakers.')
    } finally {
      setBusy(false)
    }
  }

  async function setSpeaker(index: number, value: string) {
    let name: string | null = value
    if (value === '__other') {
      name = window.prompt('Speaker name')?.trim() || null
      if (!name) return
    }
    if (value === '__none') name = null
    setError(null)
    try {
      await mutate(await api.patch<Transcript>(`${key}/segments/${index}`, { speaker: name }), { revalidate: false })
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : 'Could not change the speaker.')
    }
  }

  async function exportAs(format: 'srt' | 'vtt') {
    setError(null)
    try {
      await downloadCaptions(assetId, versionId, format, speakers.length > 0)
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
        {!partial && canRequest && scripts.length > 0 && (
          <div className="flex items-center gap-1.5">
            <Users className="h-3.5 w-3.5 text-text-tertiary shrink-0" />
            <select
              value={scriptId || data?.script_asset_id || scripts[0]?.id || ''}
              onChange={(e) => setScriptId(e.target.value)}
              aria-label="Script to match speakers against"
              className="h-7 min-w-0 flex-1 rounded bg-bg-tertiary border border-border px-1.5 text-xs text-text-primary focus:outline-none focus:border-accent"
            >
              {scripts.map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
            <button
              type="button"
              onClick={matchSpeakers}
              disabled={busy}
              title="Label each line with the script character it best matches"
              className="h-7 px-2 rounded text-xs font-medium border border-border text-text-secondary hover:bg-bg-hover disabled:opacity-50 shrink-0"
            >
              {speakers.length ? 'Match again' : 'Match speakers'}
            </button>
          </div>
        )}
        {speakers.length > 0 && (
          <select
            value={speakerFilter}
            onChange={(e) => setSpeakerFilter(e.target.value)}
            aria-label="Show lines by speaker"
            className="h-7 w-full rounded bg-bg-tertiary border border-border px-1.5 text-xs text-text-primary focus:outline-none focus:border-accent"
          >
            <option value="">All speakers</option>
            {speakers.map((n) => <option key={n} value={n}>{n}</option>)}
            <option value="-">Unlabelled</option>
          </select>
        )}
        {error && <p className="text-xs text-red-400">{error}</p>}
        {query && (
          <p className="text-[11px] text-text-tertiary">
            {shown.length} {shown.length === 1 ? 'match' : 'matches'}
          </p>
        )}
      </div>
      <div ref={listRef} className="flex-1 overflow-y-auto px-2 pb-4">
        {shown.map((s) => (
          <div
            key={s.i}
            data-seg={s.i}
            className={cn(
              'rounded-md transition-colors',
              s.i === active ? 'bg-accent/15 text-text-primary' : 'text-text-secondary hover:bg-bg-hover',
            )}
          >
            {(s.speaker || (canRequest && speakers.length > 0)) && (
              <div className="px-2 pt-1.5 flex items-center gap-1 text-[11px] font-semibold">
                {canRequest ? (
                  <select
                    value={s.speaker ?? '__none'}
                    onChange={(e) => setSpeaker(s.i, e.target.value)}
                    aria-label="Speaker of this line"
                    title={s.speaker_confidence !== undefined && s.speaker_confidence < 1
                      ? `Best guess from the script (${Math.round(s.speaker_confidence * 100)}% match)` : undefined}
                    className="bg-transparent border-none p-0 pr-1 cursor-pointer focus:outline-none"
                    style={{ color: s.speaker ? speakerColor(s.speaker) : undefined, opacity: s.speaker && (s.speaker_confidence ?? 1) < 0.75 ? 0.7 : 1 }}
                  >
                    <option value="__none">Unknown</option>
                    {[...new Set([...(s.speaker ? [s.speaker] : []), ...speakers])].map((n) => (
                      <option key={n} value={n}>{n}</option>
                    ))}
                    <option value="__other">Other…</option>
                  </select>
                ) : (
                  <span style={{ color: speakerColor(s.speaker!) }}>{s.speaker}</span>
                )}
                {s.speaker && (s.speaker_confidence ?? 1) < 0.75 && (
                  <span className="text-text-tertiary font-normal" title="Best guess: check it">?</span>
                )}
              </div>
            )}
            <button
              type="button"
              onClick={() => seekTo(s.start)}
              className="w-full text-left flex gap-3 px-2 py-1.5 text-[13px] leading-snug"
            >
              <span className="shrink-0 w-[68px] font-mono text-[11px] text-text-tertiary pt-0.5">{formatTimecode(s.start)}</span>
              <span>{highlight(s.text, query.trim())}</span>
            </button>
          </div>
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
        {data.segments[i].speaker && (
          <span className="font-semibold mr-1.5" style={{ color: speakerColor(data.segments[i].speaker!) }}>
            {data.segments[i].speaker}:
          </span>
        )}
        {data.segments[i].text}
      </span>
    </div>
  )
}
