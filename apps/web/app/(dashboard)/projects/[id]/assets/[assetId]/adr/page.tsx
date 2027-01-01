'use client'

/**
 * ADR list (fork): mark a line's stretch on the cut (I / O, or Shift-drag on
 * the bar), add it, then fill in who says it and why. Rows pick, highlight
 * and preview like the other trackers (click, ↑/↓, Space).
 */
import { Turnover } from '@/components/editorial/turnover'
import { flagsForAdr } from '@/lib/turnover'
import { TrackerRows } from '@/components/editorial/tracker-rows'
import { BackToPlayhead } from '@/components/editorial/back-to-playhead'
import { entryTime, nearestSpan, useEntryCenter } from '@/hooks/use-entry-center'
import { InfoTip } from '@/components/ui/info-tip'
import { ShareAsLink } from '@/components/editorial/share-as-link'
import * as React from 'react'
import { useToolValue } from '@/hooks/use-tool-value'
import { CutBadge } from '@/components/editorial/cut-badge'
import { useTrackerCrumbs } from '@/components/editorial/use-tracker-crumbs'
import useSWR from 'swr'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { Crosshair, Download, Mic, MoreHorizontal, Play, Plus, Share2, Trash2 } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { downloadAuthed } from '@/lib/tracker-export'
import { effectiveProjectRole } from '@/lib/project-role'
import { useAuthStore } from '@/stores/auth-store'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { MenuAction, ToolbarMenu } from '@/components/editorial/tracker-toolbar'
import { orderedCells, reorderProps, useColumnOrder } from '@/lib/table-columns'
import { timecode } from '@/lib/cue-sheet'
import { useSourceBase } from '@/lib/vfx'
import { originOf, type ZoomOrigin } from '@/lib/zoom-origin'
import { ShotPreview } from '@/components/editorial/shot-preview'
import { VfxThumb } from '@/components/editorial/vfx-thumb'
import { CutPicker, OlderCutBanner, useLiveCutRedirect } from '@/components/editorial/cut-history'
import { useEditHistory } from '@/lib/edit-history'
import { useSearchParams } from 'next/navigation'
import { StageGrip, useStageHeight } from '@/lib/stage-height'
import { WorkspacePlayer as MarkPlayer } from '@/components/editorial/workspace-player'
import { type MarkPlayerHandle, type Marks } from '@/components/editorial/mark-player'
import { followingPlayhead, playheadKey } from '@/lib/playhead'
import { revealIn, useHandsOn } from '@/lib/scroll-follow'
import { adjacentRow, edgeTime } from '@/lib/tracker-navigation'
import { useToolKeys } from '@/hooks/use-tool-keys'
import { AvidMarkersButton } from '@/components/editorial/avid-markers-button'
import {
  PRIORITY_LABEL, REASON_LABEL, STATUS_LABEL, addAdrLine, deleteAdrLine, editAdrLine, useAdr,
  type AdrEdit, type AdrLine,
} from '@/lib/adr'

type Member = { user_id: string; role: string }

export default function AdrPage({ params }: { params: Promise<{ id: string; assetId: string }> }) {
  const { id: projectId, assetId } = React.use(params)
  useTrackerCrumbs(projectId)
  const { user, isSuperAdmin } = useAuthStore()
  const { data: asset } = useSWR<{ id: string; name: string; latest_version?: { id: string } | null }>(
    `/assets/${assetId}`,
    (k: string) => api.get<{ id: string; name: string; latest_version?: { id: string } | null }>(k),
  )
  const { data: members } = useSWR<Member[]>(`/projects/${projectId}/members`, (k: string) => api.get<Member[]>(k))
  const role = effectiveProjectRole(members?.find((m) => m.user_id === user?.id)?.role, isSuperAdmin) ?? 'viewer'
  // An older cut (fork, ?cut=): the lines placed on its picture, view only.
  const paramsHere = useSearchParams()
  const cutId = paramsHere.get('cut')
  useLiveCutRedirect(projectId, cutId, 'adr')
  const canEdit = (role === 'owner' || role === 'editor') && !cutId
  // Columns in the order they were dragged into (fork).
  const ADR_COLS = ['number', 'in', 'out', 'dur', 'character', 'actor', 'line', 'reason', 'scene', 'status', 'priority', 'notes']
  const colOrder = useColumnOrder('ff:adr-columns')
  const adrCols = colOrder.ordered(ADR_COLS)
  const colDrag = (k: string) => reorderProps(k, (from, to, side) => colOrder.move(ADR_COLS, from, to, side))
  const { list, mutate, isLoading } = useAdr(assetId, cutId)
  // The current cut's own video (fork, Codex): a newer upload without an AAF
  // isn't what these lines were spotted against.
  const cutsHere = useEditHistory(cutId ? undefined : projectId)
  const currentCut = cutsHere?.find((c) => c.asset_id === assetId && c.current) ?? cutsHere?.find((c) => c.asset_id === assetId)
  const versionId = cutId ? list?.cut?.version_id ?? undefined : currentCut?.version_id ?? (cutsHere ? asset?.latest_version?.id : undefined)
  const source = useSourceBase(assetId, versionId, null)
  // The Avid sequence's timecode (fork): the picture's sync against its AAF
  // taken off, as the viewer shows it (same request as useSourceBase).
  const { data: tcInfo } = useSWR<{ sync_offset?: number }>(
    versionId ? `/assets/${assetId}/versions/${versionId}/timecode` : null,
    (k: string) => api.get<{ sync_offset?: number }>(k),
    { revalidateOnFocus: false, shouldRetryOnError: false },
  )
  const base = source ? { ...source, startFrames: source.startFrames - (tcInfo?.sync_offset ?? 0) } : null
  const fps = base?.fps || 24
  const tc = (t: number) => timecode((base?.startFrames ?? 0) + Math.round(t * fps), fps)

  const player = React.useRef<MarkPlayerHandle>(null)
  // The picture's height, dragged by the handle under it (fork).
  const [stageH, setStageH] = useStageHeight('adr')
  const stageRef = React.useRef<HTMLDivElement>(null)
  const [marks, setMarks] = React.useState<Marks>({ in: null, out: null })
  const [picked, setPicked] = useToolValue<string | null>(versionId ? 'picked:'+ versionId : null, null)
  const [preview, setPreview] = React.useState<number | null>(null)
  const [origin, setOrigin] = React.useState<ZoomOrigin>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)
  const lines = list?.lines ?? []

  const add = async () => {
    if (marks.in === null || marks.out === null) return
    setBusy(true)
    setError(null)
    try {
      const x = await addAdrLine(assetId, { t_in: marks.in, t_out: marks.out })
      await mutate()
      setMarks({ in: null, out: null })
      setPicked(x.id)
      // Straight into typing who says it.
      setTimeout(() => (document.querySelector(`[data-adr-row="${x.id}"] input`) as HTMLInputElement | null)?.focus(), 50)
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Couldn't add the line")
    } finally {
      setBusy(false)
    }
  }
  const save = async (x: AdrLine, change: AdrEdit) => {
    void mutate((cur) => cur && { ...cur, lines: cur.lines.map((l) => (l.id === x.id ? { ...l, ...change } : l)) }, { revalidate: false })
    try {
      await editAdrLine(x.id, change)
      if ('character' in change || 't_in' in change) void mutate()
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Couldn't save that")
      void mutate()
    }
  }
  const remove = async (x: AdrLine) => {
    if (!window.confirm(`Delete ${x.number}?`)) return
    void mutate((cur) => cur && { ...cur, lines: cur.lines.filter((l) => l.id !== x.id) }, { revalidate: false })
    try {
      await deleteAdrLine(x.id)
    } catch {
      void mutate()
    }
  }
  const lineList = React.useRef<HTMLDivElement>(null)
  const handsOn = useHandsOn(lineList)
  const entryKey = playheadKey(assetId, versionId)
  useEntryCenter(lineList, entryKey, el => {
    if (handsOn() || el.contains(document.activeElement)) return null
    const focus = paramsHere.get('focusVersion') === versionId && paramsHere.get('focusRow')
    if (focus && lines.some(l=>l.id===focus)) return el.querySelector('[data-adr-row="' + CSS.escape(focus) + '"]')
    const i = nearestSpan(lines, entryTime(entryKey, player.current?.video()), line => [line.t_in,line.t_out])
    return i < 0 ? null : el.querySelector('[data-adr-row="' + CSS.escape(lines[i].id) + '"]')
  })
  // Reveal within the list only. Never displace the player or fight an edit.
  const [liveLines, setLiveLines] = React.useState<string>('')
  const followLines = (t: number) => {
    const ids = lines.filter((l) => l.t_in <= t + 1e-4 && t < l.t_out).map((l) => l.id).join(' ')
    if (ids === liveLines) return
    setLiveLines(ids)
    if (ids && followingPlayhead() && !handsOn()) {
      const list = lineList.current
      if (list && !list.contains(document.activeElement)) {
        revealIn(list, list.querySelector('[data-adr-row="' + CSS.escape(ids.split(' ')[0]) + '"]'), {block:'follow'})
      }
    }
  }
  const followLinesRef = React.useRef(followLines)
  React.useEffect(() => {
    followLinesRef.current = followLines
  })
  const pick = (id: string, seek = true) => {
    setPicked(id)
    const x = lines.find((l) => l.id === id)
    if (x && seek) {
      player.current?.seek(edgeTime(x.t_in, x.t_out, fps, false))
      setMarks({ in: x.t_in, out: x.t_out })
    }
    document.querySelector(`[data-adr-row="${id}"]`)?.scrollIntoView({ block: 'nearest' })
  }
  const open = (i: number, from?: Element | null) => {
    player.current?.video()?.pause()
    setOrigin(originOf(from ?? document.querySelector(`[data-adr-row="${lines[i]?.id}"]`)))
    setPreview(i)
  }

  // The same keys as every tool (hooks/use-tool-keys): Space plays, I/E and
  // O/R mark, Q/W go to the marks, G clears them, 6 plays In to Out, Enter
  // adds the marked line (or opens the picked one), ↑/↓ move through the list.
  const inDialog = () => !!document.activeElement?.closest('[role="dialog"], [role="menu"]')
  const pickedAt = () => lines.findIndex((l) => l.id === picked)
  const move = (by: 1 | -1) => {
    if (!lines.length || inDialog()) return
    const i = adjacentRow(lines, line => [line.t_in, line.t_out], pickedAt(), player.current?.time() ?? 0, by)
    if (lines[i]) pick(lines[i].id)
  }
  useToolKeys({
    zoomIn: () => player.current?.zoomBar(1),
    zoomOut: () => player.current?.zoomBar(-1),
    zoomWhole: () => player.current?.zoomBar(0),
    enabled: preview === null,
    videos: () => [player.current?.video()],
    toggle: () => player.current?.toggle(),
    step: (n) => player.current?.step(n),
    home: () => player.current?.seek(0),
    end: () => player.current?.seek(Math.max(0, (player.current?.duration() ?? 0) - 0.01)),
    prev: () => move(-1),
    next: () => move(1),
    open: () => {
      if (canEdit && marks.in !== null && marks.out !== null) void add()
      else if (pickedAt() >= 0) open(pickedAt())
    },
    escape: () => setPicked(null),
    markIn: () => player.current?.markIn(),
    markOut: () => player.current?.markOut(),
    goIn: () => marks.in !== null && player.current?.seek(marks.in),
    goOut: () => marks.out !== null && player.current?.seek(marks.out),
    clearMarks: () => setMarks({ in: null, out: null }),
    playInOut: () => {
      if (marks.in === null || marks.out === null) return
      const v = player.current?.video()
      player.current?.seek(marks.in, true)
      const stopAt = marks.out
      const watch = () => {
        if (!v || v.paused) return
        if (v.currentTime >= stopAt) v.pause()
        else requestAnimationFrame(watch)
      }
      requestAnimationFrame(watch)
    },
  })

  const previewLine = preview !== null ? lines[preview] : undefined
  const csv = () => {
    const q = new URLSearchParams({ start_tc_frames: String(base?.startFrames ?? 0), fps: String(fps) })
    void downloadAuthed(`/assets/${assetId}/adr.csv?${q}`, 'ADR.csv')
  }
  const cell = 'px-1 py-1'
  const sel = 'w-full rounded-md border border-transparent bg-transparent px-1.5 py-1 text-sm text-text-primary outline-none hover:border-border focus:border-border'

  return (
    <div className="absolute inset-0 overflow-auto bg-bg-primary">
      <div className="ff-work-table flex h-full flex-col px-4 py-2">
        <div className="ff-tool-head mb-2 flex shrink-0 flex-wrap items-center gap-2">
          <h1 className="inline-flex items-center gap-2 text-base font-semibold text-text-primary">
            <Mic className="h-4 w-4 text-text-tertiary" /> ADR list
          </h1>
          <CutBadge projectId={projectId} assetId={assetId} name={cutId ? list?.cut?.version_name || list?.cut?.asset_name || asset?.name : asset?.name}
            older={!!cutId}
            history={label => <CutPicker label={label} projectId={projectId} assetId={assetId} page="adr" selected={cutId} />}
          />
          <span className="truncate text-sm text-text-tertiary">{lines.length} line{lines.length === 1 ? '' : 's'}</span>
          <span className="flex-1" />
          <div className="ff-tool-actions ml-auto">
            {!!lines.length && <Turnover project={projectId} area="ADR" column="Actor"
              cut={[(cutId && list?.cut?.version_name) || asset?.name || assetId, (cutId ? list?.cut : currentCut)?.version_number ? "v" + (cutId ? list?.cut : currentCut)?.version_number : ""].filter(Boolean).join(" · ")}
              build={() => lines.map(r => ({
                id: r.id, title: [r.number, r.character, r.line].filter(Boolean).join(' · ') || 'Untitled line',
                group: r.actor || 'Unassigned', status: STATUS_LABEL[r.status]?.label || r.status,
                start: tc(r.t_in), end: tc(r.t_out), detail: [r.scene, r.reason, r.notes, r.check].filter(Boolean).join(' · '),
                flags: flagsForAdr(r.status, r.actor, r.check), locate: () => pick(r.id),
              }))}/>}
            <InfoTip label="About this tool">Mark In and Out on the cut (I / O, or drag on the bar with Shift) and add a line for each piece of dialogue to replace. Lines follow the picture when the cut changes. Enter adds the marked line.</InfoTip>
            <ToolbarMenu label="Share & export" icon={<Share2 className="h-3.5 w-3.5" />}>
              {canEdit && <ShareAsLink projectId={projectId} assetId={assetId} cutName={asset?.name} tab="include_adr" extra={{ allow_cut: true }} />}
              <MenuAction icon={<Download className="h-4 w-4" />} onClick={csv} disabled={!lines.length}>CSV</MenuAction>
              <AvidMarkersButton assetId={assetId} name={asset?.name} />
            </ToolbarMenu>
          </div>
        </div>

        {cutId && list?.cut && (
          <div className="mb-3">
            <OlderCutBanner cut={list.cut} currentHref={`/projects/${projectId}/assets/${assetId}/adr`} />
            {(list.not_in_cut ?? 0) > 0 && (
              <p className="mt-1.5 text-xs text-text-tertiary">
                Today&apos;s lines, where their picture is in this cut. {list.not_in_cut} line{list.not_in_cut === 1 ? '' : 's'} on picture this cut doesn&apos;t have {list.not_in_cut === 1 ? "isn't" : "aren't"} shown.
              </p>
            )}
          </div>
        )}
        <div ref={stageRef} className="ff-monitor">
        <MarkPlayer
          ref={player}
          onTime={(t) => followLinesRef.current(t)}
          stageHeight={stageH}
          zoomable
          assetId={assetId}
          versionId={versionId}
          fps={fps}
          tc={t => tc(Math.floor(t * fps + 1e-6) / fps)}
          marks={marks}
          onMarks={setMarks}
          ranges={lines.map((l) => ({ id: l.id, t_in: l.t_in, t_out: l.t_out, detail: l.status, label: `${l.number} ${l.character} ${l.line}`.trim() }))}
          picked={picked}
          onPick={(id) => pick(id)}
          action={
            canEdit ? (
              <div className="flex items-center gap-1">
                {picked && marks.in !== null && marks.out !== null && (
                  <Button
                    variant="secondary"
                    size="sm"
                    title="Move the picked line to the marks"
                    onClick={() => {
                      const x = lines.find((l) => l.id === picked)
                      if (x) void save(x, { t_in: marks.in!, t_out: marks.out! })
                    }}
                  >
                    <Crosshair className="mr-1 h-3.5 w-3.5" /> Set picked to marks
                  </Button>
                )}
                <Button size="sm" onClick={() => void add()} disabled={busy || marks.in === null || marks.out === null} title="Add a line for the marked stretch (Enter)">
                  <Plus className="mr-1 h-3.5 w-3.5" /> Add line
                </Button>
              </div>
            ) : null
          }
        />
        <StageGrip target={() => stageRef.current?.querySelector('[data-stage]')} onChange={setStageH} className="mt-1" />
        </div>
        <p className="mt-0.5 text-[11px] text-text-tertiary">
          Space plays · I / O mark In and Out · ←/→ a frame (Shift: ten) · Shift-drag on the bar marks a stretch · Enter adds the line
        </p>
        {error && <p className="mt-2 text-sm text-status-error">{error}</p>}

        <datalist id="adr-characters">{(list?.characters ?? []).map((c) => <option key={c} value={c} />)}</datalist>
        <datalist id="adr-actors">{(list?.actors ?? []).map((c) => <option key={c} value={c} />)}</datalist>

        <div ref={lineList} className="ff-work-scroll ff-dock-room mt-2 flex-1 overflow-auto rounded-lg border border-border">
          <table className="w-full min-w-[1200px] border-collapse text-left">
            <thead className="sticky top-0 z-10 bg-bg-secondary text-[11px] uppercase tracking-wide text-text-tertiary">
              <tr>
                <th className="w-[6rem] px-2 py-2" />
                {orderedCells(adrCols, {
                  number: <th key="number" {...colDrag('number')} className="cursor-grab data-[col-over=before]:shadow-[inset_2px_0_0_var(--accent)] data-[col-over=after]:shadow-[inset_-2px_0_0_var(--accent)] w-20 px-2 py-2">#</th>,
                  in: <th key="in" {...colDrag('in')} className="cursor-grab data-[col-over=before]:shadow-[inset_2px_0_0_var(--accent)] data-[col-over=after]:shadow-[inset_-2px_0_0_var(--accent)] w-28 px-2 py-2">TC In</th>,
                  out: <th key="out" {...colDrag('out')} className="cursor-grab data-[col-over=before]:shadow-[inset_2px_0_0_var(--accent)] data-[col-over=after]:shadow-[inset_-2px_0_0_var(--accent)] w-28 px-2 py-2">TC Out</th>,
                  dur: <th key="dur" {...colDrag('dur')} className="cursor-grab data-[col-over=before]:shadow-[inset_2px_0_0_var(--accent)] data-[col-over=after]:shadow-[inset_-2px_0_0_var(--accent)] w-14 px-2 py-2">Dur</th>,
                  character: <th key="character" {...colDrag('character')} className="cursor-grab data-[col-over=before]:shadow-[inset_2px_0_0_var(--accent)] data-[col-over=after]:shadow-[inset_-2px_0_0_var(--accent)] w-28 px-2 py-2">Character</th>,
                  actor: <th key="actor" {...colDrag('actor')} className="cursor-grab data-[col-over=before]:shadow-[inset_2px_0_0_var(--accent)] data-[col-over=after]:shadow-[inset_-2px_0_0_var(--accent)] w-28 px-2 py-2">Actor</th>,
                  line: <th key="line" {...colDrag('line')} className="cursor-grab data-[col-over=before]:shadow-[inset_2px_0_0_var(--accent)] data-[col-over=after]:shadow-[inset_-2px_0_0_var(--accent)] min-w-[15rem] px-2 py-2">Line</th>,
                  reason: <th key="reason" {...colDrag('reason')} className="cursor-grab data-[col-over=before]:shadow-[inset_2px_0_0_var(--accent)] data-[col-over=after]:shadow-[inset_-2px_0_0_var(--accent)] w-32 px-2 py-2">Reason</th>,
                  scene: <th key="scene" {...colDrag('scene')} className="cursor-grab data-[col-over=before]:shadow-[inset_2px_0_0_var(--accent)] data-[col-over=after]:shadow-[inset_-2px_0_0_var(--accent)] w-20 px-2 py-2">Scene</th>,
                  status: <th key="status" {...colDrag('status')} className="cursor-grab data-[col-over=before]:shadow-[inset_2px_0_0_var(--accent)] data-[col-over=after]:shadow-[inset_-2px_0_0_var(--accent)] w-28 px-2 py-2">Status</th>,
                  priority: <th key="priority" {...colDrag('priority')} className="cursor-grab data-[col-over=before]:shadow-[inset_2px_0_0_var(--accent)] data-[col-over=after]:shadow-[inset_-2px_0_0_var(--accent)] w-24 px-2 py-2">Priority</th>,
                  notes: <th key="notes" {...colDrag('notes')} className="cursor-grab data-[col-over=before]:shadow-[inset_2px_0_0_var(--accent)] data-[col-over=after]:shadow-[inset_-2px_0_0_var(--accent)] w-32 px-2 py-2">Notes</th>,
                })}
                <th className="w-9" />
              </tr>
            </thead>
            <tbody>
              {isLoading && (
                <tr><td colSpan={14} className="px-3 py-6 text-sm text-text-tertiary">Loading…</td></tr>
              )}
              {!isLoading && !lines.length && (
                <tr>
                  <td colSpan={14} className="px-3 py-8 text-center text-sm text-text-tertiary">
                    No lines yet. Mark a stretch of the cut above (I and O), then Add line.
                  </td>
                </tr>
              )}
              <TrackerRows rows={lines} list={lineList} selector="tr[data-adr-row]" estimate={58}
                pinned={x => x.id === picked || liveLines.split(' ').includes(x.id)}
                anchor={(x, _, height) => <tr key={x.id} data-adr-row={x.id} data-collab-row={x.id} aria-hidden="true" style={{ height }}><td className="p-0" /></tr>}>
                  {(x, i) => {
                const st = STATUS_LABEL[x.status] ?? STATUS_LABEL.to_record
                return (
                  <tr
                    key={x.id}
                    data-adr-row={x.id}
                    data-collab-row={x.id}
                    onClick={(e) => {
                      const t = e.target as HTMLElement
                      if (t.closest('button, a, input, textarea, select')) {
                        setPicked(x.id)
                        return
                      }
                      ;(document.activeElement as HTMLElement | null)?.blur?.()
                      pick(x.id)
                    }}
                    onDoubleClick={(e) => {
                      if (!(e.target as HTMLElement).closest('input, textarea, select, button, a')) open(i)
                    }}
                    className={cn(
                      'border-t border-border align-top hover:bg-white/[0.04]',
                      (picked === x.id || liveLines.split(' ').includes(x.id)) && 'bg-[var(--accent-muted)] hover:bg-[var(--accent-muted)]',
                      x.status === 'omit' && 'text-text-tertiary',
                    )}
                  >
                    <td className="px-2 py-1.5">
                      <button
                        type="button"
                        onClick={(e) => {
                          setPicked(x.id)
                          open(i, e.currentTarget)
                        }}
                        aria-label={`Preview ${x.number}`}
                        title="Open Quick Look"
                        className="group relative block aspect-video w-20 overflow-hidden rounded-md bg-black/40"
                      >
                        <VfxThumb assetId={assetId} versionId={versionId} seconds={x.thumb_t ?? Math.min(x.t_out, x.t_in + 0.5)} className="h-full w-full" />
                        <span className="absolute inset-0 flex items-center justify-center bg-black/0 group-hover:bg-black/40">
                          <Play className="h-4 w-4 text-white opacity-0 drop-shadow group-hover:opacity-100" />
                        </span>
                      </button>
                    </td>
                    {orderedCells(adrCols, {
                      number: (
                        <td key="number" className={cn(cell,'min-w-[86px]')}><Field value={x.number} disabled={!canEdit} mono onSave={(v) => save(x, { number: v })} /></td>
                      ),
                      in: (
                        <td key="in" className="px-2 py-2 font-mono text-xs text-text-secondary">
                        {tc(x.t_in)}
                        {x.check && (
                          <span className="mt-1 flex items-start gap-1 font-sans text-[11px] text-amber-300">
                            <span title={x.check}>⚠ {x.check}</span>
                            {canEdit && (
                              <button type="button" onClick={() => void save(x, { check: '' })} className="shrink-0 underline hover:text-amber-200" title="Mark it checked">
                                OK
                              </button>
                            )}
                          </span>
                        )}
                      </td>
                      ),
                      out: (
                        <td key="out" className="px-2 py-2 font-mono text-xs text-text-secondary">{tc(x.t_out)}</td>
                      ),
                      dur: (
                        <td key="dur" className="px-2 py-2 font-mono text-xs text-text-tertiary">{(x.t_out - x.t_in).toFixed(1)}s</td>
                      ),
                      character: (
                        <td key="character" className={cn(cell,'min-w-[104px]')}><Field value={x.character} list="adr-characters" placeholder="CHARACTER" disabled={!canEdit} onSave={(v) => save(x, { character: v })} /></td>
                      ),
                      actor: (
                        <td key="actor" className={cn(cell,'min-w-[112px]')}><Field value={x.actor} list="adr-actors" placeholder={list?.cast[x.character] || 'Actor'} disabled={!canEdit} onSave={(v) => save(x, { actor: v })} /></td>
                      ),
                      line: (
                        <td key="line" className={cn(cell,'min-w-[15rem]')}><Field value={x.line} placeholder="The line, as it should be said" disabled={!canEdit} long onSave={(v) => save(x, { line: v })} /></td>
                      ),
                      reason: (
                        <td key="reason" className={cn(cell,'min-w-[132px]')}>
                        {canEdit ? (
                          <select value={x.reason} onChange={(e) => save(x, { reason: e.target.value })} className={sel}>
                            {['', ...(list?.reasons ?? [])].map((r) => <option key={r} value={r}>{REASON_LABEL[r] ?? r}</option>)}
                          </select>
                        ) : <span className="px-1.5 text-sm">{REASON_LABEL[x.reason] ?? x.reason}</span>}
                      </td>
                      ),
                      scene: (
                        <td key="scene" className={cn(cell,'min-w-[68px]')}><Field value={x.scene} placeholder="Scene" disabled={!canEdit} onSave={(v) => save(x, { scene: v })} /></td>
                      ),
                      status: (
                        <td key="status" className={cn(cell,'min-w-[114px]')}>
                        {canEdit ? (
                          <select value={x.status} onChange={(e) => save(x, { status: e.target.value })} className={cn('w-full rounded-full border-0 px-2.5 py-1 text-xs outline-none', st.className)}>
                            {(list?.statuses ?? Object.keys(STATUS_LABEL)).map((s) => <option key={s} value={s} className="bg-bg-elevated text-text-primary">{STATUS_LABEL[s]?.label ?? s}</option>)}
                          </select>
                        ) : <span className={cn('rounded-full px-2.5 py-1 text-xs', st.className)}>{st.label}</span>}
                      </td>
                      ),
                      priority: (
                        <td key="priority" className={cn(cell,'min-w-[96px]')}>
                        {canEdit ? (
                          <select value={x.priority} onChange={(e) => save(x, { priority: e.target.value })} className={cn(sel, x.priority === 'high' && 'text-amber-300')}>
                            {(list?.priorities ?? Object.keys(PRIORITY_LABEL)).map((p) => <option key={p} value={p}>{PRIORITY_LABEL[p] ?? p}</option>)}
                          </select>
                        ) : <span className="px-1.5 text-sm">{PRIORITY_LABEL[x.priority] ?? x.priority}</span>}
                      </td>
                      ),
                      notes: (
                        <td key="notes" className={cn(cell,'min-w-[100px]')}><Field value={x.notes} placeholder="Notes" disabled={!canEdit} long onSave={(v) => save(x, { notes: v })} /></td>
                      ),
                    })}
                    <td className="px-1 py-1.5">
                      {canEdit && (
                        <DropdownMenu.Root>
                          <DropdownMenu.Trigger asChild>
                            <button type="button" aria-label={`${x.number} menu`} className="inline-flex h-7 w-7 items-center justify-center rounded-md text-text-tertiary hover:bg-bg-hover hover:text-text-primary">
                              <MoreHorizontal className="h-3.5 w-3.5" />
                            </button>
                          </DropdownMenu.Trigger>
                          <DropdownMenu.Portal>
                            <DropdownMenu.Content align="end" sideOffset={4} className="z-50 min-w-[200px] rounded-lg border border-border bg-bg-elevated p-1 shadow-xl">
                              <DropdownMenu.Item
                                disabled={marks.in === null || marks.out === null}
                                onSelect={() => void save(x, { t_in: marks.in!, t_out: marks.out! })}
                                className="flex cursor-pointer items-center gap-2 rounded px-2.5 py-1.5 text-sm text-text-primary outline-none data-[disabled]:opacity-40 data-[highlighted]:bg-bg-hover"
                              >
                                <Crosshair className="h-3.5 w-3.5" /> Set to the marks
                              </DropdownMenu.Item>
                              <DropdownMenu.Item
                                onSelect={() => void remove(x)}
                                className="flex cursor-pointer items-center gap-2 rounded px-2.5 py-1.5 text-sm text-status-error outline-none data-[highlighted]:bg-bg-hover"
                              >
                                <Trash2 className="h-3.5 w-3.5" /> Delete
                              </DropdownMenu.Item>
                            </DropdownMenu.Content>
                          </DropdownMenu.Portal>
                        </DropdownMenu.Root>
                      )}
                    </td>
                  </tr>
                )
              }}
              </TrackerRows>
            </tbody>
          </table>
          <BackToPlayhead finder={{
              data: lines, count: lines.length,
              fields: i => { const r = lines[i]; return [r.character,r.actor,r.line,r.scene,r.notes] },
              target: i => `[data-adr-row="${CSS.escape(lines[i].id)}"]`,
            }} listRef={lineList} selector={liveLines ? '[data-adr-row="' + CSS.escape(liveLines.split(' ')[0]) + '"]' : null} />
        </div>
      </div>

      {previewLine && (
        <ShotPreview
          assetId={assetId}
          versionId={versionId}
          fps={fps}
          simple
          pad={2}
          note={`${previewLine.character || 'ADR'} · ${tc(previewLine.t_in)} – ${tc(previewLine.t_out)}`}
          origin={origin}
          shot={{
            key: previewLine.id,
            title: `${previewLine.number}${previewLine.character ? ` · ${previewLine.character}` : ''}`,
            subtitle: previewLine.line,
            start: previewLine.t_in + 0.5 / fps,
            end: previewLine.t_out,
          }}
          recordIn={(base?.startFrames ?? 0) + Math.round(previewLine.t_in * fps)}
          onPickFrame={canEdit ? (t) => void save(previewLine, { thumb_t: Number(t.toFixed(3)) }) : undefined}
          pickLabel="Use as the line’s thumbnail"
          onPrev={preview! > 0 ? () => setPreview(preview! - 1) : undefined}
          onNext={preview! < lines.length - 1 ? () => setPreview(preview! + 1) : undefined}
          onClose={() => setPreview(null)}
        />
      )}
    </div>
  )
}

function Field({
  value, list, placeholder, disabled, mono, long, onSave,
}: {
  value: string
  list?: string
  placeholder?: string
  disabled?: boolean
  mono?: boolean
  long?: boolean
  onSave: (v: string) => void
}) {
  const [draft, setDraft] = React.useState(value)
  const [seen, setSeen] = React.useState(value)
  if (value !== seen) {
    setSeen(value)
    setDraft(value)
  }
  if (disabled) {
    return <div className={cn('px-1.5 py-1 text-sm text-text-primary', mono && 'font-mono text-xs', long && 'whitespace-pre-wrap')}>{value || <span className="text-text-tertiary">—</span>}</div>
  }
  const cls = cn(
    'w-full rounded-md border border-transparent bg-transparent px-1.5 py-1 text-sm text-text-primary outline-none placeholder:text-text-tertiary/60 hover:border-border focus:border-border focus:bg-bg-secondary',
    mono && 'font-mono text-xs',
  )
  const done = () => {
    if (draft.trim() !== value) onSave(draft.trim())
  }
  if (long) {
    return (
      <textarea
        value={draft}
        rows={1}
        placeholder={placeholder}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={done}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            ;(e.target as HTMLTextAreaElement).blur()
          }
          if (e.key === 'Escape') {
            setDraft(value)
            ;(e.target as HTMLTextAreaElement).blur()
          }
        }}
        className={cn(cls, '[field-sizing:content] min-h-[1.9rem] resize-none')}
      />
    )
  }
  return (
    <input
      value={draft}
      list={list}
      placeholder={placeholder}
      autoComplete="off"
      onChange={(e) => setDraft(e.target.value)}
      onBlur={done}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
        if (e.key === 'Escape') {
          setDraft(value)
          ;(e.target as HTMLInputElement).blur()
        }
      }}
      className={cls}
    />
  )
}
