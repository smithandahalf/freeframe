'use client'

import { workspaceEnabled } from '@/lib/workspace-mode'
import { approveSpeakers } from '@/lib/workspace-speakers'
import { SpeakerTools } from './face-assignment'
import { CharacterLab } from './character-lab'

import { useEntryCenter } from '@/hooks/use-entry-center'
import { ScriptMapView } from './script-map-view'
import { TranscriptRows } from './transcript-rows'
import { BackToPlayhead } from '@/components/editorial/back-to-playhead'
import { useFollowPlayhead } from '@/lib/playhead'
import { revealIn, useHandsOn } from '@/lib/scroll-follow'
import { ROW_CLASS, rowProps, usePanelNav } from '@/components/review/panel-nav'
import { OpenWorkspaceButton } from '@/components/review/tools-menu'
import type { NavItem } from '@/lib/panel-nav'
import * as React from 'react'
import { useToolValue } from '@/hooks/use-tool-value'
import * as Popover from '@radix-ui/react-popover'
import * as Dialog from '@radix-ui/react-dialog'
import useSWR from 'swr'
import { Captions, Check, ChevronDown, Download, FileText, FileUp, ListChecks, Loader2, Pencil, RefreshCw, Search, Sparkles, Trash2, Users, X } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { cn, formatTimecode } from '@/lib/utils'
import { useReviewStore } from '@/stores/review-store'
import { useMediaFps } from '@/lib/use-display-time'
import { frameDuration } from '@/lib/frame-rate'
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
  audition?: (start: number, end: number) => void
  assetId: string
  versionId: string
  canRequest: boolean
  /** ↑/↓ move between lines, Shift to take a run (fork): on the Transcript
   *  tool's page, where the arrows aren't the viewer's. */
  initialView?: string | null
  keyboard?: boolean
}

function highlight(text: string, query: string): React.ReactNode {
  if (!query) return text
  const i = text.toLowerCase().indexOf(query.toLowerCase())
  if (i < 0) return text
  return (
    <>
      {text.slice(0, i)}
      <mark className="rounded-sm bg-amber-300 px-px text-black">{text.slice(i, i + query.length)}</mark>
      {text.slice(i + query.length)}
    </>
  )
}

// Subscribe only while between lines. Keep the virtual rows and toolbar fixed.
function DialogueGap({ next }: { next?: number }) {
  const left = useReviewStore(s => next == null ? 0 : Math.max(0, Math.ceil(next - s.playheadTime)))
  return <span data-dialogue-gap="" className="pointer-events-none absolute inset-y-1 right-1 z-10 flex max-w-[calc(100%-2.25rem)] items-center truncate rounded bg-bg-tertiary px-2 text-[11px] tabular-nums text-text-secondary group-focus-within/search:hidden">
    {next == null ? 'After last line' : 'Next line in ' + (left >= 60 ? Math.floor(left / 60) + 'm ' : '') + (left % 60) + 's'}
  </span>
}

// Decide once from the whole pause, never from the time still remaining.
const MIN_COUNTDOWN_SECONDS = 2

// Only the gap rule follows each playhead tick. Scaling from the right leaves
// the marker, row geometry and scroll position untouched.
function GapCountdown({ start, end }: { start: number; end: number }) {
  const rule = React.useRef<HTMLSpanElement>(null)
  React.useLayoutEffect(() => {
    const node = rule.current
    if (!node || !(end > start)) return
    const draw = (time: number) => {
      const remaining = Math.max(0, Math.min(1, (end - time) / (end - start)))
      node.style.transform = `scaleX(${remaining})`
    }
    draw(useReviewStore.getState().playheadTime)
    return useReviewStore.subscribe((state, previous) => {
      if (state.playheadTime !== previous.playheadTime) draw(state.playheadTime)
    })
  }, [start, end])
  return <span ref={rule} data-gap-countdown="" className="h-px origin-right flex-1 bg-current opacity-80 motion-reduce:!transform-none" />
}

export function TranscriptPanel({ audition, assetId, versionId, canRequest, initialView, keyboard = false }: TranscriptPanelProps) {
  const key = transcriptKey(assetId, versionId)
  const { data, mutate, isLoading } = useSWR<Transcript>(key, () => api.get<Transcript>(key), {
    // Poll only while the worker has the job.
    refreshInterval: (latest) => (latest?.status === 'queued' ? 5000 : 0),
  })
  const seekTo = useReviewStore((s) => s.seekTo)
  const { showCaptions, setShowCaptions, transcriptLanguage, setTranscriptLanguage } = useCaptionsStore()
  const [labOpen, setLabOpen] = React.useState<'Characters' | null>(initialView==='characters'?'Characters':null)
  const [screenplay,setScreenplay]=React.useState(initialView==='screenplay')
  const [query, setQuery] = useToolValue(key+'-search','')
  const [mapOpen, setMapOpen] = React.useState(initialView==='map')
  const [tools, setTools] = React.useState(false)
  const [speakerFilter, setSpeakerFilter] = useToolValue(key+'-speaker','')
  // Editing (editors only): a selection of line indexes, and one line being retyped.
  const [selected, setSelected] = React.useState<Set<number>>(() => new Set())
  const [anchor, setAnchor] = React.useState<number | null>(null)
  // Select mode: a tap on a line selects it instead of seeking (for touch, and
  // for anyone who doesn't reach for ⌘/Shift-click).
  const [selectMode, setSelectMode] = React.useState(false)
  // Whether the lines selected are a run picked with Shift, ⌘/Ctrl or Select
  // (shown as picked), not a single line clicked or reached by the keys.
  const [run, setRun] = React.useState(false)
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
  const projectId = useReviewStore((s) => s.currentAsset?.id === assetId ? s.currentAsset.project_id : undefined)
  // Script tools need a project-wide listing. Let the transcript paint
  // first, and skip both requests entirely when there is no script picker.
  const [scriptsFor, setScriptsFor] = React.useState<string | null>(null)
  const needsScripts = canRequest && data?.status === 'ready' && !!data.segments?.length
  React.useEffect(() => {
    if (!needsScripts || !projectId || scriptsFor === projectId) return
    const timer = window.setTimeout(() => setScriptsFor(projectId), 100)
    return () => window.clearTimeout(timer)
  }, [needsScripts, projectId, scriptsFor])
  const loadScripts = canRequest && projectId && (scriptsFor === projectId || scriptUpload)
  // PDFs in this project, to pick a script from. Fetched only for editors.
  const { data: projectAssets, mutate: mutateProjectAssets } = useSWR<AssetResponse[]>(
    loadScripts ? `/projects/${projectId}/assets` : null,
    (k: string) => api.get<AssetResponse[]>(k),
    // While a script just uploaded is being read, check every 3 s.
    { refreshInterval: () => (processingRef.current ? 3000 : 0) },
  )
  // Screenplays written in FreeFrame (fork) can be picked too.
  const { data: screenplays, mutate: mutateScreenplays } = useSWR<{ id: string; title: string }[]>(
    loadScripts ? `/projects/${projectId}/screenplays` : null,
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
  // Playback within a line shouldn't re-render its speaker menu or its neighbours.
  const active = useReviewStore((s) => segmentAt(segments, s.playheadTime))
  // Keep row identities stable during search, even on a full feature.
  const indexed = React.useMemo(() => segments.map((s, i) => ({ ...s, i })), [segments])
  const activeFilter=speakerFilter==='-'||data?.speakers?.includes(speakerFilter)?speakerFilter:''
  const bySpeaker = React.useMemo(() => !activeFilter ? indexed : indexed.filter(
    s => activeFilter === '-' ? !s.speaker : s.speaker === activeFilter
  ), [indexed, activeFilter])
  const shown = React.useMemo(() => {
    const q = query.trim().toLowerCase()
    return q ? bySpeaker.filter(s => s.text.toLowerCase().includes(q)) : bySpeaker
  }, [bySpeaker, query])
  // During silence locate the gap in the visible dialogue without
  // manufacturing a speaking line or moving the picture.
  const gap = useReviewStore(s => {
    if (query || active >= 0 || !shown.length) return -1
    let lo = 0, hi = shown.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (shown[mid].start <= s.playheadTime) lo = mid + 1
      else hi = mid
    }
    return lo
  })
  const beforeGap = shown[gap - 1]?.i
  const afterGap = shown[gap]?.i
  const gapStart = shown[gap - 1]?.end ?? 0
  const followLine = active >= 0 ? active : afterGap ?? beforeGap ?? -1
  const speakers = data?.speakers ?? []
  const speakerCounts = React.useMemo(() => {
    const n = new Map<string, number>()
    for (const s of segments) if (s.speaker) n.set(s.speaker, (n.get(s.speaker) ?? 0) + 1)
    return n
  }, [segments])

  // In the review page's panel (fork), ↑ / ↓ come from the page's one
  // listener: the lines shown (search and speaker applied) in time order,
  // each lit as a click lights it, keeping play or pause as it was.
  const navItems = React.useMemo<NavItem[]>(
    () => (keyboard || mapOpen ? [] : shown.map((s) => ({ key: String(s.i), start: s.start, end: s.end }))),
    [keyboard, mapOpen, shown],
  )
  // A distant keyboard target may have no DOM node until it is pinned.
  const revealTarget = React.useRef<number | null>(null)
  React.useLayoutEffect(() => {
    const i = revealTarget.current
    if (i === null) return
    revealTarget.current = null
    revealIn(listRef.current, listRef.current?.querySelector(`[data-seg="${i}"]`))
  })
  const onLand = React.useCallback((k: string) => {
    revealTarget.current = Number(k)
    const i = Number(k)
    setRun(false)
    setSelected(new Set([i]))
    setAnchor(i)
  }, [])
  // A frame at this version's own rate: the edge tolerance between lines.
  const fps = useMediaFps()
  const { mark, selected: picked } = usePanelNav({ items: navItems, frame: frameDuration(fps), listRef, onLand })
  // The rows lit (fork): a run picked on purpose (Select, Shift or ⌘-click,
  // or the standalone page's Shift+arrows) shows as picked; otherwise one
  // row, the line picked while the picture is on it or else the line playing,
  // never both.
  const multi = selectMode || selected.size > 1 || (run && selected.size > 0)
  // A plain click or arrow picks one line only while the playhead is in it.
  // Retire its edit target too, so Delete can never hit a formerly lit line.
  // Keep intentional ranges and Select-mode picks independent of playback.
  const single = keyboard && !multi && anchor !== null ? segments[anchor] : undefined
  const insidePick = useReviewStore(s => !!single && single.start <= s.playheadTime && s.playheadTime < single.end)
  const litOne = gap >= 0 ? null : keyboard ? (insidePick ? anchor : active) : picked !== null ? Number(picked) : null
  React.useLayoutEffect(() => {
    if (!keyboard || multi || insidePick || anchor === null) return
    setAnchor(null)
    if (selected.size) setSelected(new Set())
  }, [keyboard, multi, insidePick, anchor, selected.size])

  // ↑/↓ from line to line (fork, the transcript's own page): the line lights
  // up and the picture goes there; with Shift the lit run grows. The latest
  // state through a ref.
  const keyRef = React.useRef<(e: KeyboardEvent) => void>(() => {})
  React.useEffect(() => {
    keyRef.current = (e: KeyboardEvent) => {
      if (screenplay || labOpen || mapOpen) return
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const el = e.target as HTMLElement | null
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return
      const order = shown.map((s) => s.i)
      if (!order.length) return
      e.preventDefault()
      const from = (multi || insidePick ? anchor : null) ?? (active >= 0 ? active : null)
      const at = from === null ? -1 : order.indexOf(from)
      const k = at < 0 ? (e.key === 'ArrowDown' ? 0 : order.length - 1) : Math.max(0, Math.min(order.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))
      const next = from === null && gap >= 0
        ? (e.key === 'ArrowDown' ? afterGap ?? beforeGap : beforeGap ?? afterGap) ?? order[k]
        : order[k]
      if (e.shiftKey && canRequest) {
        setRun(true)
        setSelected((prev) => new Set(prev).add(next).add(from ?? next))
      } else if (canRequest) {
        setRun(false)
        setSelected(new Set([next]))
      }
      setAnchor(next)
      const line = segments[next]
      if (line) seekTo(line.start)
      const row = listRef.current?.querySelector<HTMLElement>(`[data-seg="${next}"]`)
      if (row) revealIn(listRef.current, row)
      else revealTarget.current = next
    }
  })
  React.useEffect(() => {
    if (!keyboard) return
    const on = (e: KeyboardEvent) => keyRef.current(e)
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [keyboard])

  // Keep the line being spoken in view, unless the reader is searching or
  // has a finger on the list (fork): scrolling the list alone, so on a
  // phone the page or sheet around it isn't pulled back as it plays.
  const handsOn = useHandsOn(listRef)
  // Follow Playhead (fork), the switch at the foot of every following list.
  const [following] = useFollowPlayhead()
  const gapRow = gap < 0 ? undefined : (afterGap ?? beforeGap)
  useEntryCenter(listRef, versionId, list => {
    if (query || !following || handsOn()) return null
    if (gapRow !== undefined) return list.querySelector<HTMLElement>('[data-gap-position]')
    return list.querySelector('[data-seg="' + followLine + '"]')
  })
  React.useLayoutEffect(() => {
    if (screenplay || labOpen || mapOpen || query || followLine < 0 || handsOn() || !following) return
    const list = listRef.current
    const row = list?.querySelector<HTMLElement>(`[data-seg="${followLine}"]`)
    if (!list || !row) return
    const bounds = list.getBoundingClientRect()
    const line = row.getBoundingClientRect()
    // Hidden panels have no usable target geometry until layout.
    const previous = beforeGap === undefined ? null : list.querySelector<HTMLElement>(`[data-seg="${beforeGap}"]`)
    const far = bounds.height > 0 && (line.top > bounds.bottom + bounds.height / 2 ||
      line.bottom < bounds.top - bounds.height / 2)
    if (!far && gap < 0) {
      revealIn(list, row, { block: 'follow' })
      return
    }

    // Don't animate through hundreds of unmeasured groups. Center the
    // pinned line before paint, then accommodate newly wrapped neighbours.
    const align = () => {
      const box = list.getBoundingClientRect()
      const target = row.getBoundingClientRect()
      const top = previous?.getBoundingClientRect().top ?? target.top
      if (gap >= 0 && top >= box.top && target.bottom <= box.bottom) return
      if (previous && previous !== row && target.bottom - top <= box.height) {
        list.scrollTop += (top + target.bottom - box.top - box.bottom) / 2
      } else revealIn(list, row, { block: 'center' })
    }
    align()
    const content = list.firstElementChild
    if (!content || typeof ResizeObserver === 'undefined') return
    const watch = new ResizeObserver(() => {
      if (handsOn() || !list.contains(row)) {
        watch.disconnect()
        return
      }
      const box = list.getBoundingClientRect()
      const target = row.getBoundingClientRect()
      if ((previous?.getBoundingClientRect().top ?? target.top) < box.top - 1 || target.bottom > box.bottom + 1) {
        align()
      }
    })
    watch.observe(content)
    watch.observe(list)
    // Any manual navigation ends this follow operation, even if the
    // remaining measurements arrive after the hands-on grace period.
    const stop = () => watch.disconnect()
    const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const
    for (const event of events) list.addEventListener(event, stop, { passive: true })
    return () => {
      stop()
      for (const event of events) list.removeEventListener(event, stop)
    }
  }, [screenplay, labOpen, mapOpen, followLine, gap, beforeGap, query, speakerFilter, handsOn, following])

  async function request(fresh = false) {
    if (fresh && !window.confirm('Start from scratch? Speakers you set, words you corrected, lines you deleted and speakers you removed are forgotten for this file.')) return
    setBusy(true)
    setError(null)
    try {
      const queued = workspaceEnabled()
        ? await api.post<Transcript>('/workspace-transcription', { asset:assetId, version:versionId, language, fresh })
        : await api.post<Transcript>(key, { language, fresh })
      await mutate(queued, { revalidate: false })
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
    // A run picked on purpose: it shows as picked, even down to one line.
    setRun(true)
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
  const canBrowseCast = !!(audition && keyboard && canRequest && projectId)
  const labAvailable = canBrowseCast && status === 'ready' && segments.length > 0
  const canRead = !!(projectId && canRequest && status==='ready' && segments.length)
  const reading = canRead && screenplay
  const savedCast = !labAvailable && canBrowseCast && workspaceEnabled()
  if(savedCast && labOpen && audition && projectId){
    return <CharacterLab key={key+'-archive'} archiveOnly speakers={data?.speakers} excluded={data?.excluded_speakers} audition={audition} revision="" segments={[]}
      project={projectId} asset={assetId} version={versionId} close={()=>setLabOpen(null)}
      canSave={false} approve={async()=>false}/>
  }
  const browseSaved=savedCast&&<button className="rounded border border-border px-3 py-2 text-xs text-accent hover:bg-bg-hover"
    onClick={()=>setLabOpen('Characters')}>Open saved faces and voices</button>
  if (status !== 'ready' && !partial) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-3 p-6 text-center">
        <FileText className="h-8 w-8 text-text-tertiary" />
        {status === 'queued' && (
          <p data-workspace-job="Transcription" className="text-sm text-text-secondary inline-flex items-center gap-2">
            <Loader2 className="h-4 w-4 animate-spin" /> Transcribing… this page updates on its own.
          </p>
        )}
        {status === 'failed' && (
          <p className="text-sm text-red-400">{data?.error || 'The transcription failed.'}</p>
        )}
        {status==='failed'&&data?.error?.includes('FFmpeg could not read the audio')&&<p className="text-xs text-text-secondary">
          The transcription worker could not open this cut’s audio. A saved Character Lab scan can still be used on the device that ran it.
        </p>}
        {browseSaved}
        {!keyboard && canRequest && workspaceEnabled()&&(
          <div className="flex items-center gap-1 text-xs text-text-secondary">
            Open full Transcript for saved faces and voices <OpenWorkspaceButton tool="transcript" />
          </div>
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

  if (mapOpen && projectId && canRequest) {
    return <ScriptMapView projectId={projectId} assetId={assetId} versionId={versionId}
      scriptIds={chosenScripts} close={() => setMapOpen(false)} />
  }

  const speakerTools = canRequest && !partial && (speakers.length > 0 || (data?.excluded_speakers?.length ?? 0) > 0) && (
          <SpeakerList
            speakers={speakers}
            counts={speakerCounts}
            removed={data?.excluded_speakers ?? []}
            onBatch={(change) =>
              edit(
                () => api.post<Transcript>(`${key}/speakers/batch`, { ...change, expect_count: segments.length }),
                'Could not change the speakers.',
              )
            }
          />
        )
  if (labOpen && audition && labAvailable && projectId) {
    return (
      <SpeakerTools.Provider value={speakerTools}>
      <CharacterLab onRead={()=>{setScreenplay(true);setLabOpen(null)}} initialView={labOpen} audition={audition} key={key} revision={data?.updated_at ?? ''}
        canSave={data?.speaker_review_guard === true} project={projectId} asset={assetId} version={versionId} segments={segments}
        close={() => {setScreenplay(false);setLabOpen(null)}}
        speakers={data?.speakers} excluded={data?.excluded_speakers}
        approveBatch={workspaceEnabled()?async assignments=>{
          if(!data?.updated_at)throw Error('Reload the transcript before approving.')
          try {
            const saved=await approveSpeakers(assetId,versionId,data.updated_at,segments.length,assignments)
            await mutate(saved,{revalidate:false})
          } catch(error) {
            await mutate().catch(()=>{})
            throw error
          }
        }:undefined}
        approve={async (i, name, expected = data?.updated_at) => {
          const fresh = await api.get<Transcript>(key)
          const before = segments[i]
          const row = fresh.segments[i]
          if (!fresh.speaker_review_guard || fresh.updated_at !== expected ||
              fresh.status !== 'ready' || !row || fresh.segments.length !== segments.length ||
              row.start !== before.start || row.end !== before.end || row.text !== before.text ||
              row.speaker !== before.speaker || row.speaker_confidence !== before.speaker_confidence ||
              row.speaker_manual || row.speaker_confidence === 1 || !fresh.updated_at) {
            await mutate(fresh, { revalidate: false })
            return false
          }
          let nextRevision = ''
          const ok = await edit(async () => {
            const updated = await api.patch<Transcript>(`${key}/segments/${i}`, {
              speaker: name, expect_count: segments.length, suggestion_revision: fresh.updated_at,
            })
            nextRevision = updated.updated_at ?? ''
            return updated
          }, 'Could not save speaker.')
          return ok && nextRevision ? nextRevision : false
        }}
      />
      </SpeakerTools.Provider>
    )
  }

  const mapButton = !partial && canRequest && segments.length > 0 && chosenScripts.length > 0 && projectId && (
    <button type="button" onClick={() => setMapOpen(true)}
      className="inline-flex h-7 items-center gap-1 rounded border border-border px-2 text-xs text-text-secondary hover:bg-bg-hover"
      title="Where each scene of the chosen scripts plays in this cut">
      <FileText className="h-3 w-3" /> Script map
    </button>
  )

  return (
    <div className="flex-1 flex flex-col min-h-0">
      <div className={keyboard ? 'flex max-h-[55%] flex-wrap items-center gap-2 overflow-y-auto p-2 shrink-0' : 'px-4 pb-2 space-y-2 shrink-0'}>
        <div className={cn('flex items-center gap-1.5',keyboard && 'flex-1 min-w-[10rem]')}>
          <div className="group/search relative min-w-0 flex-1">
            {gap >= 0 && !speakerFilter && <DialogueGap next={shown[gap]?.start} />}
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-text-tertiary" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={gap >= 0 && !speakerFilter ? 'Search' : 'Search the transcript'}
              aria-label="Search the transcript"
              className="w-full h-8 pl-8 pr-2 rounded-md bg-bg-tertiary border border-border text-xs text-text-primary placeholder:text-text-tertiary focus:outline-none focus:border-accent"
            />
          </div>
          <button
            type="button"
            onClick={() => setTools((t) => !t)}
            aria-expanded={tools}
            className={cn(
              !keyboard && !reading && 'md:hidden', 'inline-flex h-8 shrink-0 items-center gap-1 rounded-md border px-2.5 text-xs font-medium',
              tools ? 'border-accent bg-accent-muted text-text-primary' : 'border-border text-text-secondary',
            )}
          >
            Tools
            {speakerFilter && !tools ? <span className="h-1.5 w-1.5 rounded-full bg-accent" aria-label="A speaker filter is on" /> : null}
            <ChevronDown className={cn('h-3.5 w-3.5 transition-transform', tools && 'rotate-180')} />
          </button>
          {/* The full Transcript workspace at this frame (fork; the viewer only). */}
          {!keyboard && <OpenWorkspaceButton tool="transcript" />}
        </div>
        {partial && (
          <div data-workspace-job="Transcription" className="space-y-1">
            <p className="text-xs text-text-secondary inline-flex items-center gap-1.5">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Transcribing… {Math.round((data?.progress ?? 0) * 100)}%. More lines appear as they are done.
            </p>
            <div className="h-1 w-full rounded bg-bg-tertiary overflow-hidden">
              <div className="h-full bg-accent transition-[width] duration-500" style={{ width: `${Math.round((data?.progress ?? 0) * 100)}%` }} />
            </div>
          </div>
        )}
        {browseSaved}
        {canRead && <div className="flex w-full flex-wrap items-center gap-1.5">
          <div role="group" aria-label="Transcript view" className="flex rounded-lg bg-bg-tertiary p-0.5">
            {['Transcript','Screenplay'].map((name,i)=><button key={name} type="button" aria-pressed={reading===!!i}
              className="rounded-md px-2.5 py-1.5 text-xs text-text-secondary hover:text-text-primary aria-pressed:bg-accent-muted aria-pressed:text-text-primary"
              onClick={()=>setScreenplay(!!i)}>{name}</button>)}
          </div>
          {labAvailable&&<button className="h-7 rounded border border-border px-2 text-xs text-text-secondary hover:bg-bg-hover"
            onClick={()=>setLabOpen('Characters')}>Characters</button>}
          {mapButton}
          {reading&&speakerTools}
        </div>}
        <div hidden={reading && !tools} className={cn(keyboard ? 'ff-trans-actions flex w-full min-w-0 flex-wrap items-center gap-1.5' : 'space-y-2',
          !tools && (keyboard ? 'hidden' : 'max-md:hidden'))}>
        <div className={keyboard ? 'contents' : 'flex items-center gap-1.5 flex-wrap'}>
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
                selectMode ? 'bg-accent-muted border-accent text-text-primary' : 'border-border text-text-secondary hover:bg-bg-hover',
              )}
            >
              <ListChecks className="h-3.5 w-3.5" /> Select
            </button>
          )}
          <span className="flex-1" />
          {keyboard && status === 'ready' && requestButton ? (
            <Popover.Root>
              <Popover.Trigger asChild>
                <button type="button" className="inline-flex h-7 items-center gap-1.5 rounded border border-border px-2 text-xs text-text-secondary hover:bg-bg-hover"
                  title="Change transcription language or transcribe again">
                  <RefreshCw size={13} /> Transcription
                </button>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content align="end" sideOffset={6} collisionPadding={10} aria-label="Transcription settings"
                  className="z-[90] grid max-w-[95vw] gap-3 rounded-lg border border-border bg-bg-secondary p-3 text-xs text-text-secondary shadow-xl">
                  <div className="flex items-center justify-between gap-3">Language {languagePicker}</div>
                  {requestButton}
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>
          ) : <>{languagePicker}{requestButton}</>}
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
                      // A lit row is picked (fork): click to pick or unpick.
                      <div
                        key={sc.id}
                        role="option"
                        aria-selected={chosenScripts.includes(sc.id)}
                        onClick={() =>
                          setScriptIds(
                            chosenScripts.includes(sc.id)
                              ? chosenScripts.filter((x) => x !== sc.id)
                              : [...chosenScripts, sc.id],
                          )
                        }
                        className={cn(
                          'flex cursor-pointer select-none items-center gap-2 rounded px-1.5 py-1.5 text-xs',
                          chosenScripts.includes(sc.id) ? 'bg-accent-muted text-text-primary' : 'text-text-secondary hover:bg-white/5',
                        )}
                      >
                        <Check className={cn('h-3 w-3 shrink-0 text-accent', !chosenScripts.includes(sc.id) && 'invisible')} />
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
                      </div>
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
        {!partial && canRequest && status === 'ready' && (
          <SmartCleanup
            key={key}
            compact={keyboard}
            transcriptKey={key}
            segments={segments}
            scriptAssetIds={chosenScripts}
            onApplied={(t) => {
              if (t.segments.length !== segments.length) {
                setSelected(new Set())
                setAnchor(null)
                setEditing(null)
                setRun(false)
              }
              void mutate(t, { revalidate: false })
            }}
            onSeek={(t) => seekTo(t)}
          />
        )}
        {!canRead && mapButton}
        {!reading&&speakerTools}
        {data?.carried && (data.carried.speakers || data.carried.words || data.carried.removed) ? (
          <p className="text-[11px] text-text-tertiary">
            Kept from before: {[
              data.carried.speakers ? `${data.carried.speakers} speaker${data.carried.speakers === 1 ? '' : 's'} you set` : '',
              data.carried.words ? `${data.carried.words} correction${data.carried.words === 1 ? '' : 's'}` : '',
              data.carried.removed ? `${data.carried.removed} deleted line${data.carried.removed === 1 ? '' : 's'}` : '',
            ].filter(Boolean).join(', ')}.
          </p>
        ) : null}
        </div>
        {speakers.length > 0 && (
          <select
            value={activeFilter}
            onChange={(e) => setSpeakerFilter(e.target.value)}
            aria-label="Show lines by speaker"
            className={cn('h-7 rounded bg-bg-tertiary border border-border px-1.5 text-xs text-text-primary focus:outline-none focus:border-accent', keyboard ? 'max-w-[42%]' : 'w-full')}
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
      {reading && projectId ? <CharacterLab key={key+'-reading'} initialView="Screenplay"
        inline={{visible:query.trim()||activeFilter?new Set(shown.map(row=>row.i)):undefined,change:setSpeaker,
          highlight:text=>highlight(text,query.trim())}}
        audition={audition??(()=>{})} revision={data?.updated_at??''} canSave={false}
        project={projectId} asset={assetId} version={versionId} segments={segments}
        close={()=>setScreenplay(false)} speakers={speakers} excluded={data?.excluded_speakers} approve={async()=>false}/>
      :<>
      {/* A first click must not move the row out from under the second click.
          Use the language footer's space for a stable status/actions strip. */}
      {canRequest && !partial && (selected.size > 0 || selectMode ? (
        <div className="mx-2 mb-1 flex h-9 shrink-0 items-center gap-1.5 rounded-md border border-accent/40 bg-accent/10 px-2 text-xs">
          <span className="font-medium text-text-primary">
            {selected.size > 0 ? `${selected.size} selected` : 'Click lines to select'}
          </span>
          <span className="flex-1" />
          <select
            value=""
            onChange={(e) => e.target.value && speakerForSelected(e.target.value)}
            aria-label="Set speaker for the selected lines"
            disabled={selected.size === 0}
            className="h-6 min-w-0 max-w-[45%] disabled:opacity-40 rounded bg-bg-tertiary border border-border px-1 text-xs text-text-primary"
          >
            <option value="">Set speaker…</option>
            {speakers.map((n) => <option key={n} value={n}>{n}</option>)}
            <option value="__other">Other…</option>
            <option value="__none">Clear speaker</option>
          </select>
          <button type="button" onClick={deleteSelected} disabled={selected.size === 0} className="inline-flex items-center gap-1 h-6 px-2 rounded text-red-400 hover:bg-red-400/10 disabled:opacity-40 disabled:hover:bg-transparent">
            <Trash2 className="h-3.5 w-3.5" /> Delete
          </button>
          <button type="button" onClick={() => { setSelected(new Set()); setSelectMode(false); setAnchor(null); setRun(false) }} aria-label="Clear selection" className="h-6 w-6 inline-flex items-center justify-center rounded text-text-tertiary hover:bg-bg-hover">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : (
        <div className="mx-2 mb-1 flex h-9 shrink-0 items-center justify-between px-2 text-xs text-text-tertiary">
          <span>{shown.length} {shown.length === 1 ? 'line' : 'lines'}</span>
          {data?.language && <span>Language: {data.language.toUpperCase()}</span>}
        </div>
      ))}
      <div ref={listRef} className="ff-dock-room min-h-0 flex-1 touch-pan-y overflow-y-auto overscroll-contain px-2 pb-4">
        <TranscriptRows
          rows={shown}
          pinned={[followLine, beforeGap ?? null, anchor, litOne, editing, swiped, dragX?.i ?? null]}
          hasSpeakers={speakers.length > 0}
        >
          {(s) => (
          <div
            key={s.i}
            data-seg={s.i}
            data-nav-key={s.i}
            // Playback owns a removable paint layer. Never let the transformed
            // swipe surface retain a copy of the previous line's accent.
            style={!multi && s.i === litOne ? { backgroundColor: 'transparent' } : undefined}
            {...rowProps(multi ? selected.has(s.i) : s.i === litOne)}
            className={cn(ROW_CLASS, 'group/line relative rounded-md text-text-secondary overflow-hidden')}
            onTouchStart={(e) => onLineTouchStart(s.i, e)}
            onTouchMove={onLineTouchMove}
            onTouchEnd={onLineTouchEnd}
            onTouchCancel={onLineTouchEnd}
            // Anywhere on the row (fork): a click lights this line alone and
            // holds the picture on it, paused; a double-click plays from it.
            // Shift-click takes the run from the last line, ⌘/Ctrl-click adds
            // or drops one. In Select mode a tap adds or drops one.
            onMouseDown={(e) => { if (e.shiftKey) e.preventDefault() }}
            onClick={(e) => {
              if (editing === s.i || (e.target as Element).closest('select, textarea, input, button[data-own]')) return
              if (canRequest && !partial && (selectMode || e.metaKey || e.ctrlKey || e.shiftKey)) {
                toggleSelect(s.i, e.shiftKey)
                return
              }
              setRun(false)
              setSelected(new Set([s.i]))
              setAnchor(s.i)
              mark(String(s.i), s.start)
              seekTo(s.start, true)
            }}
            onDoubleClick={(e) => {
              if (editing === s.i || (e.target as Element).closest('select, textarea, input, button[data-own]')) return
              if (e.metaKey || e.ctrlKey || e.shiftKey || selectMode) return
              setRun(false)
              setSelected(new Set([s.i]))
              setAnchor(s.i)
              mark(String(s.i), s.start)
              seekTo(s.start, false, true)
            }}
          >
            {!multi && s.i === litOne && (
              <span aria-hidden="true" data-playback-fill=""
                className="pointer-events-none absolute inset-0 rounded-[inherit] bg-accent-muted" />
            )}
            {gapRow === s.i && (
              <span data-gap-position={afterGap === undefined ? 'after' : 'before'}
                role="img" aria-label={afterGap === undefined ? 'Playhead after the last line' :
                  beforeGap === undefined ? 'Playhead before the first line' : 'Playhead between lines'}
                style={{ color: 'color-mix(in srgb, var(--accent) 72%, var(--text-primary))' }}
                className={cn('pointer-events-none absolute inset-x-1 z-10 flex h-2 flex-row items-center text-accent',
                  afterGap === undefined ? 'bottom-0' : 'top-0')}>
                {afterGap !== undefined && s.start - gapStart >= MIN_COUNTDOWN_SECONDS && (
                  <GapCountdown start={gapStart} end={s.start} />
                )}
                <span className="ml-auto h-2 w-2 shrink-0 rounded-full bg-current" />
              </span>
            )}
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
              className={cn('relative z-[1]', dragX?.i !== s.i && 'transition-transform duration-150')}
              style={{
                transform: dragX?.i === s.i ? `translateX(${dragX.dx}px)` : swiped === s.i ? `translateX(${-SWIPE_OPEN}px)` : undefined,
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
                  // The name with its arrow right beside it (fork): a native
                  // select is as wide as its longest name, which left the
                  // arrow (and the ?) far off. The select sits invisibly over them.
                  <span
                    className="relative inline-flex items-center gap-0.5"
                    style={{ color: s.speaker ? speakerColor(s.speaker) : undefined, opacity: s.speaker && (s.speaker_confidence ?? 1) < 0.75 ? 0.7 : 1 }}
                  >
                    <span>{s.speaker || 'Unknown'}</span>
                    <ChevronDown className="h-3 w-3 opacity-60" aria-hidden />
                  <select
                    value={s.speaker ?? '__none'}
                    onChange={(e) => setSpeaker(s.i, e.target.value)}
                    aria-label="Speaker of this line"
                    title={s.speaker_confidence !== undefined && s.speaker_confidence < 1
                      ? `Best guess from the script (${Math.round(s.speaker_confidence * 100)}% match)` : undefined}
                    className="absolute inset-0 w-full cursor-pointer opacity-0"
                  >
                    <option value="__none">Unknown</option>
                    {[...new Set([...(s.speaker ? [s.speaker] : []), ...speakers])].map((n) => (
                      <option key={n} value={n}>{n}</option>
                    ))}
                    <option value="__other">Other…</option>
                  </select>
                  </span>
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
                <span className="shrink-0 w-[68px] font-mono text-[11px] text-text-tertiary pt-1.5">{formatTimecode(s.start, fps)}</span>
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
                <div className="flex-1 min-w-0 cursor-pointer select-none text-left flex gap-3 px-2 py-1.5 text-[13px] leading-snug">
                  <span className="shrink-0 w-[68px] font-mono text-[11px] text-text-tertiary pt-0.5">{formatTimecode(s.start, fps)}</span>
                  <span>
                    {highlight(s.text, query.trim())}
                    {s.edited && <span className="ml-1 text-[10px] text-text-tertiary" title="Corrected by hand">(edited)</span>}
                  </span>
                </div>
                {canRequest && !partial && (
                  <button
                    type="button"
                    data-own=""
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
          )}
        </TranscriptRows>
        {shown.length === 0 && <p className="text-xs text-text-tertiary text-center py-6">Nothing matches.</p>}
        {!query && <BackToPlayhead listRef={listRef} selector={followLine >= 0 ? `[data-seg="${followLine}"]` : null} />}
      </div>
      {(!canRequest || partial) && data?.language && (
        <p className="px-4 py-2 text-[10px] text-text-tertiary border-t border-border shrink-0">
          Language: {data.language.toUpperCase()}
        </p>
      )}
      </>}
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
  const i = useReviewStore(s => showCaptions && data ? segmentAt(data.segments,s.playheadTime) : -1)
  if (!showCaptions || !data || (data.status !== 'ready' && data.segments.length === 0)) return null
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


/** The speakers in this transcript, most lines first (fork), in their own
 *  window: pick several (click, Shift-click a run, ⌘/Ctrl-click one more)
 *  and remove them (their lines lose the name; matching won't use them
 *  again, here or on the next transcript) or merge them under one name.
 *  Removed ones can be put back. */
function SpeakerList({
  speakers,
  counts,
  removed,
  onBatch,
}: {
  speakers: string[]
  counts: Map<string, number>
  removed: string[]
  onBatch: (change: { remove?: string[]; restore?: string[]; merge?: string[]; into?: string }) => Promise<boolean | void> | void
}) {
  const [open, setOpen] = React.useState(false)
  const [picked, setPicked] = React.useState<string[]>([])
  const [anchor, setAnchor] = React.useState<string | null>(null)
  const [into, setInto] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [pickedGone, setPickedGone] = React.useState<string[]>([])
  const pick = (n: string, e: React.MouseEvent) => {
    if (e.shiftKey && anchor) {
      const a = speakers.indexOf(anchor)
      const b = speakers.indexOf(n)
      if (a >= 0 && b >= 0) {
        setPicked(speakers.slice(Math.min(a, b), Math.max(a, b) + 1))
        return
      }
    }
    if (e.metaKey || e.ctrlKey) setPicked((p) => (p.includes(n) ? p.filter((x) => x !== n) : [...p, n]))
    else setPicked((p) => (p.length === 1 && p[0] === n ? [] : [n]))
    setAnchor(n)
  }
  const lines = picked.reduce((sum, n) => sum + (counts.get(n) ?? 0), 0)
  const run = async (change: { remove?: string[]; restore?: string[]; merge?: string[]; into?: string }) => {
    setBusy(true)
    try {
      const ok = await onBatch(change)
      if (ok !== false) {
        setPicked([])
        setPickedGone([])
        setInto('')
      }
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <button type="button" className="inline-flex h-7 items-center gap-1 rounded border border-border px-2 text-xs text-text-secondary hover:bg-bg-hover">
          <Users className="h-3 w-3" /> Speakers ({speakers.length})
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[125] bg-black/60" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-[125] flex max-h-[80vh] w-[min(520px,92vw)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border border-border bg-bg-elevated shadow-2xl">
          <div className="flex items-center gap-2 border-b border-border px-4 py-3">
            <Dialog.Title className="flex-1 text-sm font-semibold text-text-primary">Speakers ({speakers.length})</Dialog.Title>
            <Dialog.Close className="rounded p-1 text-text-tertiary hover:bg-bg-hover hover:text-text-primary" aria-label="Close">
              <X className="h-4 w-4" />
            </Dialog.Close>
          </div>
          <Dialog.Description className="px-4 pt-2 text-[11px] text-text-tertiary">
            Most lines first. Click to pick, Shift-click for a run, ⌘/Ctrl-click to add one. Removing clears the name from their
            lines and keeps it out of matching; merging gives their lines one name.
          </Dialog.Description>
          <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
            {speakers.map((n) => (
              <div
                key={n}
                role="option"
                aria-selected={picked.includes(n)}
                onClick={(e) => pick(n, e)}
                className={cn(
                  'flex cursor-default select-none items-center gap-2 rounded px-2 py-1.5 text-sm',
                  picked.includes(n) ? 'bg-accent-muted text-text-primary' : 'text-text-secondary hover:bg-bg-hover',
                )}
              >
                <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: speakerColor(n) }} />
                <span className="min-w-0 flex-1 truncate">{n}</span>
                <span className="text-xs tabular-nums text-text-tertiary">{counts.get(n) ?? 0}</span>
              </div>
            ))}
            {removed.length > 0 && (
              <>
                <p className="mt-3 border-t border-border px-2 pb-1 pt-2 text-[11px] uppercase tracking-wide text-text-tertiary">Removed</p>
                {removed.map((n) => (
                  <div
                    key={n}
                    role="option"
                    aria-selected={pickedGone.includes(n)}
                    onClick={() => setPickedGone((p) => (p.includes(n) ? p.filter((x) => x !== n) : [...p, n]))}
                    className={cn(
                      'flex cursor-default select-none items-center gap-2 rounded px-2 py-1 text-sm',
                      pickedGone.includes(n) ? 'bg-accent-muted text-text-secondary' : 'text-text-tertiary hover:bg-bg-hover',
                    )}
                  >
                    <span className="min-w-0 flex-1 truncate line-through">{n}</span>
                  </div>
                ))}
              </>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 border-t border-border px-4 py-3">
            {picked.length > 0 ? (
              <>
                <span className="text-xs text-text-secondary">
                  {picked.length} picked · {lines} line{lines === 1 ? '' : 's'}
                </span>
                <span className="flex-1" />
                <input
                  value={into}
                  onChange={(e) => setInto(e.target.value)}
                  list="ff-speaker-names"
                  placeholder="Merge into…"
                  className="w-36 rounded border border-border bg-bg-tertiary px-2 py-1 text-xs text-text-primary"
                />
                <datalist id="ff-speaker-names">
                  {speakers.map((n) => <option key={n} value={n} />)}
                </datalist>
                <button
                  type="button"
                  disabled={busy || !into.trim()}
                  onClick={() => void run({ merge: picked.filter((n) => n !== into.trim()), into: into.trim() })}
                  className="rounded bg-bg-tertiary px-2.5 py-1 text-xs text-text-primary hover:bg-bg-hover disabled:opacity-40"
                >
                  Merge
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    if (window.confirm(`Remove ${picked.length === 1 ? picked[0] : `${picked.length} speakers`}? ${lines} line${lines === 1 ? '' : 's'} lose the name, and matching won't use ${picked.length === 1 ? 'it' : 'them'} again.`)) {
                      void run({ remove: picked })
                    }
                  }}
                  className="rounded bg-status-error px-2.5 py-1 text-xs font-medium text-white hover:opacity-90 disabled:opacity-40"
                >
                  Remove {picked.length}
                </button>
              </>
            ) : pickedGone.length > 0 ? (
              <>
                <span className="flex-1 text-xs text-text-secondary">{pickedGone.length} removed picked</span>
                <button type="button" disabled={busy} onClick={() => void run({ restore: pickedGone })} className="rounded bg-accent px-2.5 py-1 text-xs font-medium text-white disabled:opacity-40">
                  Put back {pickedGone.length}
                </button>
              </>
            ) : (
              <span className="text-xs text-text-tertiary">Pick speakers to remove or merge them.</span>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
