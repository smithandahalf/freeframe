'use client'

import * as React from 'react'
import * as Popover from '@radix-ui/react-popover'
import useSWR from 'swr'
import { Captions, Check, Download, FileText, FileUp, ListChecks, Loader2, Pencil, RefreshCw, Search, Sparkles, Trash2, Users, X } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { cn, formatTimecode } from '@/lib/utils'
import { useReviewStore } from '@/stores/review-store'
import { useCaptionsStore } from '@/stores/captions-store'
import { useUploadStore } from '@/stores/upload-store'
import { useShallow } from 'zustand/react/shallow'
import { ProgressLine } from '@/components/shared/progress-line'
import { downloadCaptions, segmentAt, speakerColor, transcriptKey, TRANSCRIPT_LANGUAGES, type Transcript } from '@/lib/transcripts'
import type { AssetResponse } from '@/types'
import { SmartCleanup } from '@/components/review/smart-cleanup'

/** How far a swiped line opens to show its Delete. */
const SWIPE_OPEN = 76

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
  // Editing (editors only): a selection of line indexes, and one line being retyped.
  const [selected, setSelected] = React.useState<Set<number>>(() => new Set())
  const [anchor, setAnchor] = React.useState<number | null>(null)
  // Select mode: a tap on a line selects it instead of seeking (for touch, and
  // for anyone who doesn't reach for ⌘/Shift-click).
  const [selectMode, setSelectMode] = React.useState(false)
  const [editing, setEditing] = React.useState<number | null>(null)
  const [draft, setDraft] = React.useState('')
  // The scripts to match against (fork: several, e.g. the first script and a
  // reshoot script). null: whatever the transcript was last matched with.
  const [scriptIds, setScriptIds] = React.useState<string[] | null>(null)
  // Phones (fork): swipe a line left to show a red Delete for it.
  const [swiped, setSwiped] = React.useState<number | null>(null)
  const [dragX, setDragX] = React.useState<{ i: number; dx: number } | null>(null)
  const touchStart = React.useRef<{ i: number; x: number; y: number; horizontal: boolean | null } | null>(null)
  // A script PDF uploaded from here, until it lands and can be picked.
  const [scriptUpload, setScriptUpload] = React.useState<string | null>(null)
  const processingRef = React.useRef(false)
  const scriptInput = React.useRef<HTMLInputElement>(null)
  const projectId = useReviewStore((s) => s.currentAsset?.project_id)
  // PDFs in this project, to pick a script from. Fetched only for editors.
  const { data: projectAssets, mutate: mutateProjectAssets } = useSWR<AssetResponse[]>(
    canRequest && projectId ? `/projects/${projectId}/assets` : null,
    (k: string) => api.get<AssetResponse[]>(k),
    // While a script just uploaded is being read, check every 3 s.
    { refreshInterval: () => (processingRef.current ? 3000 : 0) },
  )
  // Screenplays written in FreeFrame (fork) can be picked too.
  const { data: screenplays, mutate: mutateScreenplays } = useSWR<{ id: string; title: string }[]>(
    canRequest && projectId ? `/projects/${projectId}/screenplays` : null,
    (k: string) => api.get<{ id: string; title: string }[]>(k),
  )
  const scripts = React.useMemo(
    () => [
      ...(projectAssets ?? []).filter((a) => a.asset_type === 'document').map((a) => ({ id: a.id, name: a.name, written: false })),
      ...(screenplays ?? []).map((p) => ({ id: p.id, name: `${p.title} (written here)`, written: true })),
    ],
    [projectAssets, screenplays],
  )
  // Plain values (a new object each time would re-render forever).
  const [upStatus, upAssetId, upProgress] = useUploadStore(
    useShallow((st) => {
      const f = scriptUpload ? st.files.find((x) => x.id === scriptUpload) : undefined
      return [f?.status ?? null, f?.assetId ?? null, f ? Math.round(f.progress) : 0] as const
    }),
  )
  const uploaded = upStatus ? { status: upStatus, assetId: upAssetId, progress: upProgress } : null
  // After the upload: the PDF is read on the server before it can be matched.
  const [processing, setProcessing] = React.useState<{ id: string; name: string } | null>(null)
  const [scriptError, setScriptError] = React.useState<string | null>(null)
  // Landed: pick it, and fetch the project's PDFs again so it's listed.
  React.useEffect(() => {
    if (!scriptUpload) return
    return useUploadStore.subscribe((st) => {
      const f = st.files.find((x) => x.id === scriptUpload)
      if (f?.status === 'complete' && f.assetId) {
        setScriptIds((cur) => [...(cur ?? []), f.assetId!])
        setProcessing({ id: f.assetId, name: f.fileName || 'Script' })
        processingRef.current = true
        setScriptUpload(null)
        void mutateProjectAssets()
      } else if (!f || f.status === 'failed' || f.status === 'cancelled') {
        if (f?.status === 'failed') setScriptError("The script didn't upload. Try again.")
        setScriptUpload(null)
      }
    })
  }, [scriptUpload, mutateProjectAssets])
  const procStatus = processing ? projectAssets?.find((a) => a.id === processing.id)?.latest_version?.processing_status ?? 'processing' : null
  React.useEffect(() => {
    processingRef.current = !!processing && procStatus !== 'ready' && procStatus !== 'failed'
  })
  const [seenProc, setSeenProc] = React.useState<string | null>(null)
  if (processing && procStatus !== seenProc) {
    setSeenProc(procStatus)
    if (procStatus === 'ready') setProcessing(null)
    if (procStatus === 'failed') {
      setProcessing(null)
      setScriptError(`Couldn't read “${processing.name}”. Is it a PDF with text?`)
    }
  }

  async function trashScript(id: string, name: string, written: boolean) {
    if (!window.confirm(`Move “${name}” to the trash? It can be restored from the project's trash${written ? '' : ' for 30 days'}.`)) return
    setScriptError(null)
    try {
      await api.delete(written ? `/screenplays/${id}` : `/assets/${id}`)
      setScriptIds((cur) => (cur ?? chosenScripts).filter((x) => x !== id))
      void mutateProjectAssets()
      void mutateScreenplays()
    } catch (err) {
      setScriptError(err instanceof ApiError ? err.detail : "Couldn't move that to the trash")
    }
  }
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const listRef = React.useRef<HTMLDivElement>(null)

  const chosenScripts = (
    scriptIds ??
    (data?.script_asset_ids?.length ? data.script_asset_ids : data?.script_asset_id ? [data.script_asset_id] : scripts[0] ? [scripts[0].id] : [])
  ).filter((id) => scripts.some((s) => s.id === id))
  const segments = React.useMemo(() => data?.segments ?? [], [data?.segments])
  const active = segmentAt(segments, playheadTime)
  const shown = React.useMemo(() => {
    const q = query.trim().toLowerCase()
    return segments
      .map((s, i) => ({ ...s, i }))
      .filter((s) => !q || s.text.toLowerCase().includes(q))
      .filter((s) => !speakerFilter || (speakerFilter === '-' ? !s.speaker : s.speaker === speakerFilter))
  }, [segments, query, speakerFilter])
  const speakers = data?.speakers ?? []
  const speakerCounts = React.useMemo(() => {
    const n = new Map<string, number>()
    for (const s of segments) if (s.speaker) n.set(s.speaker, (n.get(s.speaker) ?? 0) + 1)
    return n
  }, [segments])

  // Keep the line being spoken in view, unless the reader is searching.
  React.useEffect(() => {
    if (query || active < 0) return
    const el = listRef.current?.querySelector<HTMLElement>(`[data-seg="${active}"]`)
    el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [active, query])

  async function request(fresh = false) {
    if (fresh && !window.confirm('Start from scratch? Speakers you set, words you corrected, lines you deleted and speakers you removed are forgotten for this file.')) return
    setBusy(true)
    setError(null)
    try {
      await mutate(await api.post<Transcript>(key, { language, fresh }), { revalidate: false })
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : 'Could not start the transcription.')
    } finally {
      setBusy(false)
    }
  }

  async function matchSpeakers() {
    if (!chosenScripts.length) return
    setBusy(true)
    setError(null)
    try {
      await mutate(await api.post<Transcript>(`${key}/speakers`, { script_asset_ids: chosenScripts }), { revalidate: false })
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : 'Could not match speakers.')
    } finally {
      setBusy(false)
    }
  }

  /** Run an edit; `expect_count` lets the server refuse a stale view. */
  async function edit(call: () => Promise<Transcript>, failure: string) {
    setError(null)
    try {
      await mutate(await call(), { revalidate: false })
      return true
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : failure)
      if (err instanceof ApiError && err.status === 409) await mutate()
      return false
    }
  }

  function speakerChoice(value: string): string | null | undefined {
    if (value === '__none') return null
    if (value === '__other') return window.prompt('Speaker name')?.trim() || undefined
    return value
  }

  async function setSpeaker(index: number, value: string) {
    const name = speakerChoice(value)
    if (name === undefined) return
    await edit(
      () => api.patch<Transcript>(`${key}/segments/${index}`, { speaker: name, expect_count: segments.length }),
      'Could not change the speaker.',
    )
  }

  async function saveText(index: number) {
    const text = draft.trim()
    if (!text) return
    if (text === segments[index]?.text) { setEditing(null); return }
    const ok = await edit(
      () => api.patch<Transcript>(`${key}/segments/${index}`, { text, expect_count: segments.length }),
      'Could not save that line.',
    )
    if (ok) setEditing(null)
  }

  function toggleSelect(index: number, shift: boolean) {
    setSelected((prev) => {
      const next = new Set(prev)
      if (shift && anchor !== null) {
        // A range over the lines shown, so a search or speaker filter is respected.
        const order = shown.map((s) => s.i)
        const a = order.indexOf(anchor)
        const b = order.indexOf(index)
        if (a >= 0 && b >= 0) {
          for (const i of order.slice(Math.min(a, b), Math.max(a, b) + 1)) next.add(i)
          return next
        }
      }
      if (next.has(index)) next.delete(index)
      else next.add(index)
      return next
    })
    setAnchor(index)
  }

  const editable = canRequest && data?.status !== 'queued'

  function onLineTouchStart(i: number, e: React.TouchEvent) {
    if (!editable || editing !== null) return
    const t = e.touches[0]
    touchStart.current = { i, x: t.clientX, y: t.clientY, horizontal: null }
  }
  function onLineTouchMove(e: React.TouchEvent) {
    const st = touchStart.current
    if (!st) return
    const t = e.touches[0]
    const dx = t.clientX - st.x
    const dy = t.clientY - st.y
    if (st.horizontal === null && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) st.horizontal = Math.abs(dx) > Math.abs(dy)
    if (!st.horizontal) return
    const base = swiped === st.i ? -SWIPE_OPEN : 0
    setDragX({ i: st.i, dx: Math.max(-SWIPE_OPEN - 24, Math.min(0, base + dx)) })
  }
  function onLineTouchEnd() {
    const st = touchStart.current
    touchStart.current = null
    if (!st || !st.horizontal || !dragX) {
      setDragX(null)
      return
    }
    setSwiped(dragX.dx < -SWIPE_OPEN / 2 ? st.i : null)
    setDragX(null)
  }

  async function deleteLine(index: number) {
    setSwiped(null)
    await edit(
      () => api.post<Transcript>(`${key}/segments/delete`, { indexes: [index], expect_count: segments.length }),
      'Could not delete that line.',
    )
  }

  function pickScript(file: File | undefined) {
    if (!file || !projectId) return
    setScriptError(null)
    try {
      const id = useUploadStore.getState().startUpload(file, projectId, file.name.replace(/\.pdf$/i, ''))
      if (id) setScriptUpload(id)
    } catch {
      setScriptError("Couldn't start the upload")
    }
  }

  async function deleteSelected() {
    const n = selected.size
    if (!n || !window.confirm(`Delete ${n} line${n === 1 ? '' : 's'}? Transcribing again would bring them back.`)) return
    const ok = await edit(
      () => api.post<Transcript>(`${key}/segments/delete`, { indexes: [...selected], expect_count: segments.length }),
      'Could not delete those lines.',
    )
    if (ok) setSelected(new Set())
  }

  async function speakerForSelected(value: string) {
    const name = speakerChoice(value)
    if (name === undefined) return
    const ok = await edit(
      () => api.post<Transcript>(`${key}/segments/speaker`, { indexes: [...selected], speaker: name, expect_count: segments.length }),
      'Could not change those speakers.',
    )
    if (ok) setSelected(new Set())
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
    <span className="inline-flex items-center gap-1.5">
    <button
      type="button"
      onClick={() => request(false)}
      title={status === 'none' ? undefined : 'Transcribe again, keeping your speakers, corrections and deletions (they are matched to the new lines by their words)'}
      disabled={busy || status === 'queued'}
      className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md bg-accent text-text-inverse text-xs font-medium hover:bg-accent-hover disabled:opacity-50"
    >
      {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : status === 'none' ? <Sparkles className="h-3.5 w-3.5" /> : <RefreshCw className="h-3.5 w-3.5" />}
      {status === 'none' ? 'Transcribe' : 'Transcribe again'}
    </button>
    {status !== 'none' && (
      <button
        type="button"
        onClick={() => request(true)}
        disabled={busy || status === 'queued'}
        className="h-8 rounded-md px-2 text-[11px] text-text-tertiary hover:bg-bg-hover hover:text-text-primary disabled:opacity-50"
        title="Transcribe again and forget everything done by hand on this file"
      >
        From scratch
      </button>
    )}
    </span>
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
          {canRequest && !partial && (
            <button
              type="button"
              onClick={() => { setSelectMode(!selectMode); if (selectMode) setSelected(new Set()) }}
              aria-pressed={selectMode}
              title="Select lines to delete or change their speaker"
              className={cn(
                'inline-flex items-center gap-1 h-7 px-2 rounded text-xs font-medium border',
                selectMode ? 'bg-accent/15 border-accent/40 text-text-primary' : 'border-border text-text-secondary hover:bg-bg-hover',
              )}
            >
              <ListChecks className="h-3.5 w-3.5" /> Select
            </button>
          )}
          <span className="flex-1" />
          {languagePicker}
          {requestButton}
        </div>
        {!partial && canRequest && (
          <div className="flex items-center gap-1.5">
            <Users className="h-3.5 w-3.5 text-text-tertiary shrink-0" />
            <input
              ref={scriptInput}
              type="file"
              accept="application/pdf,.pdf"
              className="hidden"
              onChange={(e) => {
                pickScript(e.target.files?.[0])
                e.target.value = ''
              }}
            />
            <button
              type="button"
              onClick={() => scriptInput.current?.click()}
              disabled={!!uploaded && uploaded.status !== 'complete' && uploaded.status !== 'failed'}
              title="Upload the script as a PDF to match speakers against"
              className="h-7 px-2 inline-flex items-center gap-1 rounded text-xs font-medium border border-border text-text-secondary hover:bg-bg-hover disabled:opacity-60 shrink-0"
            >
              {uploaded && uploaded.status !== 'complete' && uploaded.status !== 'failed' ? (
                <><Loader2 className="h-3 w-3 animate-spin" />{uploaded.progress}%</>
              ) : (
                <><FileUp className="h-3 w-3" />{scripts.length ? '' : 'Upload script'}</>
              )}
            </button>
            {scripts.length > 0 && (
              <Popover.Root>
                <Popover.Trigger asChild>
                  <button
                    type="button"
                    aria-label="Scripts to match against"
                    className="h-7 min-w-0 flex-1 truncate rounded bg-bg-tertiary border border-border px-2 text-left text-xs text-text-primary focus:outline-none focus:border-accent"
                  >
                    {chosenScripts.length === 0
                      ? 'Pick scripts…'
                      : chosenScripts.length === 1
                        ? scripts.find((x) => x.id === chosenScripts[0])?.name
                        : `${chosenScripts.length} scripts`}
                  </button>
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Content
                    align="start"
                    sideOffset={4}
                    className="z-50 max-h-72 w-64 overflow-y-auto rounded-xl border border-white/10 bg-[#1a1a1f] p-2 shadow-2xl"
                  >
                    <p className="px-1 pb-1.5 text-[11px] text-text-tertiary">
                      Pick every script this cut draws on: the first script, reshoots, pickups.
                    </p>
                    {scripts.map((sc) => (
                      <label key={sc.id} className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1.5 text-xs text-text-primary hover:bg-white/5">
                        <input
                          type="checkbox"
                          className="accent-[var(--accent)]"
                          checked={chosenScripts.includes(sc.id)}
                          onChange={() =>
                            setScriptIds(
                              chosenScripts.includes(sc.id)
                                ? chosenScripts.filter((x) => x !== sc.id)
                                : [...chosenScripts, sc.id],
                            )
                          }
                        />
                        <span className="min-w-0 flex-1 truncate">{sc.name}</span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.preventDefault()
                            e.stopPropagation()
                            void trashScript(sc.id, sc.name, sc.written)
                          }}
                          className="shrink-0 rounded p-0.5 text-text-tertiary hover:bg-white/10 hover:text-status-error"
                          title="Move to the trash"
                          aria-label={`Move ${sc.name} to the trash`}
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </label>
                    ))}
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
            )}
            {scripts.length > 0 && (
            <button
              type="button"
              onClick={matchSpeakers}
              disabled={busy}
              title="Label each line with the script character it best matches"
              className="h-7 px-2 rounded text-xs font-medium border border-border text-text-secondary hover:bg-bg-hover disabled:opacity-50 shrink-0"
            >
              {speakers.length ? 'Match again' : 'Match speakers'}
            </button>
            )}
          </div>
        )}
        {!partial && canRequest && (uploaded || processing || scriptError) && (
          <div className="pl-5">
            {uploaded && uploaded.status !== 'complete' && uploaded.status !== 'failed' && (
              <ProgressLine label="Uploading the script" fraction={uploaded.progress / 100} />
            )}
            {processing && (
              <ProgressLine label={`Reading “${processing.name}”… it's picked as soon as it's ready`} fraction={null} />
            )}
            {scriptError && <p className="text-xs text-status-error">{scriptError}</p>}
          </div>
        )}
        {!partial && canRequest && segments.length > 0 && (
          <SmartCleanup
            transcriptKey={key}
            segmentCount={segments.length}
            scriptAssetIds={chosenScripts}
            onApplied={(t) => void mutate(t, { revalidate: false })}
            onSeek={(t) => seekTo(t)}
          />
        )}
        {!partial && canRequest && segments.length > 0 && chosenScripts.length > 0 && projectId && (
          <a
            href={`/projects/${projectId}/assets/${assetId}/script-map?v=${versionId}&s=${chosenScripts.join(',')}`}
            className="inline-flex items-center gap-1 self-start text-xs text-accent hover:underline"
            title="Where each scene of the chosen scripts plays in this cut"
          >
            <FileText className="h-3 w-3" /> Script map{chosenScripts.length > 1 ? ` (${chosenScripts.length} scripts)` : ''}
          </a>
        )}
        {canRequest && !partial && (speakers.length > 0 || (data?.excluded_speakers?.length ?? 0) > 0) && (
          <SpeakerList
            speakers={speakers}
            counts={speakerCounts}
            removed={data?.excluded_speakers ?? []}
            onRemove={(name, restore) =>
              edit(
                () => api.post<Transcript>(`${key}/speakers/remove`, { name, restore, expect_count: segments.length }),
                restore ? `Could not put ${name} back.` : `Could not remove ${name}.`,
              )
            }
          />
        )}
        {data?.carried && (data.carried.speakers || data.carried.words || data.carried.removed) ? (
          <p className="text-[11px] text-text-tertiary">
            Kept from before: {[
              data.carried.speakers ? `${data.carried.speakers} speaker${data.carried.speakers === 1 ? '' : 's'} you set` : '',
              data.carried.words ? `${data.carried.words} correction${data.carried.words === 1 ? '' : 's'}` : '',
              data.carried.removed ? `${data.carried.removed} deleted line${data.carried.removed === 1 ? '' : 's'}` : '',
            ].filter(Boolean).join(', ')}.
          </p>
        ) : null}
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
      {canRequest && !partial && (selected.size > 0 || selectMode) && (
        <div className="mx-2 mb-1 flex items-center gap-1.5 rounded-md border border-accent/40 bg-accent/10 px-2 py-1.5 text-xs shrink-0">
          <span className="font-medium text-text-primary">
            {selected.size > 0 ? `${selected.size} selected` : 'Click lines to select'}
          </span>
          <span className="flex-1" />
          <select
            value=""
            onChange={(e) => e.target.value && speakerForSelected(e.target.value)}
            aria-label="Set speaker for the selected lines"
            disabled={selected.size === 0}
            className="h-6 disabled:opacity-40 rounded bg-bg-tertiary border border-border px-1 text-xs text-text-primary"
          >
            <option value="">Set speaker…</option>
            {speakers.map((n) => <option key={n} value={n}>{n}</option>)}
            <option value="__other">Other…</option>
            <option value="__none">Clear speaker</option>
          </select>
          <button type="button" onClick={deleteSelected} disabled={selected.size === 0} className="inline-flex items-center gap-1 h-6 px-2 rounded text-red-400 hover:bg-red-400/10 disabled:opacity-40 disabled:hover:bg-transparent">
            <Trash2 className="h-3.5 w-3.5" /> Delete
          </button>
          <button type="button" onClick={() => { setSelected(new Set()); setSelectMode(false) }} aria-label="Clear selection" className="h-6 w-6 inline-flex items-center justify-center rounded text-text-tertiary hover:bg-bg-hover">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      <div ref={listRef} className="flex-1 overflow-y-auto px-2 pb-4">
        {shown.map((s) => (
          <div
            key={s.i}
            data-seg={s.i}
            className={cn(
              'group/line relative rounded-md transition-colors',
              s.i === active ? 'bg-accent/15 text-text-primary' : 'text-text-secondary hover:bg-bg-hover',
              // Selected: a tint and a slim bar at the left edge, Finder-style,
              // in place of a column of checkboxes.
              selected.has(s.i) &&
                'bg-accent/20 text-text-primary before:absolute before:left-0 before:top-1 before:bottom-1 before:w-[3px] before:rounded-full before:bg-accent',
              'overflow-hidden',
            )}
            onTouchStart={(e) => onLineTouchStart(s.i, e)}
            onTouchMove={onLineTouchMove}
            onTouchEnd={onLineTouchEnd}
            onTouchCancel={onLineTouchEnd}
          >
            {editable && (swiped === s.i || dragX?.i === s.i) && (
              <button
                type="button"
                onClick={() => deleteLine(s.i)}
                className="absolute inset-y-0 right-0 z-0 flex items-center justify-center bg-status-error px-3 text-xs font-medium text-white"
                style={{ width: SWIPE_OPEN }}
              >
                <Trash2 className="mr-1 h-3.5 w-3.5" /> Delete
              </button>
            )}
            <div
              className={cn('relative z-[1] bg-inherit', dragX?.i !== s.i && 'transition-transform duration-150')}
              style={{
                transform: `translateX(${dragX?.i === s.i ? dragX.dx : swiped === s.i ? -SWIPE_OPEN : 0}px)`,
                backgroundColor: swiped === s.i || dragX?.i === s.i ? 'var(--bg-primary)' : undefined,
              }}
              onClickCapture={(e) => {
                // A tap on a swiped-open line just closes it.
                if (swiped === s.i) {
                  e.stopPropagation()
                  e.preventDefault()
                  setSwiped(null)
                }
              }}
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
            {editing === s.i ? (
              <div className="flex gap-2 px-2 py-1.5">
                <span className="shrink-0 w-[68px] font-mono text-[11px] text-text-tertiary pt-1.5">{formatTimecode(s.start)}</span>
                <textarea
                  autoFocus
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); saveText(s.i) }
                    if (e.key === 'Escape') { e.preventDefault(); setEditing(null) }
                  }}
                  rows={Math.min(5, Math.max(2, Math.ceil(draft.length / 40)))}
                  aria-label="Line text"
                  className="flex-1 resize-none rounded bg-bg-tertiary border border-accent/50 px-2 py-1 text-[13px] text-text-primary focus:outline-none"
                />
                <div className="flex flex-col gap-1">
                  <button type="button" onClick={() => saveText(s.i)} aria-label="Save line" className="h-6 w-6 inline-flex items-center justify-center rounded text-accent hover:bg-accent/10"><Check className="h-3.5 w-3.5" /></button>
                  <button type="button" onClick={() => setEditing(null)} aria-label="Cancel" className="h-6 w-6 inline-flex items-center justify-center rounded text-text-tertiary hover:bg-bg-hover"><X className="h-3.5 w-3.5" /></button>
                </div>
              </div>
            ) : (
              <div className="flex items-start">
                {canRequest && !partial && (
                  // A round select mark at the line's edge: out of the way until
                  // the pointer is over the line, always shown once something is
                  // selected. Clicking it selects; Shift-click takes the range.
                  <button
                    type="button"
                    aria-label={selected.has(s.i) ? 'Deselect line' : 'Select line'}
                    aria-pressed={selected.has(s.i)}
                    onMouseDown={(e) => { if (e.shiftKey) e.preventDefault() }}
                    onClick={(e) => toggleSelect(s.i, e.shiftKey)}
                    className={cn(
                      'mt-[7px] ml-1 h-4 w-4 shrink-0 inline-flex items-center justify-center rounded-full border transition-opacity',
                      selected.has(s.i)
                        ? 'border-accent bg-accent text-white opacity-100'
                        : 'border-text-tertiary/60 hover:border-accent',
                      !selected.has(s.i) && (selected.size > 0 || selectMode ? 'opacity-100' : 'opacity-0 group-hover/line:opacity-100 focus-visible:opacity-100'),
                    )}
                  >
                    {selected.has(s.i) && <Check className="h-2.5 w-2.5" strokeWidth={3} />}
                  </button>
                )}
                <button
                  type="button"
                  onClick={(e) => {
                    if (canRequest && !partial && (selectMode || e.metaKey || e.ctrlKey || e.shiftKey)) {
                      toggleSelect(s.i, e.shiftKey)
                      return
                    }
                    seekTo(s.start)
                    // Hand the keyboard back to the player: a focused line kept
                    // a focus ring after Space started playback.
                    e.currentTarget.blur()
                  }}
                  className="flex-1 min-w-0 text-left flex gap-3 px-2 py-1.5 text-[13px] leading-snug rounded-md outline-none focus-visible:outline-none"
                  // Shift-click selects a range of lines, not a run of text.
                  onMouseDown={(e) => { if (e.shiftKey) e.preventDefault() }}
                >
                  <span className="shrink-0 w-[68px] font-mono text-[11px] text-text-tertiary pt-0.5">{formatTimecode(s.start)}</span>
                  <span>
                    {highlight(s.text, query.trim())}
                    {s.edited && <span className="ml-1 text-[10px] text-text-tertiary" title="Corrected by hand">(edited)</span>}
                  </span>
                </button>
                {canRequest && !partial && (
                  <button
                    type="button"
                    onClick={() => { setEditing(s.i); setDraft(s.text) }}
                    aria-label="Edit line"
                    title="Edit line"
                    className="mt-1 mr-1 h-6 w-6 shrink-0 inline-flex items-center justify-center rounded text-text-tertiary opacity-0 group-hover/line:opacity-100 focus:opacity-100 hover:bg-bg-hover"
                  >
                    <Pencil className="h-3 w-3" />
                  </button>
                )}
              </div>
            )}
            </div>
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


/** The speakers in this transcript, most lines first (fork): take one off the
 *  list (its lines lose the name; matching won't use it again, here or on the
 *  next transcript), or put a removed one back. */
function SpeakerList({
  speakers,
  counts,
  removed,
  onRemove,
}: {
  speakers: string[]
  counts: Map<string, number>
  removed: string[]
  onRemove: (name: string, restore: boolean) => Promise<boolean | void> | void
}) {
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button type="button" className="inline-flex h-7 items-center gap-1 self-start rounded border border-border px-2 text-xs text-text-secondary hover:bg-bg-hover">
          <Users className="h-3 w-3" /> Speakers ({speakers.length})
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={4} className="z-50 max-h-80 w-64 overflow-y-auto rounded-xl border border-white/10 bg-[#1a1a1f] p-2 shadow-2xl">
          <p className="px-1 pb-1.5 text-[11px] text-text-tertiary">Most lines first. Removing one clears it from its lines and keeps it out of matching.</p>
          {speakers.map((n) => (
            <div key={n} className="group flex items-center gap-2 rounded px-1.5 py-1 text-xs hover:bg-white/5">
              <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: speakerColor(n) }} />
              <span className="min-w-0 flex-1 truncate text-text-primary">{n}</span>
              <span className="text-[11px] text-text-tertiary">{counts.get(n) ?? 0}</span>
              <button
                type="button"
                onClick={() => {
                  const c = counts.get(n) ?? 0
                  if (window.confirm(`Remove ${n}? ${c} line${c === 1 ? '' : 's'} lose the name, and matching won't use ${n} again.`)) void onRemove(n, false)
                }}
                className="rounded p-0.5 text-text-tertiary opacity-0 hover:bg-white/10 hover:text-status-error group-hover:opacity-100"
                aria-label={`Remove ${n}`}
                title="Remove from the list"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          ))}
          {removed.length > 0 && (
            <>
              <p className="mt-2 border-t border-white/10 px-1 pb-1 pt-2 text-[11px] text-text-tertiary">Removed</p>
              {removed.map((n) => (
                <div key={n} className="flex items-center gap-2 px-1.5 py-1 text-xs">
                  <span className="min-w-0 flex-1 truncate text-text-tertiary line-through">{n}</span>
                  <button type="button" onClick={() => void onRemove(n, true)} className="text-[11px] text-accent hover:underline">Put back</button>
                </div>
              ))}
            </>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
