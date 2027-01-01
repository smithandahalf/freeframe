'use client'

import { useSceneIdentity } from '@/hooks/use-scene-identity'
import { SceneEvidence } from '@/components/editorial/scene-evidence'
import { screenCast } from '@/lib/character-lab'
import { useLab } from '@/lib/character-session'

/**
 * The continuity sheet (fork): one row per scene of the cut, as an editable
 * spreadsheet. Claude proposes the rows from the cut's AAF (its shots and
 * clip names), the scripts and the dialogue, and describes each scene from a
 * few of its frames. Every cell can be typed over (typed cells are never
 * overwritten), rows can be split at a shot, merged, and dragged into any
 * order. Saved as you type.
 */
import Link from 'next/link'
import * as React from 'react'
import useSWR from 'swr'
import * as Popover from '@radix-ui/react-popover'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import * as ContextMenu from '@radix-ui/react-context-menu'
import {
  ChevronDown, ChevronRight, Download, GripVertical, Loader2, MoreHorizontal, Play, Plus, Sparkles, Square, X,
} from 'lucide-react'
import { entryTime, nearestSpan, useEntryCenter } from '@/hooks/use-entry-center'
import { api, ApiError } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { VfxThumb } from '@/components/editorial/vfx-thumb'
import { useToolKeys } from '@/hooks/use-tool-keys'
import { adjacentRow, edgeTime } from '@/lib/tracker-navigation'
import { StageGrip, useStageHeight } from '@/lib/stage-height'
import { WorkspaceLoading } from './workspace-loading'
import { TrackerRows } from '@/components/editorial/tracker-rows'
import { BackToPlayhead } from '@/components/editorial/back-to-playhead'
import { followingPlayhead, playheadKey } from '@/lib/playhead'
import { revealIn, useHandsOn } from '@/lib/scroll-follow'
import { WorkspacePlayer as MarkPlayer } from '@/components/editorial/workspace-player'
import { type MarkPlayerHandle } from '@/components/editorial/mark-player'
import { useCollab } from '@/lib/collab'
import { cn } from '@/lib/utils'
import { orderedCells, reorderProps, useColumnOrder } from '@/lib/table-columns'

type Field = 'number' | 'int_ext' | 'location' | 'dn' | 'characters' | 'description' | 'notes'

export interface SheetRow {
  id: string
  start: number
  end: number
  number: string
  int_ext: string
  location: string
  dn: string
  characters: string[]
  description: string
  notes: string
  script_key: string | null
  /** Who filled each cell: "you", "claude", "script" or "clips". */
  by: Partial<Record<Field, string>>
}

interface Shot { a: number; b: number; clip: string }

/** A script's scene and where it stands in the cut (fork). */
interface ScriptScene {
  key: string
  script: string
  script_index: number
  number: string
  heading: string
  page: number | null
  status: 'in_cut' | 'omitted' | 'reshoot' | 'new' | 'not_in_cut' | 'unplaced' | string
  replaces: string | null
}

interface Sheet {
  rows: SheetRow[]
  shots: Shot[]
  shots_from: 'aaf' | 'picture' | null
  cast: string[]
  script_scenes?: ScriptScene[] | null
  proposed_at: string | null
  version_id: string | null
  duration: number | null
  timeline: { fps: number; start_frame: number; offset: number } | null
  has: { aaf: boolean; transcript: boolean; scripts: boolean }
  job: { state?: string; step?: string | null; done?: number; total?: number; error?: string | null }
  ai: boolean
}

const DN = ['DAY', 'NIGHT', 'DAWN', 'DUSK', 'MORNING', 'EVENING', 'CONTINUOUS']
const IE = ['INT', 'EXT', 'INT/EXT']

function tc(seconds: number, sheet: Sheet): string {
  const fps = Math.round(sheet.timeline?.fps || 24)
  let f = Math.round(seconds * (sheet.timeline?.fps || 24))
  if (sheet.timeline) f += sheet.timeline.start_frame - sheet.timeline.offset
  f = Math.max(0, f)
  const ff = f % fps
  const s = Math.floor(f / fps)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(Math.floor(s / 3600))}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}:${p(ff)}`
}

function length(seconds: number): string {
  const s = Math.max(0, Math.round(seconds))
  return s >= 60 ? `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s` : `${s}s`
}

/** A new row's id (called from event handlers only). */
function newRowId(): string {
  return globalThis.crypto?.randomUUID?.().replace(/-/g, '').slice(0, 10) ?? String(Date.now() % 1e10)
}

const byTime = (rows: SheetRow[]) => [...rows].sort((a, b) => a.start - b.start)

export function ContinuitySheet({
  projectId,
  assetId,
  canEdit, requestedVersion, requestedNumber, history,
}: {
  requestedVersion?: string | null
  requestedNumber?: number
  history?: {id:string; version_number:number|null}[]
  projectId: string
  assetId: string
  canEdit: boolean
}) {
  const key = `/assets/${assetId}/continuity/sheet`
  const { data: response, mutate, error: loadError } = useSWR<Sheet>(key, (k: string) => api.get<Sheet>(k), {
    refreshInterval: (s) => (['running', 'queued', 'stopping'].includes(s?.job?.state ?? '') ? 2500 : 0),
  })
  const mismatch = !!requestedVersion && !!response && response.version_id !== requestedVersion
  const sheet = mismatch ? undefined : response
  const lab = useLab(projectId, assetId, sheet?.version_id ?? null)
  useCollab({ kind: 'continuity', projectId, assetId, enabled: true, onChanged: () => void mutate() })
  // What's on screen while it's being typed and saved; the server's otherwise.
  const [draft, setDraft] = React.useState<SheetRow[] | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [picked, setPicked] = React.useState<string[]>([])
  const [open, setOpen] = React.useState<string | null>(null)
  // The row a plain click or ↑/↓ last landed on, for Shift-click ranges.
  const anchor = React.useRef<string | null>(null)
  // Columns in the order they were dragged into (fork).
  const SHEET_COLS = ['picture', 'scene', 'ie', 'location', 'dn', 'characters', 'description', 'notes', 'tcin', 'tcout', 'length']
  const colOrder = useColumnOrder('ff:continuity-columns')
  const sheetCols = colOrder.ordered(SHEET_COLS)
  const colDrag = (k: string) => reorderProps(k, (from, to, side) => colOrder.move(SHEET_COLS, from, to, side))
  const playerRef = React.useRef<MarkPlayerHandle>(null)
  // The picture's height, dragged by the handle under it (fork).
  const [stageH, setStageH] = useStageHeight('continuity')
  const stageRef = React.useRef<HTMLDivElement>(null)
  const [dragId, setDragId] = React.useState<string | null>(null)
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const rows = draft ?? sheet?.rows ?? []
  const { resolve: identify } = useSceneIdentity(projectId, assetId, sheet?.version_id, sheet)
  const evidence = React.useMemo(() => new Map((draft ?? sheet?.rows ?? []).map(row =>
    [row.id, row.by?.number === 'you' ? null : identify(row)])), [draft, sheet, identify])
  const job = sheet?.job ?? {}
  const working = ['running', 'queued', 'stopping'].includes(job.state ?? '')

  const save = React.useCallback(
    (next: SheetRow[]) => {
      setDraft(next)
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(async () => {
        try {
          const res = await api.put<Sheet>(key, { rows: next })
          await mutate(res, { revalidate: false })
          setDraft((cur) => (cur === next ? null : cur))
          setError(null)
        } catch (err) {
          setError(err instanceof ApiError ? err.detail : "Couldn't save")
        }
      }, 700)
    },
    [key, mutate],
  )

  const setCell = (id: string, field: Field, value: string | string[]) =>
    save(rows.map((r) => (r.id === id ? { ...r, [field]: value, by: { ...r.by, [field]: 'you' } } : r)))

  const run = async (path: string, body: object = {}) => {
    setError(null)
    try {
      const res = await api.post<Sheet>(`${key}/${path}`, body)
      await mutate(res, { revalidate: false })
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Couldn't start that")
    }
  }

  // Row edits that change where scenes start and end, in time order.
  const mergeNext = (id: string) => {
    const t = byTime(rows)
    const i = t.findIndex((r) => r.id === id)
    if (i < 0 || i >= t.length - 1) return
    const a = t[i]
    const b = t[i + 1]
    const chars = [...a.characters, ...b.characters.filter((c) => !a.characters.includes(c))]
    const joined: SheetRow = {
      ...a,
      end: b.end,
      characters: chars,
      notes: [a.notes, b.notes].filter(Boolean).join('\n'),
      description: a.description || b.description,
    }
    save(rows.filter((r) => r.id !== b.id).map((r) => (r.id === a.id ? joined : r)))
  }
  const splitAt = (id: string, at: number) => {
    const r = rows.find((x) => x.id === id)
    if (!r || at <= r.start + 0.05 || at >= r.end - 0.05) return
    const second: SheetRow = {
      ...r,
      id: newRowId(),
      start: at,
      description: '',
      notes: '',
      by: { ...r.by, description: undefined, notes: undefined },
    }
    const i = rows.findIndex((x) => x.id === id)
    const next = [...rows]
    next.splice(i, 1, { ...r, end: at }, second)
    save(next)
  }
  // Move the edge between a row and the one after it in time.
  const moveEdge = (id: string, to: number) => {
    const t = byTime(rows)
    const i = t.findIndex((r) => r.id === id)
    const next = t[i + 1]
    if (i < 0 || !next || to <= t[i].start + 0.05 || to >= next.end - 0.05) return
    save(rows.map((r) => (r.id === id ? { ...r, end: to } : r.id === next.id ? { ...r, start: to } : r)))
  }
  const reorder = (from: string, to: string) => {
    if (from === to) return
    const next = [...rows]
    const i = next.findIndex((r) => r.id === from)
    const [moved] = next.splice(i, 1)
    next.splice(next.findIndex((r) => r.id === to), 0, moved)
    save(next)
  }

  // Several rows into one (fork): the selected ones, joined in cut order.
  const combine = (ids: string[]) => {
    const t = byTime(rows).filter((r) => ids.includes(r.id))
    if (t.length < 2) return
    const first = t[0]
    const chars = Array.from(new Set(t.flatMap((r) => r.characters)))
    const joined: SheetRow = {
      ...first,
      end: Math.max(...t.map((r) => r.end)),
      characters: chars,
      notes: t.map((r) => r.notes).filter(Boolean).join('\n'),
      description: t.map((r) => r.description).find(Boolean) ?? '',
    }
    const gone = new Set(t.slice(1).map((r) => r.id))
    save(rows.filter((r) => !gone.has(r.id)).map((r) => (r.id === first.id ? joined : r)))
    setPicked([first.id])
  }
  // Click picks a row and goes to it; Shift-click picks a run; ⌘/Ctrl-click adds or takes one off.
  const pick = (id: string, e?: { shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean }, go = true) => {
    if (e?.shiftKey && anchor.current) {
      const a = rows.findIndex((r) => r.id === anchor.current)
      const b = rows.findIndex((r) => r.id === id)
      if (a >= 0 && b >= 0) {
        setPicked(rows.slice(Math.min(a, b), Math.max(a, b) + 1).map((r) => r.id))
        return
      }
    }
    if (e?.metaKey || e?.ctrlKey) {
      setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]))
      anchor.current = id
      return
    }
    setPicked([id])
    anchor.current = id
    const r = rows.find((x) => x.id === id)
    if (go && r) playerRef.current?.seek(r.start + 0.5 / (sheet?.timeline?.fps || 24))
  }
  const sceneRate = sheet?.timeline?.fps || 24
  const moveScene = (direction: 1 | -1, extend: boolean) => {
    const selected = rows.findIndex(r => r.id === anchor.current)
    const i = extend && selected >= 0 ? selected + direction : adjacentRow(rows,
      r => [r.start, r.end], selected, playerRef.current?.time() ?? 0, direction)
    const row = rows[i]
    if (!row) return
    if (extend && selected >= 0) {
      const base = rows.findIndex(r => r.id === picked[0])
      if (base >= 0) {
        const origin = selected === base ? rows.findIndex(r => r.id === picked[picked.length - 1]) : base
        setPicked(rows.slice(Math.min(i, origin), Math.max(i, origin) + 1).map(r => r.id))
        anchor.current = row.id
      }
    } else pick(row.id)
    document.getElementById('crow-' + row.id)?.scrollIntoView({ block: 'nearest' })
  }
  const sceneEdge = (last: boolean) => {
    const player = playerRef.current
    if (!player) return
    const time = player.time()
    const row = (picked.length === 1 && rows.find(r => r.id === picked[0])) ||
      rows.find(r => r.start <= time && time < r.end)
    if (!row) return
    player.video()?.pause()
    player.seek(edgeTime(row.start, row.end, sceneRate, last))
  }
  useToolKeys({
    enabled: !!sheet?.version_id,
    videos: () => [playerRef.current?.video()],
    toggle: () => playerRef.current?.toggle(),
    step: frames => {
      playerRef.current?.step(frames)
      const t = playerRef.current?.time() ?? 0
      const here = rows.find(r => r.start <= t && t < r.end)
      if (here && here.id !== anchor.current) {
        pick(here.id, undefined, false)
        document.getElementById('crow-' + here.id)?.scrollIntoView({ block: 'nearest' })
      }
    },
    prev: extend => moveScene(-1, extend),
    next: extend => moveScene(1, extend),
    edge: sceneEdge,
    home: () => playerRef.current?.seek(0),
    end: () => playerRef.current?.seek(Math.max(0, (playerRef.current?.duration() ?? 0) - 0.5 / sceneRate)),
  })

  const [liveScene, setLiveScene] = React.useState<string | null>(null)
  const sceneListRef = React.useRef<HTMLDivElement>(null)
  const sceneHandsOn = useHandsOn(sceneListRef)
  const entryKey = playheadKey(assetId, sheet?.version_id)
  useEntryCenter(sceneListRef, entryKey, list => {
    if (sceneHandsOn()) return null
    const i = nearestSpan(rows, entryTime(entryKey, playerRef.current?.video()), row => [row.start,row.end])
    return i < 0 ? null : list.querySelector('#crow-' + CSS.escape(rows[i].id))
  })
  // The scene at the playhead (fork): marked, kept in view while following.
  const followScene = (t: number) => {
    const here = byTime(rows).find((r) => r.start <= t + 1e-4 && t < r.end)?.id ?? null
    if (here === liveScene) return
    setLiveScene(here)
    if (here && followingPlayhead() && !sceneHandsOn())
      requestAnimationFrame(() => revealIn(sceneListRef.current, document.getElementById(`crow-${here}`), {block:'follow'}))
  }
  const followSceneRef = React.useRef(followScene)
  React.useEffect(() => {
    followSceneRef.current = followScene
  })

  const exportCsv = () => {
    if (!sheet) return
    const q = (v: string) => `"${v.replace(/"/g, '""')}"`
    const lines = [
      ['#', 'Scene', 'INT/EXT', 'Location', 'D/N', 'Characters', 'Description', 'Notes', 'TC in', 'TC out', 'Length'].join(','),
      ...rows.map((r, i) =>
        [String(i + 1), r.number, r.int_ext, r.location, r.dn, r.characters.join(', '), r.description, r.notes,
          tc(r.start, sheet), tc(r.end, sheet), length(r.end - r.start)].map((v) => q(String(v ?? ''))).join(','),
      ),
    ]
    const blob = new Blob([lines.join('\n')], { type: 'text/csv' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = 'continuity.csv'
    a.click()
    URL.revokeObjectURL(a.href)
  }

  if (loadError) return <button data-no-picture="" className="mt-6 text-accent" onClick={() => void mutate()}>Couldn’t load Continuity. Retry</button>
  if (mismatch) {
    const earlier = history?.find(h => requestedNumber && h.version_number === requestedNumber)
    const base = `/projects/${projectId}/assets/${assetId}`
    return <div data-no-picture="" className="mt-6 rounded-xl border border-border p-5 text-sm text-text-secondary">
      <p>{earlier ? 'A saved Continuity build is available for this version.' :
        'There’s no matching scene sheet for this version. New rows can only be proposed on the active sheet.'}</p>
      <div className="mt-3 flex gap-4 text-accent">
        {earlier && <Link href={base + '/continuity?review=1&history=' + encodeURIComponent(earlier.id)} replace>Open saved build</Link>}
        {response?.version_id && <Link href={base + '?version=' + encodeURIComponent(response.version_id)}>Review the sheet’s version</Link>}
        <Link href={base + '?version=' + encodeURIComponent(requestedVersion!)} replace>Return to this version</Link>
      </div>
    </div>
  }
  if (!sheet) return <WorkspaceLoading layout="table" />

  const castAll = Array.from(new Set([...sheet.cast, ...rows.flatMap((r) => r.characters)]))
  // The scripts against the cut (fork): what the old Script order tab showed.
  const scriptScenes = sheet.script_scenes ?? []
  const scenesByKey = new Map(scriptScenes.map((sc) => [sc.key, sc]))
  const notIn = scriptScenes.filter((sc) => ['omitted', 'unplaced', 'not_in_cut'].includes(sc.status))
  const tally = (st: string) => scriptScenes.filter((sc) => sc.status === st).length
  const timeOrder = byTime(rows)
  const total = sheet.duration || (timeOrder.length ? timeOrder[timeOrder.length - 1].end : 0)

  return (
    <div className="ff-work-table mt-2 flex min-h-0 flex-1 flex-col">
      {!rows.length && !working && <p className="mb-2 text-sm text-text-secondary">
        {canEdit ? 'Use Propose rows to start the scene sheet from this picture. An AAF, script and transcript can help identify scenes.' :
          'No scenes yet. A project editor can propose the first rows.'}
      </p>}
      {/* What it's made from, and what Claude is doing. */}
      <div className="flex flex-wrap items-center gap-2 print:hidden">
        <p className="min-w-0 flex-1 text-xs text-text-tertiary">
          {rows.length} row{rows.length === 1 ? '' : 's'}
          {sheet.shots.length > 0 &&
            ` · ${sheet.shots.length} shots from ${sheet.shots_from === 'picture' ? 'the picture' : 'the AAF'}`}
          {!sheet.has.aaf && ' · no AAF (cuts are found in the picture)'}
          {!sheet.has.scripts && ' · no scripts picked (Transcript tab)'}
        </p>
        {working ? (
          <span className="inline-flex items-center gap-2 text-xs text-text-secondary">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
            {job.state === 'queued' ? 'Waiting to start…' : job.state === 'stopping' ? 'Stopping…' : job.step || 'Working…'}
            {job.total ? ` ${job.done ?? 0} of ${job.total}` : ''}
            {canEdit && job.state !== 'stopping' && (
              <button type="button" onClick={() => void run('stop')} className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-bg-hover">
                <Square className="h-3 w-3" /> Stop
              </button>
            )}
          </span>
        ) : (
          canEdit && (
            <>
              {sheet.ai && picked.length > 0 && (
                <Button size="sm" variant="secondary" onClick={() => void run('describe', { ids: picked, force: true })}>
                  <Sparkles className="mr-1.5 h-3.5 w-3.5" /> Describe {picked.length} again
                </Button>
              )}
              {sheet.ai && rows.some((r) => !r.description) && rows.length > 0 && (
                <Button size="sm" variant="secondary" onClick={() => void run('describe', {})}
                  title="Claude looks at three frames of each scene with no description, its dialogue and script, and fills in what nobody typed.">
                  <Sparkles className="mr-1.5 h-3.5 w-3.5" /> Describe empty rows
                </Button>
              )}
              <Button
                size="sm"
                variant={rows.length ? 'secondary' : 'primary'}
                onClick={() => {
                  if (rows.length && !window.confirm('Start over with new rows from Claude? The rows here, and what was typed in them, are replaced.')) return
                  void run('propose')
                }}
                title="Rows from the cut's shots (AAF, or found in the picture), clip names, the scripts and the dialogue; then Claude describes each from its frames."
              >
                <Sparkles className="mr-1.5 h-3.5 w-3.5" /> {rows.length ? 'Start over' : 'Propose rows'}
              </Button>
            </>
          )
        )}
        {rows.length > 0 && (
          <Button size="sm" variant="secondary" onClick={exportCsv}>
            <Download className="mr-1.5 h-3.5 w-3.5" /> CSV
          </Button>
        )}
      </div>
      {(error || job.error) && <p className="mt-1.5 text-xs text-status-error">{error || job.error}</p>}

      {/* The cut, playing on top (fork): each row's stretch marked on its bar. */}
      {sheet.version_id && (
        <div ref={stageRef} className="ff-monitor mt-2 print:hidden">
          <MarkPlayer
            ref={playerRef}
            onTime={(t) => followSceneRef.current(t)}
            stageHeight={stageH}
            assetId={assetId}
            versionId={sheet.version_id}
            fps={sheet.timeline?.fps || 24}
            tc={(t) => tc(Math.floor(t * sceneRate + 1e-6) / sceneRate, sheet)}
            marks={{ in: null, out: null }}
            onMarks={() => {}}
            noMarks zoomable onEdge={sceneEdge}
            maxHeight="max-h-[34vh]"
            ranges={timeOrder.map((r) => ({ id: r.id, t_in: r.start, t_out: r.end, label: `${r.number ? `Sc. ${r.number} · ` : ''}${r.location || 'Row'}${r.dn ? ' · ' + r.dn : ''}` }))}
            picked={picked.length === 1 ? picked[0] : null}
            onPick={(id) => {
              pick(id)
              document.getElementById(`crow-${id}`)?.scrollIntoView({ block: 'nearest' })
            }}
            action={
              <span className="order-last basis-full text-[11px] text-text-tertiary">
                ↑/↓ scene · ←/→ frame · I/O first/last · Space play · Shift/⌘-click rows to pick several · right-click to combine
              </span>
            }
          />
          <StageGrip target={() => stageRef.current?.querySelector('[data-stage]')} onChange={setStageH} className="mt-1" />
        </div>
      )}

      {/* The cut as a bar: each row's stretch. Click to go to it. */}
      {rows.length > 0 && total > 0 && (
        <div className="mt-3 flex h-5 w-full overflow-hidden rounded bg-bg-tertiary print:hidden" aria-label="Rows along the cut">
          {timeOrder.map((r, i) => (
            <button
              key={r.id}
              type="button"
              title={`${r.number ? `Sc. ${r.number} · ` : ''}${r.location || 'Row'} · ${length(r.end - r.start)}`}
              onClick={(e) => {
                pick(r.id, e)
                document.getElementById(`crow-${r.id}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
              }}
              style={{ width: `${((r.end - r.start) / total) * 100}%` }}
              className={cn('h-full border-r border-bg-primary text-[9px] text-white hover:brightness-125',
                picked.includes(r.id) ? 'bg-amber-500' : i % 2 ? 'bg-accent' : 'bg-accent-hover')}
            >
              <span className="block truncate px-0.5">{r.number}</span>
            </button>
          ))}
        </div>
      )}

      {rows.length === 0 && !working && (
        <div className="mt-6 rounded-xl border border-dashed border-border p-8 text-sm text-text-tertiary">
          {canEdit
            ? 'Propose rows: Claude groups the cut’s shots into scenes, from the AAF’s cuts and clip names, the scripts and the dialogue, then describes each from a few frames. You can change everything after.'
            : 'No continuity rows yet.'}
        </div>
      )}

      {rows.length > 0 && (
        <div ref={sceneListRef} className="ff-dock-room ff-work-scroll mt-2 flex-1 overflow-auto overscroll-contain rounded-lg border border-border print:overflow-visible">
          <table className="w-full min-w-[1250px] border-collapse text-sm">
            <thead className="sticky top-0 z-10 bg-bg-secondary text-left text-[11px] uppercase tracking-wide text-text-tertiary">
              <tr>
                <th className="w-6 px-1 py-2 print:hidden" />
                <th className="w-8 px-1 py-2">#</th>
                {orderedCells(sheetCols, {
                  picture: <th key="picture" {...colDrag('picture')} className="cursor-grab data-[col-over=before]:shadow-[inset_2px_0_0_var(--accent)] data-[col-over=after]:shadow-[inset_-2px_0_0_var(--accent)] w-28 px-1 py-2">Picture</th>,
                  scene: <th key="scene" {...colDrag('scene')} className="cursor-grab data-[col-over=before]:shadow-[inset_2px_0_0_var(--accent)] data-[col-over=after]:shadow-[inset_-2px_0_0_var(--accent)] w-16 px-1 py-2">Scene</th>,
                  ie: <th key="ie" {...colDrag('ie')} className="cursor-grab data-[col-over=before]:shadow-[inset_2px_0_0_var(--accent)] data-[col-over=after]:shadow-[inset_-2px_0_0_var(--accent)] w-20 px-1 py-2">I/E</th>,
                  location: <th key="location" {...colDrag('location')} className="cursor-grab data-[col-over=before]:shadow-[inset_2px_0_0_var(--accent)] data-[col-over=after]:shadow-[inset_-2px_0_0_var(--accent)] w-40 px-1 py-2">Location</th>,
                  dn: <th key="dn" {...colDrag('dn')} className="cursor-grab data-[col-over=before]:shadow-[inset_2px_0_0_var(--accent)] data-[col-over=after]:shadow-[inset_-2px_0_0_var(--accent)] w-24 px-1 py-2">D/N</th>,
                  characters: <th key="characters" {...colDrag('characters')} className="cursor-grab data-[col-over=before]:shadow-[inset_2px_0_0_var(--accent)] data-[col-over=after]:shadow-[inset_-2px_0_0_var(--accent)] w-48 px-1 py-2">Characters</th>,
                  description: <th key="description" {...colDrag('description')} className="cursor-grab data-[col-over=before]:shadow-[inset_2px_0_0_var(--accent)] data-[col-over=after]:shadow-[inset_-2px_0_0_var(--accent)] min-w-[220px] px-1 py-2">Description</th>,
                  notes: <th key="notes" {...colDrag('notes')} className="cursor-grab data-[col-over=before]:shadow-[inset_2px_0_0_var(--accent)] data-[col-over=after]:shadow-[inset_-2px_0_0_var(--accent)] w-48 px-1 py-2">Notes</th>,
                  tcin: <th key="tcin" {...colDrag('tcin')} className="cursor-grab data-[col-over=before]:shadow-[inset_2px_0_0_var(--accent)] data-[col-over=after]:shadow-[inset_-2px_0_0_var(--accent)] w-24 px-1 py-2">TC in</th>,
                  tcout: <th key="tcout" {...colDrag('tcout')} className="cursor-grab data-[col-over=before]:shadow-[inset_2px_0_0_var(--accent)] data-[col-over=after]:shadow-[inset_-2px_0_0_var(--accent)] w-24 px-1 py-2">TC out</th>,
                  length: <th key="length" {...colDrag('length')} className="cursor-grab data-[col-over=before]:shadow-[inset_2px_0_0_var(--accent)] data-[col-over=after]:shadow-[inset_-2px_0_0_var(--accent)] w-16 px-1 py-2">Length</th>,
                })}
                <th className="w-8 px-1 py-2 print:hidden" />
              </tr>
            </thead>
            <tbody>
              <TrackerRows rows={rows} list={sceneListRef} selector="tr[id^='crow-']" estimate={73}
                pinned={r => r.id === open || r.id === dragId || r.id === liveScene}
                anchor={(r, _, height) => <tr key={r.id} id={`crow-${r.id}`} aria-hidden="true" style={{ height }}><td className="p-0" /></tr>}>
                  {(r, i) => {
                const shots = sheet.shots.filter((s) => (s.a + s.b) / 2 >= r.start && (s.a + s.b) / 2 < r.end)
                const isOpen = open === r.id
                const match = evidence.get(r.id)
                const after = timeOrder[timeOrder.findIndex((x) => x.id === r.id) + 1]
                return (
                  <React.Fragment key={r.id}>
                    <ContextMenu.Root>
                    <ContextMenu.Trigger asChild disabled={!canEdit}>
                    <tr
                      id={`crow-${r.id}`}
                      onClick={(e) => {
                        // Typing in a cell doesn't move the picture.
                        const el = e.target as HTMLElement
                        const typing = !!el.closest('input, textarea, select, button, [role="button"], a')
                        if (typing && !(e.shiftKey || e.metaKey || e.ctrlKey)) {
                          if (!picked.includes(r.id)) {
                            setPicked([r.id])
                            anchor.current = r.id
                          }
                          return
                        }
                        pick(r.id, e)
                      }}
                      onContextMenu={() => {
                        if (!picked.includes(r.id)) {
                          setPicked([r.id])
                          anchor.current = r.id
                        }
                      }}
                      onDragOver={(e) => dragId && e.preventDefault()}
                      onDrop={(e) => {
                        e.preventDefault()
                        if (dragId) reorder(dragId, r.id)
                        setDragId(null)
                      }}
                      className={cn('cursor-default border-t border-border align-top', picked.includes(r.id) ? 'bg-accent-muted' : 'hover:bg-bg-hover', dragId === r.id && 'opacity-50', liveScene === r.id && 'bg-accent-muted')}
                    >
                      <td className="px-1 py-2 print:hidden">
                        {canEdit && (
                          <span
                            draggable
                            onDragStart={() => setDragId(r.id)}
                            onDragEnd={() => setDragId(null)}
                            className="cursor-grab text-text-tertiary hover:text-text-primary"
                            title="Drag to reorder"
                          >
                            <GripVertical className="h-4 w-4" />
                          </span>
                        )}
                      </td>
                      <td className="px-1 py-2 text-xs text-text-tertiary">{i + 1}</td>
                      {orderedCells(sheetCols, {
                        picture: (
                          <td key="picture" className="px-1 py-2">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation()
                              pick(r.id)
                              setTimeout(() => playerRef.current?.toggle(), 50)
                            }}
                            className="group relative block h-14 w-24"
                            title="Play the scene in the player above"
                          >
                            {sheet.version_id && (
                              <VfxThumb assetId={assetId} versionId={sheet.version_id} seconds={r.start + Math.min(1.5, (r.end - r.start) / 2)} className="h-full w-full" />
                            )}
                            <Play className="absolute inset-0 m-auto h-5 w-5 text-white opacity-0 drop-shadow group-hover:opacity-100" />
                          </button>
                          {shots.length > 0 && (
                            <button type="button" onClick={() => setOpen(isOpen ? null : r.id)} className="mt-1 inline-flex items-center text-[11px] text-text-tertiary hover:text-text-primary print:hidden">
                              {isOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                              {shots.length} shot{shots.length === 1 ? '' : 's'}
                            </button>
                          )}
                        </td>
                        ),
                        scene: (
                          <td key="scene" className="px-1 py-2">
                          <Cell value={r.number} by={r.by.number} edit={canEdit} onSave={(v) => setCell(r.id, 'number', v)} className="w-14" />
                          <SceneEvidence match={match} accept={canEdit && !working && match?.number && !r.number.trim()
                            ? () => setCell(r.id, 'number', match.number) : undefined} />
                          {(() => {
                            const sc = r.script_key ? scenesByKey.get(r.script_key) : undefined
                            if (!sc || (sc.status !== 'reshoot' && sc.status !== 'new')) return null
                            return (
                              <span
                                className={cn('mt-1 inline-block rounded px-1 py-0.5 text-[10px]', sc.status === 'reshoot' ? 'bg-amber-500/20 text-amber-200' : 'bg-emerald-500/20 text-emerald-200')}
                                title={sc.script}
                              >
                                {sc.status === 'reshoot' ? `Reshoot${sc.replaces ? ` of ${sc.replaces}` : ''}` : 'New scene'}
                              </span>
                            )
                          })()}
                        </td>
                        ),
                        ie: (
                          <td key="ie" className="px-1 py-2"><Choice value={r.int_ext} options={IE} by={r.by.int_ext} edit={canEdit} onSave={(v) => setCell(r.id, 'int_ext', v)} /></td>
                        ),
                        location: (
                          <td key="location" className="px-1 py-2"><Cell value={r.location} by={r.by.location} edit={canEdit} onSave={(v) => setCell(r.id, 'location', v)} multiline /></td>
                        ),
                        dn: (
                          <td key="dn" className="px-1 py-2"><Choice value={r.dn} options={DN} by={r.by.dn} edit={canEdit} onSave={(v) => setCell(r.id, 'dn', v)} /></td>
                        ),
                        characters: (
                          <td key="characters" className="px-1 py-2"><People value={r.characters} cast={castAll} by={r.by.characters} edit={canEdit} onSave={(v) => setCell(r.id, 'characters', v)} />
                            {lab && canEdit && screenCast(lab, r.start, r.end).filter(name => !r.characters.includes(name)).map(name => (
                              <div key={name} className="mt-1 text-xs text-text-secondary" title="Possible appearance from the local report. Check the picture before editing.">
                                On screen? {name}
                              </div>
                            ))}
                          </td>
                        ),
                        description: (
                          <td key="description" className="px-1 py-2"><Cell value={r.description} by={r.by.description} edit={canEdit} onSave={(v) => setCell(r.id, 'description', v)} multiline placeholder={working ? 'Claude is writing…' : ''} /></td>
                        ),
                        notes: (
                          <td key="notes" className="px-1 py-2"><Cell value={r.notes} by={r.by.notes} edit={canEdit} onSave={(v) => setCell(r.id, 'notes', v)} multiline /></td>
                        ),
                        tcin: (
                          <td key="tcin" className="px-1 py-2 font-mono text-xs tabular-nums text-text-secondary">{tc(r.start, sheet)}</td>
                        ),
                        tcout: (
                          <td key="tcout" className="px-1 py-2 font-mono text-xs tabular-nums text-text-secondary">{tc(r.end, sheet)}</td>
                        ),
                        length: (
                          <td key="length" className="px-1 py-2 text-xs tabular-nums text-text-secondary">{length(r.end - r.start)}</td>
                        ),
                      })}
                      <td className="px-1 py-2 print:hidden">
                        {canEdit && (
                          <DropdownMenu.Root>
                            <DropdownMenu.Trigger className="rounded p-1 text-text-tertiary hover:bg-bg-hover hover:text-text-primary" aria-label="Row actions">
                              <MoreHorizontal className="h-4 w-4" />
                            </DropdownMenu.Trigger>
                            <DropdownMenu.Portal>
                              <DropdownMenu.Content align="end" className="z-50 min-w-[220px] rounded-lg border border-border bg-bg-elevated p-1 text-sm shadow-xl">
                                {sheet.ai && (
                                  <DropdownMenu.Item onSelect={() => void run('describe', { ids: [r.id], force: true })} className="cursor-pointer rounded px-2 py-1.5 outline-none hover:bg-bg-hover">
                                    Describe again with Claude
                                  </DropdownMenu.Item>
                                )}
                                {shots.length > 1 && (
                                  <DropdownMenu.Item onSelect={() => setOpen(r.id)} className="cursor-pointer rounded px-2 py-1.5 outline-none hover:bg-bg-hover">
                                    Split at a shot…
                                  </DropdownMenu.Item>
                                )}
                                {after && (
                                  <DropdownMenu.Item onSelect={() => mergeNext(r.id)} className="cursor-pointer rounded px-2 py-1.5 outline-none hover:bg-bg-hover">
                                    Merge with the next scene in the cut
                                  </DropdownMenu.Item>
                                )}
                                {timeOrder[0]?.id !== r.id && (
                                  <DropdownMenu.Item
                                    onSelect={() => mergeNext(timeOrder[timeOrder.findIndex((x) => x.id === r.id) - 1].id)}
                                    className="cursor-pointer rounded px-2 py-1.5 outline-none hover:bg-bg-hover"
                                  >
                                    Merge into the scene before
                                  </DropdownMenu.Item>
                                )}
                                <DropdownMenu.Item onSelect={() => save(byTime(rows))} className="cursor-pointer rounded px-2 py-1.5 outline-none hover:bg-bg-hover">
                                  Put all rows back in cut order
                                </DropdownMenu.Item>
                              </DropdownMenu.Content>
                            </DropdownMenu.Portal>
                          </DropdownMenu.Root>
                        )}
                      </td>
                    </tr>
                    </ContextMenu.Trigger>
                    <ContextMenu.Portal>
                      <ContextMenu.Content className="z-50 min-w-[240px] rounded-lg border border-border bg-bg-elevated p-1 text-text-primary shadow-xl">
                        {picked.length > 1 && picked.includes(r.id) && (
                          <ContextMenu.Item className="cursor-pointer rounded px-2 py-1.5 text-sm outline-none data-[highlighted]:bg-bg-hover data-[disabled]:opacity-40" onSelect={() => combine(picked)}>
                            Combine the {picked.length} picked into one scene
                          </ContextMenu.Item>
                        )}
                        <ContextMenu.Item
                          className="cursor-pointer rounded px-2 py-1.5 text-sm outline-none data-[highlighted]:bg-bg-hover data-[disabled]:opacity-40"
                          disabled={timeOrder[0]?.id === r.id}
                          onSelect={() => {
                            const k = timeOrder.findIndex((x) => x.id === r.id)
                            if (k > 0) combine([timeOrder[k - 1].id, r.id])
                          }}
                        >
                          Combine with the previous scene
                        </ContextMenu.Item>
                        <ContextMenu.Item className="cursor-pointer rounded px-2 py-1.5 text-sm outline-none data-[highlighted]:bg-bg-hover data-[disabled]:opacity-40" disabled={!after} onSelect={() => after && combine([r.id, after.id])}>
                          Combine with the next scene
                        </ContextMenu.Item>
                        <ContextMenu.Separator className="my-1 h-px bg-border" />
                        <ContextMenu.Item
                          className="cursor-pointer rounded px-2 py-1.5 text-sm outline-none data-[highlighted]:bg-bg-hover data-[disabled]:opacity-40"
                          onSelect={() => {
                            const t = playerRef.current?.time() ?? -1
                            if (t > r.start && t < r.end) splitAt(r.id, t)
                            else setError('Put the player inside this scene, where the new one should start, then split.')
                          }}
                        >
                          Split here, at the player
                        </ContextMenu.Item>
                        {sheet.ai && (
                          <ContextMenu.Item
                            className="cursor-pointer rounded px-2 py-1.5 text-sm outline-none data-[highlighted]:bg-bg-hover data-[disabled]:opacity-40"
                            onSelect={() => void run('describe', { ids: picked.includes(r.id) ? picked : [r.id], force: true })}
                          >
                            Describe {picked.includes(r.id) && picked.length > 1 ? `the ${picked.length} picked` : 'this scene'} again with Claude
                          </ContextMenu.Item>
                        )}
                      </ContextMenu.Content>
                    </ContextMenu.Portal>
                    </ContextMenu.Root>
                    {isOpen && (
                      <tr className="bg-bg-secondary print:hidden">
                        <td />
                        <td colSpan={13} className="px-2 py-2">
                          <p className="mb-1.5 text-[11px] text-text-tertiary">
                            This scene&apos;s shots. {canEdit && 'Start a new row at a shot, or move this scene’s end to a shot (the next scene starts there).'}
                          </p>
                          <div className="flex flex-wrap gap-2">
                            {shots.map((s, k) => (
                              <div key={`${s.a}`} className="w-28">
                                {sheet.version_id && (
                                  <VfxThumb assetId={assetId} versionId={sheet.version_id} seconds={s.a + Math.min(0.5, (s.b - s.a) / 2)} className="h-16 w-28" />
                                )}
                                <p className="mt-0.5 truncate text-[10px] text-text-tertiary" title={s.clip}>{s.clip || tc(s.a, sheet)}</p>
                                {canEdit && k > 0 && (
                                  <div className="flex flex-wrap gap-x-1.5 text-[10px]">
                                    <button type="button" onClick={() => splitAt(r.id, s.a)} className="text-accent hover:underline">New row here</button>
                                    {after && (
                                      <button type="button" onClick={() => moveEdge(r.id, s.a)} className="text-text-secondary hover:underline" title="This shot and the rest go to the next scene">
                                        Next scene from here
                                      </button>
                                    )}
                                  </div>
                                )}
                              </div>
                            ))}
                            {canEdit && after && (() => {
                              // The next scene's first shots, to take into this one.
                              const more = sheet.shots.filter((s) => (s.a + s.b) / 2 >= after.start && (s.a + s.b) / 2 < after.end).slice(0, 4)
                              return more.length > 1 ? (
                                <div className="flex items-center gap-2 border-l border-border pl-2">
                                  {more.slice(1).map((s) => (
                                    <button key={`${s.a}`} type="button" onClick={() => moveEdge(r.id, s.a)} className="w-24 text-left opacity-60 hover:opacity-100" title="Bring the next scene's shots up to here into this one">
                                      {sheet.version_id && <VfxThumb assetId={assetId} versionId={sheet.version_id} seconds={s.a - 0.5} className="h-12 w-24" />}
                                      <span className="inline-flex items-center gap-0.5 text-[10px] text-text-secondary"><Plus className="h-2.5 w-2.5" /> take up to here</span>
                                    </button>
                                  ))}
                                </div>
                              ) : null
                            })()}
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                )
              }}
              </TrackerRows>
            </tbody>
          </table>
          <BackToPlayhead finder={{
              data: rows, count: rows.length,
              fields: i => { const r = rows[i]; return [r.number,r.location,r.int_ext,r.dn,r.characters,r.description,r.notes] },
              target: i => `#crow-${CSS.escape(rows[i].id)}`,
            }} listRef={sceneListRef} selector={liveScene ? `#crow-${liveScene}` : null} />
        </div>
      )}
      {sheet.has.scripts && (
        <details className="mt-3 rounded-lg border border-border bg-bg-secondary px-3 py-2 text-sm print:hidden">
          <summary className="cursor-pointer select-none text-text-secondary">
            Against the scripts
            {scriptScenes.length > 0 ? (
              <span className="text-text-tertiary">
                {' '}· {tally('in_cut')} in the cut · {tally('omitted') + tally('unplaced')} not in it
                {tally('reshoot') ? ` · ${tally('reshoot')} reshot` : ''}
                {tally('new') ? ` · ${tally('new')} new` : ''}
              </span>
            ) : (
              <span className="text-text-tertiary"> · not checked yet</span>
            )}
            {canEdit && !working && (
              <button
                type="button"
                onClick={(e) => {
                  e.preventDefault()
                  void run('check-scripts')
                }}
                className="ml-2 text-xs text-accent hover:underline"
              >
                Check again
              </button>
            )}
          </summary>
          {notIn.length === 0 ? (
            <p className="mt-2 text-xs text-text-tertiary">
              {scriptScenes.length ? 'Every scene of the script is in the cut.' : 'Check to see which script scenes are in the cut.'}
            </p>
          ) : (
            <>
              <p className="mt-2 text-xs text-text-tertiary">
                Script scenes not found in the cut (scenes without dialogue can&apos;t always be placed, so check those by eye):
              </p>
              <ul className="mt-1 columns-1 gap-6 text-xs md:columns-2">
                {notIn.map((sc) => (
                  <li key={sc.key} className="break-inside-avoid py-0.5 text-text-secondary">
                    <span className="font-mono text-text-primary">{sc.number || '—'}</span> {sc.heading}
                    <span className="text-text-tertiary">
                      {sc.page ? ` · p.${sc.page}` : ''}
                      {sc.script_index > 0 ? ` · ${sc.script}` : ''}
                      {sc.status === 'not_in_cut' ? ' · not used' : sc.status === 'unplaced' ? ' · couldn’t place' : ''}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </details>
      )}
      <p className="mt-2 text-xs text-text-tertiary print:hidden">
        Everything can be typed over; what you type is kept when Claude describes again. Cells filled by Claude are marked
        <Sparkles className="mx-1 inline h-3 w-3 text-accent" />. Click a row to go to it; Shift/⌘-click to pick several; right-click to
        combine or split; drag by the handle to reorder.
      </p>
    </div>
  )
}

/** A cell typed into in place; saves when it loses focus. */
function Cell({
  value, by, edit, onSave, multiline = false, className, placeholder,
}: {
  value: string
  by?: string
  edit: boolean
  onSave: (v: string) => void
  multiline?: boolean
  className?: string
  placeholder?: string
}) {
  const [text, setText] = React.useState<string | null>(null)
  const shown = text ?? value
  const done = () => {
    if (text !== null && text !== value) onSave(text)
    setText(null)
  }
  const mark = by === 'claude' && <Sparkles className="absolute right-0.5 top-0.5 h-2.5 w-2.5 text-accent opacity-70" aria-label="Filled by Claude" />
  if (!edit) return <p className={cn('whitespace-pre-wrap text-text-primary', className)}>{value}</p>
  return (
    <div className={cn('relative', className)}>
      {multiline ? (
        <textarea
          value={shown}
          placeholder={placeholder}
          onChange={(e) => setText(e.target.value)}
          onBlur={done}
          rows={Math.min(8, Math.max(2, Math.ceil(shown.length / 42)))}
          className="w-full resize-y rounded border border-transparent bg-transparent px-1 py-0.5 text-sm text-text-primary hover:border-border focus:border-accent focus:outline-none"
        />
      ) : (
        <input
          value={shown}
          onChange={(e) => setText(e.target.value)}
          onBlur={done}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          className="w-full rounded border border-transparent bg-transparent px-1 py-0.5 text-sm text-text-primary hover:border-border focus:border-accent focus:outline-none"
        />
      )}
      {mark}
    </div>
  )
}

/** A short list to pick from, or anything typed. */
function Choice({ value, options, by, edit, onSave }: { value: string; options: string[]; by?: string; edit: boolean; onSave: (v: string) => void }) {
  if (!edit) return <span className="text-text-primary">{value}</span>
  const list = value && !options.includes(value) ? [value, ...options] : options
  return (
    <div className="relative">
      <select
        value={value}
        onChange={(e) => onSave(e.target.value)}
        className="w-full rounded border border-transparent bg-transparent px-0.5 py-0.5 text-sm text-text-primary hover:border-border focus:border-accent focus:outline-none"
      >
        <option value="">—</option>
        {list.map((o) => (
          <option key={o} value={o}>{o}</option>
        ))}
      </select>
      {by === 'claude' && <Sparkles className="absolute -right-0.5 top-0.5 h-2.5 w-2.5 text-accent opacity-70" aria-label="Filled by Claude" />}
    </div>
  )
}

/** Who's in the scene: names from the scripts and transcript, or typed. */
function People({ value, cast, by, edit, onSave }: { value: string[]; cast: string[]; by?: string; edit: boolean; onSave: (v: string[]) => void }) {
  const [typed, setTyped] = React.useState('')
  const [filter, setFilter] = React.useState('')
  const chips = (
    <div className="flex flex-wrap gap-1">
      {value.map((c) => (
        <span key={c} className="inline-flex items-center gap-0.5 rounded bg-bg-tertiary px-1.5 py-0.5 text-xs text-text-primary">
          {c}
          {edit && (
            <span
              role="button"
              tabIndex={-1}
              aria-label={`Take ${c} off`}
              onClick={(e) => {
                e.stopPropagation()
                onSave(value.filter((x) => x !== c))
              }}
              className="text-text-tertiary hover:text-text-primary"
            >
              <X className="h-3 w-3" />
            </span>
          )}
        </span>
      ))}
      {!value.length && <span className="text-xs text-text-tertiary">{edit ? 'Add…' : ''}</span>}
      {by === 'claude' && <Sparkles className="h-2.5 w-2.5 text-accent opacity-70" aria-label="Filled by Claude" />}
    </div>
  )
  if (!edit) return chips
  const shown = cast.filter((c) => !filter || c.toLowerCase().includes(filter.toLowerCase()))
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button type="button" className="w-full rounded border border-transparent px-1 py-0.5 text-left hover:border-border">{chips}</button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={4} className="z-50 w-60 rounded-lg border border-border bg-bg-elevated p-2 shadow-xl">
          <input
            autoFocus
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Find a character"
            className="mb-1.5 w-full rounded border border-border bg-bg-tertiary px-2 py-1 text-xs text-text-primary"
          />
          <div className="max-h-56 overflow-y-auto">
            {shown.map((c) => (
              <label key={c} className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-xs text-text-primary hover:bg-bg-hover">
                <input
                  type="checkbox"
                  className="accent-[var(--accent)]"
                  checked={value.includes(c)}
                  onChange={(e) => onSave(e.target.checked ? [...value, c] : value.filter((x) => x !== c))}
                />
                {c}
              </label>
            ))}
            {!shown.length && <p className="px-1.5 py-1 text-xs text-text-tertiary">No one by that name in the scripts.</p>}
          </div>
          <form
            className="mt-1.5 flex gap-1 border-t border-border pt-1.5"
            onSubmit={(e) => {
              e.preventDefault()
              const name = typed.trim()
              if (name && !value.includes(name)) onSave([...value, name])
              setTyped('')
            }}
          >
            <input
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              placeholder="Someone else"
              className="min-w-0 flex-1 rounded border border-border bg-bg-tertiary px-2 py-1 text-xs text-text-primary"
            />
            <Button size="sm" type="submit">Add</Button>
          </form>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
